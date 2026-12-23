import { digest } from './parse';
import { now, type Book, type Entry, type SavedWord } from './library';
import type { PaperBlock } from '../api/types';

const tables = '/v1/rdb/rest/';
const bucket = '/v1/storages/object/lede-papers/';
const hex = /^[0-9a-f]{64}$/;
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const cap = 200 * 1024 * 1024;
type Grant = { sub?: string; access_token: string; refresh_token: string; expires_in: number };
export type Manifest = { owner_id: string; digest: string; title: string; reader_hash: string; revision: string;
  pdf_bytes: number; reader_bytes: number };
type Changes = { key: string; clock: Record<string, number>; at: string; device: string;
  value: null | SavedWord | { last_block_id: string; last_read_at: string; scroll_ratio: number; last_read_excerpt: string } };
type RecordRow = { batch: string; payload: string; seq: number };

function assert(ok: unknown): asserts ok {
  if (!ok) throw new Error('云端文件不完整或格式有误，请在桌面端重新同步。');
}
function reject(message: string): never { throw new Error(message); }

export function clientKey(raw: string) {
  const key = raw.replace(/\s/g,'');
  if (!/^[a-z0-9._=-]{20,4096}$/i.test(key) || /^(?:akid|sb_secret_|secret|tcb_secret|service_role)/i.test(key))
    reject('请复制完整的客户端 Publishable Key，不能使用服务端密钥。');
  if (key.startsWith('eyJ')) {
    try {
      const claims = JSON.parse(atob(key.split('.')[1].replace(/-/g,'+').replace(/_/g,'/')));
      if (['service_role','admin','postgres'].includes(claims.role) || (claims.sub !== 'anon' && claims.role !== 'anon')) throw Error();
    } catch { reject('请核对客户端 Publishable Key，无法识别这份凭据。'); }
  }
  return key;
}

// The web preview targets native CloudBase PG Auth v3. No credentials or private files
// from the remote library are written to persistent browser storage.
export class WebCloud {
  private origin: string;
  private key: string;
  private device = crypto.randomUUID().replaceAll('-','');
  private uid = '';
  private access = '';
  private refresh = '';
  private expiry = 0;
  private challenge = '';
  private renew?: Promise<void>;
  private heads = new Map<string, Changes>();
  private controller = new AbortController();

  constructor(env: string, key: string, readonly email: string) {
    if (!/^[a-z0-9][a-z0-9-]{2,61}[a-z0-9]$/.test(env)) reject('请填写 CloudBase 环境 ID。');
    this.origin = 'https://' + env + '.api.tcloudbasegateway.com';
    this.key = clientKey(key);
  }

  private async call(path: string, body?: unknown, headers?: Record<string,string>, method?: 'DELETE') {
    if (!path.startsWith('/auth/') && Date.now() >= this.expiry) {
      if (!this.refresh) reject('请重新登录。');
      this.renew ??= this.auth('/token', { grant_type:'refresh_token', refresh_token:this.refresh })
        .then(g => this.session(g)).finally(() => { this.renew = undefined; });
      await this.renew;
    }
    const data = body instanceof Blob ? body : body === undefined ? undefined : JSON.stringify(body);
    const r = await fetch(this.origin + path, { method: method ?? (data === undefined ? 'GET' : 'POST'),
      cache: 'no-store', credentials: 'omit', redirect:'error', signal: this.controller.signal,
      headers:{ apikey:this.key, 'x-device-id':this.device, Authorization:'Bearer ' + (this.access || this.key),
        ...(data ? {'Content-Type':data instanceof Blob ? data.type : 'application/json'} : {}), ...headers }, body:data })
      .catch(() => reject('连接失败。请检查网络，并把当前网页的域名加入 CloudBase 的 Web 安全域名。'));
    if (!r.ok) {
      const err = await r.json().catch(() => ({}));
      const code = String(err?.error_code || err?.code || err?.error || '').toLowerCase();
      if (r.status === 429) reject('请求较多，请稍后重试。');
      if (code.includes('captcha')) reject('腾讯云要求额外的人机验证。请先使用已注册的账号登录。');
      if (code === 'invalid_api_key' || code === 'invalid_access_key') reject('请检查环境 ID 和 Publishable Key 是否匹配。');
      if (r.status === 409 || code === 'duplicate') reject('文件已经存在，请刷新云书库。');
      if (path.endsWith('/verification/verify')) reject('邮箱验证码不正确或已过期。');
      if (path.endsWith('/signin') && r.status === 400) reject('登录失败，请核对邮箱和密码。');
      if (path.startsWith('/auth/')) reject('认证失败，请核对 v3 环境、邮箱登录设置和登录信息。');
      if (r.status === 401) reject('登录已过期，请重新登录。');
      reject('无法访问云书库，请核对初始化 SQL、账号权限和可用额度。');
    }
    return r;
  }

  private async auth(path: string, body: object) {
    return (await this.call('/auth/v1' + path,body)).json();
  }
  private session(g: Grant) {
    const uid = String(g.sub ?? this.uid);
    assert(/^[a-zA-Z0-9_-]{1,64}$/.test(uid) && (!this.uid || uid === this.uid) && g.access_token && g.refresh_token);
    this.uid = uid; this.access = g.access_token; this.refresh = g.refresh_token;
    this.expiry = Date.now() + ((g.expires_in || 3600) - 60) * 1000;
  }
  async sendCode() {
    this.challenge = (await this.auth('/verification',{email:this.email,target:'ANY'})).verification_id;
    assert(this.challenge);
  }
  async login(password: string, code?: string) {
    if (!this.challenge) {
      this.session(await this.auth('/signin',{username:this.email,password}));
    } else {
      if (!code || password.length < 8) reject('请填写验证码并设置至少 8 位密码。');
      const result = await this.auth('/verification/verify',{verification_id:this.challenge,verification_code:code});
      this.session(await this.auth('/signup',{email:this.email,password,verification_token:result.verification_token}));
    }
  }
  async logout() {
    if (this.access) {
      const signingOut = this.call('/auth/v1/user/signout',{}).catch(() => {});
      this.access = ''; this.refresh = ''; this.heads.clear();
      await Promise.race([signingOut, new Promise(resolve => setTimeout(resolve,1500))]);
    }
    this.controller.abort();
  }

  async list() {
    const papers: Manifest[] = [];
    for (;;) {
      const batch: Manifest[] = await (await this.call(tables + 'lede_papers?owner_id=eq.' + this.uid +
        '&order=digest.asc&limit=100&offset=' + papers.length)).json();
      for (const item of batch) {
        assert(item.owner_id === this.uid && hex.test(item.digest) && hex.test(item.reader_hash) && uuid.test(item.revision)
          && item.pdf_bytes > 0 && item.pdf_bytes <= cap && item.reader_bytes > 0 && item.reader_bytes <= cap);
        papers.push(item);
      }
      if (batch.length < 100) return papers;
    }
  }
  private prefix(m: Manifest) {
    return bucket + this.uid + '/' + m.digest + '/' + m.revision + '/';
  }
  async publish({ entry:e, data }: Book) {
    if (!data.blocks.length) reject('这份 PDF 没有文字层，暂时只能在本机阅读。');
    const zip = await import('fflate');
    const doc = { schema_version:1, coord_space:'normalized_1000', blocks:data.blocks, page_count:e.pages,
      plain_text:data.blocks.map(b => b.text).join('\n'), references:[], toc:data.blocks.filter(b => b.type==='heading')
        .map(b => ({block_id:b.id,text:b.text,level:1,page_idx:b.page_idx})) };
    const meta = { title:e.title, authors_json:JSON.stringify(e.author ? [e.author] : []), first_author:e.author,
      second_author:'', venue:'', venue_short:'', year:null,doi:'',arxiv_id:'',abstract:'',one_liner:'',
      pdf_filename:e.filename,created_at:e.created };
    const bytes = zip.strToU8(JSON.stringify(doc));
    if (bytes.length > 64 * 1024 * 1024) reject('精读资料过大，无法同步。');
    const archive = zip.zipSync({'blocks.json':bytes, 'paper.json':zip.strToU8(JSON.stringify({schema:1,metadata:meta}))});
    const reader = new Blob([archive.slice().buffer],{type:'application/zip'});
    const m: Manifest = {owner_id:this.uid,digest:e.id,revision:crypto.randomUUID(),title:e.title,
      pdf_bytes:data.pdf.size, reader_bytes:reader.size, reader_hash:await digest(reader)};
    const prefix = this.prefix(m);
    const headers = {'x-upsert':'false'};
    try {
      await this.call(prefix + 'source.pdf',data.pdf.slice(0,data.pdf.size,'application/pdf'),headers);
      await this.call(prefix + m.reader_hash + '.zip',reader,headers);
    } catch (err) {
      // No manifest was submitted yet. Only clean up this upload's private revision.
      const relative = prefix.slice(bucket.length);
      await this.call(bucket.slice(0,-1),{prefixes:[relative+'source.pdf',relative+m.reader_hash+'.zip']},
        undefined,'DELETE').catch(()=>{});
      throw err;
    }
    await this.call(tables+'lede_papers',m,{Prefer:'return=minimal'});
    return m;
  }

  async load(m: Manifest): Promise<Book> {
    const prefix = this.prefix(m);
    const pdf = await (await this.call(prefix+'source.pdf')).blob();
    assert(pdf.size === m.pdf_bytes && await digest(pdf) === m.digest);
    const zip = await import('fflate');
    const archive = await (await this.call(prefix+m.reader_hash+'.zip')).blob();
    assert(archive.size === m.reader_bytes && await digest(archive) === m.reader_hash);
    let total = 0;
    const files = zip.unzipSync(new Uint8Array(await archive.arrayBuffer()),{filter:f => {
      total += f.originalSize;
      assert(total <= cap + 64*1024*1024 && f.originalSize <= 64*1024*1024);
      return f.name === 'paper.json' || f.name === 'blocks.json' || /^assets\/p[\w-]+\.png$/.test(f.name);
    }});
    const info = JSON.parse(zip.strFromU8(files['paper.json']));
    const doc = JSON.parse(zip.strFromU8(files['blocks.json']));
    assert(info.schema === 1 && Array.isArray(doc.blocks) && doc.blocks.length <= 100000 &&
      Number.isInteger(doc.page_count) && doc.page_count > 0 && doc.page_count < 10000);
    const blocks: PaperBlock[] = doc.blocks;
    assert(blocks.every(b => typeof b.id === 'string' && typeof b.text === 'string' && Number.isInteger(b.page_idx)
      && (!b.asset_url || typeof b.asset_url === 'string')));
    const images: Record<string,Blob> = {};
    for (const name of Object.keys(files)) if (name.startsWith('assets/'))
      images[name.slice(7)] = new Blob([files[name].slice().buffer],{type:'image/png'});
    const entry: Entry = { id:m.digest, title:String(m.title), author:String(info.metadata.first_author ?? ''),
      filename:String(info.metadata.pdf_filename), created:String(info.metadata.created_at), pages:doc.page_count,
      opened:now(), page:1, words:[] };
    await this.history(m,entry,blocks);
    return {entry, data:{pdf,blocks,images}};
  }

  private async history(m: Manifest, e: Entry, blocks: PaperBlock[]) {
    this.heads.clear();
    let cursor = 0;
    for (;;) {
      const rows: RecordRow[] = await (await this.call(tables+'lede_events?owner_id=eq.' + this.uid +
        '&digest=eq.' + m.digest + '&revision=eq.' + m.revision +
        '&or=(batch.like.*/progress/*,batch.like.*/vocab/*)&order=seq.asc&limit=80&seq=gt.' + cursor)).json();
      for (const row of rows) {
        assert(row.seq > cursor && row.batch.endsWith((await digest(row.payload)).slice(0,32)+'.json'));
        cursor = row.seq;
        for (const c of JSON.parse(row.payload).changes as Changes[]) {
          if (!c.key.startsWith(m.digest+':')) continue;
          const prior = this.heads.get(c.key);
          if (prior && Object.entries(c.clock).every(([d,n]) => (prior.clock[d] || 0) >= n)) continue;
          if (prior && !Object.entries(prior.clock).every(([d,n]) => (c.clock[d] || 0) >= n) && c.at < prior.at) continue;
          this.heads.set(c.key,c);
        }
      }
      if (rows.length < 80) break;
    }
    for (const c of this.heads.values()) {
      const v = c.value;
      if (!v) continue;
      if ('term' in v && typeof v.term === 'string' && typeof v.note === 'string' && typeof v.source_sentence === 'string') e.words.push(v);
      if ('last_block_id' in v) {
        const pos = blocks.find(b => b.id === v.last_block_id)?.page_idx;
        e.page = Math.min(e.pages,Math.max(1,pos === undefined ? Math.round(v.scroll_ratio*(e.pages-1))+1 : pos+1));
      }
    }
  }
  async save(m: Manifest, book: Book, word?: SavedWord) {
    const category = word ? 'vocab' : 'progress';
    const id = word ? await digest(JSON.stringify([word.block_id,word.start_offset,word.end_offset])) : '';
    const key = m.digest+':'+category+':'+id;
    const previous = this.heads.get(key);
    const clock = {...previous?.clock};
    clock[this.device] = (clock[this.device] || 0) + 1;
    const at = now();
    const {entry:e,data} = book;
    const block = data.blocks.find(b => b.page_idx === e.page-1);
    const value = word ? { ...word, lemma:'',phonetic:'',pos:'',mastery:'new' }
      : { last_block_id:block?.id || '',last_read_at:at,last_read_excerpt:block?.text.slice(0,240) || '',
          scroll_ratio:(e.page-1)/Math.max(e.pages-1,1) };
    const change = {key,clock,value,at,device:this.device};
    const payload = JSON.stringify({version:1,name:'Lede Web',at,changes:[change]});
    const batch = 'lede/v1/'+this.device+'/'+category+'/'+(await digest(payload)).slice(0,32)+'.json';
    await this.call(tables+'lede_events',[{owner_id:this.uid,digest:m.digest,revision:m.revision,batch,payload}],
      {Prefer:'return=minimal'});
    this.heads.set(key,change);
  }
}
