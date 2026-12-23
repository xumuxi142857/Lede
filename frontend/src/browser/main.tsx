import { useEffect, useRef, useState, type FormEvent } from 'react';
import { createRoot } from 'react-dom/client';
import { ArrowRight, BookOpen, Bookmark, Check, Cloud, CloudUpload, FileText, FolderOpen, Laptop, Loader2, LogOut, Plus, RefreshCw, Search, Trash2, X } from 'lucide-react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import '@fontsource-variable/inter';
import '@fontsource-variable/stix-two-text';
import { Reader } from './Reader';
import { digest, extract, openPdf } from './parse';
import { WebCloud, type Manifest } from './cloud';
import { entries, now, readData, store, type Book, type Entry } from './library';
import './web.css';

function SignIn({close,done}:{close:()=>void;done:(c:WebCloud)=>void}) {
  const [register,setRegister] = useState(false);
  const [pending,setPending] = useState<WebCloud>();
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState('');
  const env = import.meta.env.VITE_LEDE_ENV || '';
  const publicKey = import.meta.env.VITE_LEDE_PUBLISHABLE || '';
  const submit = async (event:FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const field = (name:string) => String(form.get(name) || '');
    setBusy(true); setError('');
    try {
      const c = pending || new WebCloud(field('env').trim(),field('key'),field('email').trim());
      if (register && !pending) {
        await c.sendCode(); setPending(c);
      } else {
        await c.login(field('password'),field('code')); done(c);
      }
    } catch (err) { setError((err as Error).message); }
    finally {setBusy(false);}
  };
  return <div className="shade"><form role="dialog" aria-label="登录云书库" className="dialog" onSubmit={submit}>
    <div className="line"><h2>{register?'注册账号':'登录云书库'}</h2><button type="button" aria-label="关闭" onClick={close} disabled={busy}><X/></button></div>
    <p>{pending?'请查收邮件，填入验证码并设置密码。':'本机阅读无需登录。云书库使用你自己的 CloudBase 环境，退出后不在网页书库保留云端论文。'}</p>
    <fieldset disabled={busy}>
      <details open={!pending && !(env && publicKey)} hidden={!!pending}>
        <summary>腾讯云 CloudBase · v3</summary>
        <label>环境 ID<input name="env" autoComplete="off" defaultValue={env} required/></label>
        <label>Publishable Key<input type="password" name="key" autoComplete="off" defaultValue={publicKey} required/></label>
        <small>仅填写客户端公开密钥，切勿使用服务端 API Key。</small>
        <p className="origin-hint">请把 <code>{window.location.host}</code> 加入 Web 安全域名。<a href="https://docs.cloudbase.net/service/safety-domain" target="_blank" rel="noopener noreferrer">配置说明</a></p>
      </details>
      <label>邮箱<input name="email" type="email" autoComplete="email" readOnly={!!pending} required/></label>
      {pending && <label>邮箱验证码<input name="code" autoComplete="one-time-code" inputMode="numeric" required/></label>}
      {(!register || pending) && <label>密码<input type="password" name="password" minLength={register?8:1} autoComplete={register?'new-password':'current-password'} required/></label>}
      {error && <p className="error" role="alert">{error}</p>}
      <button className="primary wide" type="submit">{busy?<Loader2 className="spin"/>:null}{register?(pending?'验证并登录':'发送邮箱验证码'):'登录'}</button>
      <button className="wide" type="button" onClick={()=>{setPending(undefined);setError('');setRegister(!register);}}>{register?'返回登录':'注册新账号'}</button>
    </fieldset>
  </form></div>;
}

function Books() {
  return <svg aria-hidden="true" viewBox="0 0 180 114" width="168" height="107" className="books">
    <ellipse cx="90" cy="100" rx="76" ry="7" fill="#dddcd1"/>
    <g stroke="#355f53" strokeWidth="1.7" strokeLinejoin="round">
      <path d="M30 80H150V99H30Q16 89 30 80Z" fill="#8bb4a0"/>
      <path d="M38 83H150Q145 90 150 96H38Q28 90 38 83Z" fill="#fffcf1"/>
      <path d="M144 88H84M144 92H52" stroke="#d7ceb9"/>
      <path d="M116 86H127V106L121.5 102L116 106Z" fill="#cc7a52"/>
      <path d="M48 60H148Q164 70 148 80H48Z" fill="#deb877"/>
      <path d="M48 63H137Q150 70 137 77H48Q54 70 48 63Z" fill="#fff7e5"/>
      <path d="M52 67H117M54 72H90" stroke="#d7ceb9"/>
      <g transform="rotate(-9 125 54)"><path d="M29 28H124V54H29Q10 41 29 28Z" fill="#37675d"/>
      <path d="M37 32H124Q116 40 124 50H37Q22 41 37 32Z" fill="#fffbed"/>
      <path d="M116 38H75M118 44H48" stroke="#d7ceb9"/>
      <path d="M50 36H61V58L55 54L50 58Z" fill="#d99b70"/></g>
      <path d="M137 52Q143 33 157 27M142 42Q135 40 137 30Q145 33 142 42ZM150 32Q149 20 164 20Q162 30 150 32ZM145 38Q161 35 162 43Q150 47 145 38Z" fill="#83ae84"/>
    </g>
  </svg>;
}

type Open = {book:Book; doc:PDFDocumentProxy; remote?: Manifest};
function App() {
  const [items,setItems] = useState<Entry[]>([]);
  const [cloud,setCloud] = useState<WebCloud>();
  const [tab,setTab] = useState<'local'|'cloud'>('local');
  const [remote,setRemote] = useState<Manifest[]>([]);
  const [signIn,setSignIn] = useState(false);
  const [current,setCurrent] = useState<Open>();
  const [query,setQuery] = useState('');
  const [error,setError] = useState('');
  const [busy,setBusy] = useState('');
  const [drop,setDrop] = useState(false);
  const [confirm,setConfirm] = useState<{item:Entry;action:'remove'|'publish'}>();
  const fileInput = useRef<HTMLInputElement>(null);
  const lock = useRef(false);
  const local = tab==='local';
  const standalone = import.meta.env.MODE === 'standalone';
  const refresh = async () => setItems((await entries()).sort((a,b)=>b.opened.localeCompare(a.opened)));
  useEffect(()=>{void refresh().catch(err=>setError(err.message));},[]);
  const work = async (message:string,action:()=>Promise<void>) => {
    if (lock.current) return;
    lock.current=true;setBusy(message);setError('');
    try {await action();}
    catch(err) { setError((err as Error)?.message || '操作失败，请重试。'); }
    finally {lock.current=false;setBusy('');}
  };
  const load = async (book:Book,remote?:Manifest) => {
    const doc = await openPdf(book.data.pdf);
    if (doc.numPages !== book.entry.pages) {await doc.destroy();throw new Error('原 PDF 和精读页数不一致。');}
    setCurrent({doc,book,remote});
  };
  const readLocal = async (entry:Entry) => {
    const data = await readData(entry.id);
    if (!data) throw new Error('这个浏览器已移除该文件，请刷新书库。');
    const updated = {...entry,opened:now()};
    await store(updated);await load({entry:updated,data});
  };
  const add = (input?: File, sample=false) => void work('正在打开 PDF…',async()=>{
    let pdf:Blob;
    if (sample) {
      const resp = await fetch(import.meta.env.VITE_LEDE_SAMPLE || './sample.pdf');
      if(!resp.ok) throw new Error('示例暂时无法加载。');
      pdf = await resp.blob();
    } else {
      if(!input || !/\.pdf$/i.test(input.name)) throw new Error('请选择一个 PDF 文件。');
      pdf = input;
    }
    if (pdf.size>100*1024*1024) throw new Error('网页版支持 100 MB 以内的 PDF。');
    const id = await digest(pdf);
    const existing = (await entries()).find(item=>item.id===id);
    if (existing) return readLocal(existing);
    const doc = await openPdf(pdf);
    try {
      const filename = input?.name ?? 'Lede sample.pdf';
      const parsed = await extract(doc,n=>setBusy('正在解析第 '+n+' / '+doc.numPages+' 页'));
      const entry:Entry = { id,filename,title:parsed.title || filename.slice(0,-4),
        author:parsed.author,pages:doc.numPages,created:now(),opened:now(),page:1,words:[],sample };
      const data = {pdf,blocks:parsed.blocks};
      setBusy('正在保存到本机书库…');
      await store(entry,data);
      await refresh();setQuery('');setTab('local');setCurrent({doc,book:{entry,data}});
    } catch(err) {await doc.destroy();throw err;}
  });
  const list = (c:WebCloud) => void work('正在读取云书库…',async()=>setRemote(await c.list()));
  const showTab = (value:'local'|'cloud')=>{
    setQuery('');setError('');setTab(value);
    if(value==='cloud' && cloud) list(cloud);
    if(value==='local') void work('正在读取书库…',refresh);
  };
  const perform = () => {
    if(!confirm) return;
    const {item,action} = confirm;setConfirm(undefined);
    if(action==='remove') void work('正在移除…',async()=>{await store(item,null);await refresh();});
    else if(cloud) void work('正在上传原 PDF 和精读资料…',async()=>{
      const papers = await cloud.list();
      const existing = papers.find(p=>p.digest===item.id);
      if (!existing) papers.unshift(await cloud.publish({entry:item,data:await readData(item.id)}));
      setRemote(papers);setQuery('');setTab('cloud');
    });
  };
  if(current) return <Reader {...current} cloud={!!current.remote}
    close={()=>{void current.doc.destroy();setCurrent(undefined);void refresh().catch(err=>setError(err.message));}}
    save={async(next,word)=>{
      if(current.remote && cloud) await cloud.save(current.remote,next,word);
      else await store(next.entry);
      setCurrent({...current,book:next});
    }}/>;
  const match = (title:string)=>title.toLowerCase().includes(query.trim().toLowerCase());
  const pick = ()=>fileInput.current?.click();
  const count = local?items.length:remote.length;
  return <div className="home" onDragOver={event=>{event.preventDefault();if(local&&!busy&&!signIn&&!confirm)setDrop(true);}}
    onDrop={event=>{event.preventDefault(); if(drop) add(event.dataTransfer.files[0]);setDrop(false);}}>
    <header><div className="nav">
      <div className="brand"><span>L</span>Lede <small>Web</small></div>
      {standalone?<small>本地阅读版</small>:cloud?<div className="account"><small>{cloud.email}</small><button onClick={()=>{
        void cloud.logout();setCloud(undefined);setRemote([]);showTab('local');
      }}><LogOut/>退出</button></div>:<button className="login" onClick={()=>setSignIn(true)}><Cloud/>登录云书库</button>}
    </div></header>
    <main>
      <div className="line heading"><h1>我的书库</h1>
        {local&&count>0&&<button className="primary" onClick={pick}><Plus/>导入 PDF</button>}
        {!local && cloud && <button onClick={()=>list(cloud)}><RefreshCw/>刷新</button>}
      </div>
      <div className="line tabs">
        <nav><button aria-pressed={local} onClick={()=>showTab('local')}><Laptop/>本机{items.length?' · '+items.length:''}</button>
          {!standalone&&<button aria-pressed={!local} onClick={()=>showTab('cloud')}><Cloud/>云端{remote.length?' · '+remote.length:''}</button>}</nav>
        {!!count&&<label className="search"><Search/><input aria-label="搜索论文" value={query} onChange={e=>setQuery(e.target.value)} placeholder="搜索论文"/></label>}
      </div>
      <input type="file" accept="application/pdf,.pdf" hidden ref={fileInput} onChange={event=>{
        const file=event.target.files?.[0];event.target.value='';if(file)add(file);
      }}/>
      {error&&<p role="alert" className="error">{error}</p>}
      {!count&&!busy?<section className="empty">
        <Books/>
        <h2>{local?'把 PDF 拖到这里':cloud?'云书库里还没有论文':'换台电脑，接着读'}</h2>
        <p>{local?'在浏览器里解析和阅读，文件保存在这台设备上。':cloud?'在本机书库选一篇论文上传，或从桌面版同步。':'登录桌面版使用的邮箱，打开已同步的论文。'}</p>
        {local?<><button className="primary" onClick={pick}><FolderOpen/>选择 PDF</button>
          <button className="subtle" onClick={()=>add(undefined,true)}>试读示例论文 <ArrowRight/></button></>
          :<button className="primary" onClick={()=>cloud?showTab('local'):setSignIn(true)}>{cloud?'前往本机书库':'登录云书库'}</button>}
      </section>:<div className="list">
        {local?items.filter(i=>match(i.title+' '+i.author)).map((item,index)=>
          <div key={item.id} className="row">
            <button className="open" onClick={()=>void work('正在打开论文…',()=>readLocal(item))}>
              <span className={'cover c'+index%3}><FileText/></span>
              <span><strong>{item.title}</strong><small>{item.author && item.author+' · '}第 {item.page} / {item.pages} 页
                {!!item.words.length&&<> · <Bookmark/>{item.words.length}</>}</small></span>
            </button>
            {!standalone&&!item.sample&&<button title="上传到云书库" aria-label="上传到云书库" onClick={()=>cloud?setConfirm({item,action:'publish'}):setSignIn(true)}><CloudUpload/></button>}
            <button title="从本机移除" aria-label="从本机移除" onClick={()=>setConfirm({item,action:'remove'})}><Trash2/></button>
          </div>):remote.filter(m=>match(m.title)).map(m=>
          <div key={m.digest} className="row"><button className="open" onClick={()=>cloud&&void work('正在下载并校验论文…',async()=>load(await cloud.load(m),m))}>
            <span className="cover"><BookOpen/></span><span><strong>{m.title}</strong><small>云端 · {(m.pdf_bytes/1048576).toFixed(1)} MB</small></span><ArrowRight/>
          </button></div>)}
        {query&&<p className="no-results">没有找到这篇论文</p>}
      </div>}
      <div className="footnote">{standalone?'仅保存在当前浏览器，请保留 PDF 原件。':local?'清除网站数据会移除本机书库。请保留原文件，公用电脑建议直接使用云端。':'云端阅读会保存翻页位置和新收藏的生词。用完请退出账号。'}</div>
    </main>
    {drop&&<div className="shade" onDragLeave={()=>setDrop(false)}><div className="dialog drop">松开即可导入 PDF</div></div>}
    {busy&&<div className="shade loading" role="status"><Loader2 className="spin"/>{busy}</div>}
    {signIn&&<SignIn close={()=>setSignIn(false)} done={c=>{setSignIn(false);setCloud(c);setTab('cloud');setQuery('');list(c);}}/>}
    {confirm&&<div className="shade"><div role="dialog" className="dialog">
      <h2>{confirm.action==='remove'?'从本机移除？':'上传到云书库？'}</h2><strong>{confirm.item.title}</strong>
      <p>{confirm.action==='remove'?'本浏览器中的论文和收藏将被删除，云端副本不受影响。':'上传原 PDF 和解析正文。本机已有的生词和进度保留在本机。上传后从云端打开，即可跨设备接着读。'}</p>
      <div className="line"><button onClick={()=>setConfirm(undefined)}>取消</button><button className="primary" onClick={perform}><Check/>{confirm.action==='remove'?'移除':'确认上传'}</button></div>
    </div></div>}
  </div>;
}

createRoot(document.getElementById('root')!).render(<App/>);
