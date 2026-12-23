import type { PaperBlock } from '../api/types';

export type SavedWord = {
  term: string; block_id: string; start_offset: number; end_offset: number; source_sentence: string;
  note: string; meaning: string; kind: 'expression'|'word'; created_at: string;
};
export type Entry = {
  id: string; title: string; author: string; filename: string; pages: number; created: string;
  opened: string; page: number; words: SavedWord[]; sample?: boolean;
};
export type DocumentData = { pdf: Blob; blocks: PaperBlock[]; images?: Record<string,Blob> };
export type Book = { entry: Entry; data: DocumentData };

let opened: Promise<IDBDatabase> | undefined;
function db() {
  return opened ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('lede.browser',1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore('entries');
      request.result.createObjectStore('documents');
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(new Error('本浏览器未允许本地存储，无法保存书库。'));
  });
}
async function query<T>(store: string, id?: string) {
  const tx = (await db()).transaction(store);
  const source = tx.objectStore(store);
  const req = id ? source.get(id) : source.getAll();
  return new Promise<T>((resolve,reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(new Error('无法读取本地书库。'));
  });
}
export const entries = () => query<Entry[]>('entries');
export async function readData(id: string): Promise<DocumentData> {
  const data = await query<{pdf: ArrayBuffer | Blob; blocks: PaperBlock[]}>('documents',id);
  if (!data) throw new Error('未找到 PDF，请刷新书库后重试。');
  return { blocks:data.blocks, pdf:data.pdf instanceof Blob ? data.pdf : new Blob([data.pdf],{type:'application/pdf'}) };
}

export async function store(entry: Entry, data?: DocumentData | null) {
  // File/Blob writes can fail on WebKit. Copy the bytes before starting the
  // transaction, so both the PDF and its metadata commit together.
  const pdf = await data?.pdf.arrayBuffer();
  const tx = (await db()).transaction(['entries','documents'],'readwrite');
  const meta = tx.objectStore('entries');
  const docs = tx.objectStore('documents');
  const id = entry.id;
  if (data === null) {
    meta.delete(id); docs.delete(id);
  } else if (data) {
    meta.add(entry,id); docs.add({pdf,blocks:data.blocks},id);
  } else {
    // A stale tab must not resurrect a deleted entry or lose another tab's words.
    const req = meta.get(id);
    req.onsuccess = () => {
      const prior = req.result as Entry | undefined;
      if (!prior) return;
      const words = [...entry.words];
      for (const w of prior.words) if (!words.some(x => sameWord(x,w))) words.push(w);
      meta.put({ ...entry, words },id);
    };
  }
  return new Promise<void>((resolve,reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = tx.onabort = () => reject(new Error(tx.error?.name === 'ConstraintError'
      ? '书库已经有这篇论文，请刷新后打开。' : '浏览器无法保存更改。请检查可用空间和网站存储权限。'));
  });
}

export const sameWord = (a: SavedWord,b: SavedWord) => a.block_id === b.block_id &&
  a.start_offset === b.start_offset && a.end_offset === b.end_offset;

export const now = () => new Date().toISOString();
