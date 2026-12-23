import type { PaperBlock } from '../api/types';
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url';

export async function openPdf(pdf: Blob) {
  const js = await import('pdfjs-dist/legacy/build/pdf.mjs');
  js.GlobalWorkerOptions.workerSrc = workerUrl;
  const root = new URL('.', document.baseURI).href;
  const task = js.getDocument({
    data: new Uint8Array(await pdf.arrayBuffer()),
    ...(location.protocol === 'file:' ? { useSystemFonts:true } : {
      cMapUrl: root + 'cmaps/', cMapPacked: true, standardFontDataUrl: root + 'standard_fonts/',
      wasmUrl: root + 'wasm/', iccUrl: root + 'iccs/',
    }),
  });
  try { return await task.promise; }
  catch (e) {
    await task.destroy().catch(() => {});
    throw new Error(e instanceof Error && e.name === 'PasswordException'
      ? '此 PDF 已加密，请先在本机解锁，再导入副本。' : '无法打开这份 PDF，文件可能不完整。');
  }
}

export type Run = { x: number; y: number; w: number; h: number; text: string };
type Line = Run & { column?: number };

function geometricLines(items: Run[], width: number) {
  // Keep large gaps separate until we know whether this is a two-column page.
  const rows: Run[][] = [];
  for (const run of items.filter(r => r.text.trim() && r.h > 0).sort((a,b) => a.y - b.y || a.x - b.x)) {
    const last = rows.at(-1)?.[0];
    if (last && Math.abs(run.y - last.y) < Math.max(1.1, .35 * Math.min(run.h,last.h))) rows.at(-1)!.push(run);
    else rows.push([run]);
  }
  const lines: Line[] = [];
  for (const row of rows) {
    let prev: Line | undefined;
    for (const part of row.sort((a,b) => a.x - b.x)) {
      const gap = prev ? part.x - prev.x - prev.w : Infinity;
      if (!prev || gap > Math.max(width * .021, part.h * 1.35)) {
        prev = { ...part }; lines.push(prev);
      } else {
        prev.text += (gap > .16 * part.h && !/\s$/u.test(prev.text) && !/^\s/u.test(part.text) ? ' ' : '') + part.text;
        prev.w = Math.max(prev.w, part.x + part.w - prev.x);
        prev.h = Math.max(prev.h, part.h);
      }
    }
  }
  for (const l of lines) l.text = l.text.trim().replace(/\s+/g, ' ').replace(/\\([()])/g,'$1').normalize('NFC');
  const centre = width / 2;
  const left = lines.filter(l => l.x < width * .3 && l.x + l.w <= centre && l.w > width * .22);
  const right = lines.filter(l => l.x >= centre - 2 && l.x < width * .66 && l.w > width * .22);
  if (Math.min(left.length, right.length) < 3) return lines;
  const ordered: Line[] = [];
  const columns: Line[][] = [[],[]];
  const flush = () => { ordered.push(...columns[0], ...columns[1]); columns[0] = []; columns[1] = []; };
  for (const l of lines) {
    if (l.x < centre - 2 && l.x + l.w > centre + 2) { flush(); ordered.push(l); continue; }
    l.column = l.x < centre - 2 ? 0 : 1;
    columns[l.column].push(l);
  }
  flush();
  return ordered;
}

export function paragraphs(items: Run[], width: number, height: number, page: number): PaperBlock[] {
  const lines = geometricLines(items, width);
  const sizes = lines.map(l => l.h).sort((a,b) => a-b);
  const base = sizes[Math.floor(sizes.length / 2)] || 12;
  const blocks: PaperBlock[] = [];
  let prev: Line | undefined;
  let previousHeading = false;
  const norm = (p: number, side: number) => Math.round(Math.min(1, Math.max(0, p / side)) * 1000);
  for (const l of lines) {
    if ((l.y > height * .93 || l.y < height * .06) && /^\d+$/.test(l.text)) continue;
    const heading = l.h > base * 1.19 || /^(abstract|references|introduction|conclusions?|acknowledg[e]?ments?|(?:\d+\.)+\s+[A-Z][^.]{1,65})$/i.test(l.text);
    const current = blocks.at(-1);
    const join = current && prev && prev.column === l.column && (l.y - prev.y) > .42 * base &&
      l.y - prev.y < 1.78 * Math.max(prev.h,l.h) && previousHeading === heading &&
      Math.abs(l.h - prev.h) < base * .22 && (!heading || prev.h > base * 1.19) &&
      Math.abs(l.x - prev.x) < 2.6 * base && !(l.x - prev.x > .75 * base && /[.!?]$/.test(prev.text));
    const box: PaperBlock['bbox'] = [norm(l.x,width), norm(l.y-l.h,height), norm(l.x+l.w,width), norm(l.y+.22*l.h,height)];
    if (join && current) {
      const trim = /[a-z]{3,}-$/.test(current.text) && /^[a-z]/.test(l.text) &&
        !/\b(?:cross|well|non|self|end|multi|state|real|fine|high|low|pre|post)-$/i.test(current.text);
      current.text = (trim ? current.text.slice(0,-1) : current.text + (current.text.endsWith('-') ? '' : ' ')) + l.text;
      current.bbox[0] = Math.min(current.bbox[0],box[0]);
      current.bbox[2] = Math.max(current.bbox[2],box[2]);
      current.bbox[3] = box[3];
    } else {
      const type = !page && !blocks.length && heading ? 'title' : heading ? 'heading' : 'paragraph';
      blocks.push({ id: 'p' + (page+1) + '-b' + (blocks.length+1), page_idx: page, type,
        text: l.text, section: 'body', bbox: box, ...(heading ? { level: 1 } : {}) });
    }
    prev = l; previousHeading = heading;
  }
  return blocks;
}

async function readPage(page: PDFPageProxy, index: number) {
  const view = page.getViewport({ scale: 1 });
  // Older WebKit supports getReader() but not async iteration on ReadableStream.
  const reader = page.streamTextContent().getReader();
  const runs: Run[] = [];
  try {
    for (;;) {
      const {done, value} = await reader.read();
      if (done) break;
      for (const item of value.items) {
        if (!('str' in item)) continue;
        const t = item.transform;
        const [x,y] = view.convertToViewportPoint(t[4], t[5]);
        runs.push({ x, y, h: item.height || Math.hypot(t[2],t[3]), w: item.width, text: item.str });
      }
    }
  } finally { reader.releaseLock(); }
  return paragraphs(runs,view.width,view.height,index);
}

export async function extract(doc: PDFDocumentProxy, progress: (n: number) => void) {
  const blocks: PaperBlock[] = [];
  for (let i = 0; i < doc.numPages; i++) {
    progress(i+1);
    const page = await doc.getPage(i+1);
    try { blocks.push(...await readPage(page,i)); }
    finally { page.cleanup(); }
  }
  const metadata = await doc.getMetadata().catch(() => null);
  const info = metadata?.info as { Title?: string; Author?: string } | undefined;
  const heading = blocks.find(b => b.type === 'title')?.text;
  const title = info?.Title?.trim();
  return { blocks, pages: doc.numPages, title: (title && !/^(untitled|microsoft word)/i.test(title) ? title : heading)?.slice(0,512),
    author: info?.Author?.trim().slice(0,300) ?? '' };
}

export async function digest(input: Blob | string) {
  const bytes = typeof input === 'string' ? new TextEncoder().encode(input) : await input.arrayBuffer();
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(hash)].map(c => c.toString(16).padStart(2,'0')).join('');
}
