import { useEffect, useRef, useState, type MouseEvent } from 'react';
import { ArrowLeft, Bookmark, BookmarkPlus, BookOpen, Check, ChevronLeft, ChevronRight, FileText, Minus, Plus, X } from 'lucide-react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import type { BionicPreset, PaperBlock } from '../api/types';
import { DEFAULT_BIONIC_PREFS, isMathIdentifier, PRESET_RATIOS, splitWordFixation } from '../bionic/fixation';
import { tokenizeTextRun } from '../bionic/tokenizer';
import { now, sameWord, type Book, type SavedWord } from './library';

function Original({doc,page}: {doc:PDFDocumentProxy;page:number}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [error,setError] = useState(false);
  useEffect(() => {
    let stopped = false;
    let cancel: (()=>void) | undefined;
    void doc.getPage(page).then(p => {
      const el = canvas.current;
      if (stopped || !el) return;
      const base = p.getViewport({scale:1});
      const scale = Math.min(2.7, 2200/base.width, 3000/base.height);
      const viewport = p.getViewport({scale});
      el.width = Math.ceil(viewport.width); el.height = Math.ceil(viewport.height);
      const render = p.render({canvas:el,viewport});
      cancel = () => render.cancel();
      return render.promise;
    }).catch(() => {if (!stopped) setError(true);});
    return () => {stopped = true; cancel?.();};
  },[doc,page]);
  return error ? <p role="alert">此页渲染失败，请尝试使用本机 PDF 阅读器。</p> :
    <canvas ref={canvas} className="page-image" aria-label={'原 PDF 第 '+page+' 页'}/>;
}

function ImagePart({blob,alt}:{blob?:Blob;alt:string}) {
  const [url,setUrl] = useState('');
  useEffect(() => {
    if (!blob) return;
    const src = URL.createObjectURL(blob);
    setUrl(src); return () => URL.revokeObjectURL(src);
  },[blob]);
  return url ? <img alt={alt} src={url}/> : <span>{alt}</span>;
}

function textRun(text: string, preset:BionicPreset, offset:number) {
  const prefs = {...DEFAULT_BIONIC_PREFS,preset,...(preset === 'off' ? {} : PRESET_RATIOS[preset])};
  return tokenizeTextRun(text,0).map(token => {
    if (token.kind !== 'word') return token.text;
    const parts = isMathIdentifier(text,token) ? [{text:token.text,lead:false}]
      : splitWordFixation(token.text,token.start,prefs);
    return <span key={token.start} data-start={offset+token.start} className="word">{parts.map((p,i) =>
      p.lead ? <b key={i}>{p.text}</b> : p.text)}</span>;
  });
}

function CopyBlock({block, preset,images,select}: {block: PaperBlock; preset:BionicPreset;
  images?:Record<string,Blob>;select:(word:SavedWord)=>void}) {
  const text = block.text;
  const pick = (event: MouseEvent<HTMLParagraphElement>) => {
    const selection = window.getSelection();
    const p = event.currentTarget;
    let start = 0, end = 0;
    if (selection && !selection.isCollapsed && selection.rangeCount) {
      const range = selection.getRangeAt(0);
      if (!p.contains(range.commonAncestorContainer) || p.querySelector('img')) return;
      const before = range.cloneRange();
      before.selectNodeContents(p);
      before.setEnd(range.startContainer,range.startOffset);
      start = before.toString().length + range.toString().length - range.toString().trimStart().length;
      end = start + range.toString().trim().length;
    } else {
      const target = (event.target as Element).closest<HTMLElement>('[data-start]');
      if (!target) return;
      start = Number(target.dataset.start); end = start + (target.textContent?.length ?? 0);
    }
    const term = text.slice(start,end);
    if (!term.trim() || term.length > 1800) return;
    select({term,block_id:block.id,start_offset:start,end_offset:end,kind:/\s/.test(term)?'expression':'word',
      source_sentence:text.slice(Math.max(0,start-1000),Math.min(text.length,end+1000)),
      created_at:now(),meaning:'',note:''});
  };
  if (block.type === 'asset') return <figure><ImagePart blob={images?.[String(block.asset_url).split('/').at(-1)!]} alt="图表，请对照原 PDF"/>
    {block.caption && <figcaption>{block.caption}</figcaption>}</figure>;
  if (block.type === 'heading' || block.type === 'title') return <h2>{text}</h2>;
  if (block.type === 'toc' && block.toc_entries?.length) {
    return <nav aria-label={block.toc_title || 'Contents'}><ul>{block.toc_entries.map((entry, idx) =>
      <li key={idx} style={{ paddingLeft: `${(entry.level ?? 0) * 14}px` }}>
        {entry.label ? `${entry.label} ` : ''}{entry.title}{entry.page ? ` · p.${entry.page}` : ''}
      </li>)}</ul></nav>;
  }
  let offset = 0;
  return <p onClick={pick} id={block.id} style={block.type === 'list_item' ? { paddingLeft: '1.1em', textIndent: '-0.8em' } : undefined}>
    {block.type === 'list_item' ? `${block.list_marker || '•'} ` : ''}
    {text.split(/(\[\[INLINE_IMG:[^\]]+\]\])/g).map((part,i) => {
    const start = offset;
    offset += part.length;
    if (i % 2) return <ImagePart key={start} blob={images?.[part.slice(13,-2).split('|')[0]]} alt="公式"/>;
    return textRun(part,preset,start);
  })}</p>;
}

type Props = { book: Book; doc: PDFDocumentProxy; cloud: boolean; close:()=>void;
  save: (next:Book,word?:SavedWord)=>Promise<void> };
export function Reader({book,doc,cloud,close,save}:Props) {
  const {entry:e,data} = book;
  const [pdf,setPdf] = useState(false);
  const [level,setLevel] = useState<BionicPreset>('medium');
  const [size,setSize] = useState(21);
  const [tone,setTone] = useState('paper');
  const [panel,setPanel] = useState(false);
  const [candidate,setCandidate] = useState<SavedWord>();
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState('');
  const [value,setValue] = useState(String(e.page));
  const scroll = useRef<HTMLDivElement>(null);
  const pageBlocks = data.blocks.filter(b => b.page_idx === e.page-1);
  const raw = pdf || !pageBlocks.length;
  const saved = candidate && e.words.find(w=>sameWord(w,candidate));
  const write = async (page:number,word?:SavedWord) => {
    if (busy || (!word && page === e.page)) { setValue(String(e.page)); return; }
    setBusy(true); setError('');
    try {
      await save({data,entry:{...e,opened:now(),page,words:word?[word,...e.words]:e.words}},word);
      if (!word) { setCandidate(undefined); scroll.current?.scrollTo(0,0); setValue(String(page)); }
    } catch (err) { setValue(String(e.page)); setError((err as Error).message); }
    finally {setBusy(false);}
  };
  const turn = (p:number) => void write(Math.min(e.pages,Math.max(1,p)));
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if ((event.target as Element).matches('input,textarea,select') || event.metaKey || event.ctrlKey || event.altKey) return;
      if(event.key==='ArrowRight') turn(e.page+1);
      if(event.key==='ArrowLeft') turn(e.page-1);
      if(event.key==='Escape') {setPanel(false); setCandidate(undefined);}
      if(event.key.toLowerCase()==='b') setLevel(l=>l==='off'?'medium':'off');
    };
    window.addEventListener('keydown',key);
    return () => window.removeEventListener('keydown',key);
  });
  const abstract = data.blocks.find(b=>/^abstract\b/i.test(b.text))?.page_idx === 0
    ? pageBlocks.findIndex(b=>/^abstract\b/i.test(b.text)) : -1;
  const navigation = <div className="pager">
    <button disabled={busy||e.page===1} aria-label="上一页" onClick={()=>turn(e.page-1)}><ChevronLeft/></button>
    <form onSubmit={event=>{event.preventDefault(); turn(/^\d+$/.test(value)? Number(value) : e.page);}}>
      <input aria-label="跳转页码" inputMode="numeric" value={value} onFocus={event=>event.target.select()}
        onChange={event=>setValue(event.target.value)} onBlur={()=>setValue(String(e.page))}/><span> / {e.pages}</span>
    </form>
    <button disabled={busy||e.page===e.pages} aria-label="下一页" onClick={()=>turn(e.page+1)}><ChevronRight/></button>
  </div>;
  return <div className={'reader '+tone}>
    <header><button aria-label="返回书库" disabled={busy} onClick={close}><ArrowLeft/>书库</button><span className="filename">{e.title}</span>
      <button aria-pressed={pdf} onClick={()=>{setPdf(!pdf);scroll.current?.scrollTo(0,0);}} disabled={!pageBlocks.length}>
        {pdf?<BookOpen/>:<FileText/>}{pdf?'精读':'原 PDF'}</button>
      <button aria-label="生词本" aria-pressed={panel} onClick={()=>{setCandidate(undefined);setPanel(!panel);}}><Bookmark/>{e.words.length}</button>
    </header>
    <div className="tools">
      <select disabled={raw} aria-label="词首加粗" value={level} onChange={event=>setLevel(event.target.value as BionicPreset)}>
        <option value="off">不加粗</option><option value="light">词首加粗 · 轻</option><option value="medium">词首加粗 · 中</option><option value="heavy">词首加粗 · 重</option>
      </select>
      <button disabled={size<=15} aria-label="缩小" onClick={()=>setSize(size-2)}><Minus/></button>
      <small>{raw?Math.round(size/21*100)+'%':size+' px'}</small>
      <button disabled={size>=35} aria-label="放大" onClick={()=>setSize(size+2)}><Plus/></button>
      <div className="swatches">{['paper','tea','night'].map((name,i)=><button key={name} aria-label={['白纸','暖纸','夜读'][i]} aria-pressed={tone===name} className={name} onClick={()=>setTone(name)}/>)}</div>
    </div>
    {error && <div role="alert" className="error">{error}</div>}
    <div className="layout">
      <div ref={scroll} className="scroll">
        <article className={raw?'raw':level} style={{fontSize:size, ...(raw?{width:size*42,'--mobile-pdf':size/21*100+'%'}:{})}}>
          {!pageBlocks.length && <div className="scan">本页没有可提取的文字，已显示原 PDF。</div>}
          {raw ? <Original key={e.page} doc={doc} page={e.page}/> : <>
            <div className="folio">LEDE &nbsp; / &nbsp; {String(e.page).padStart(2,'0')}</div>
            {pageBlocks.map((b,i)=><CopyBlock key={b.id} block={b} preset={i<abstract?'off':level}
              images={data.images} select={word=>{setPanel(true);setCandidate(word);}}/>)}
          </>}
        </article>
      </div>
      {panel && <aside>
        <div className="line"><strong>生词与表达</strong><button aria-label="关闭生词本" onClick={()=>{setPanel(false);setCandidate(undefined);}}><X/></button></div>
        {candidate && <div className="candidate"><h2>{candidate.term}</h2>
          {saved?<small><Check/> 已收藏</small>:<>
            <textarea placeholder="写下自己的理解（选填）" value={candidate.note} maxLength={2000} onChange={event=>setCandidate({...candidate,note:event.target.value})}/>
            <button className="primary" disabled={busy} onClick={()=>void write(e.page,candidate)}><BookmarkPlus/>收藏到{cloud?'云端':'本机'}</button>
          </>}</div>}
        {!e.words.length&&!candidate && <p>点一个词，或划选一段英文，就能连同原句一起收藏。</p>}
        {e.words.map((w,i)=><button className="saved" key={i} onClick={async()=>{
          const block = data.blocks.find(b=>b.id===w.block_id);
          if (!block) return;
          if(block.page_idx+1!==e.page) await write(block.page_idx+1);
          setPdf(false);setPanel(false);
          requestAnimationFrame(()=>document.getElementById(w.block_id)?.scrollIntoView({block:'center'}));
        }}><strong>{w.term}</strong><span>{w.meaning || w.note || w.source_sentence}</span></button>)}
      </aside>}
    </div>
    <footer><small>{cloud?'云端':'本机'} · {busy?'保存中…':'第 '+e.page+' 页'}</small>{navigation}<small>{raw?'原 PDF':'点词或划选收藏'}</small></footer>
  </div>;
}
