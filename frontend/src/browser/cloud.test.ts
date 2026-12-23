import { afterEach, expect, it, vi } from 'vitest';
import { clientKey, WebCloud } from './cloud';
import { digest } from './parse';
import type { Book } from './library';

const key = 'mock-client-key-for-local-tests';
const env = 'reader-test-environment';
const email = 'reader@example.org';
afterEach(() => vi.unstubAllGlobals());

it('limits requests to CloudBase and excludes recognized server credentials', () => {
  expect(() => new WebCloud('example.org/', key, email)).toThrow();
  expect(() => clientKey('sb_secret_' + key)).toThrow();
  const jwt = 'eyJhbGciOiJSUzI1NiJ9.' + btoa('{"scope":"anonymous","sub":"anon"}') + '.test';
  expect(clientKey(jwt.slice(0,25)+'\n'+jwt.slice(25))).toBe(jwt);
});

it('uses the v3 challenge, verification and signup flow and does not publish on login', async () => {
  const calls: string[] = [];
  vi.stubGlobal('fetch', async (url:string, req:RequestInit) => {
    const path = new URL(url).pathname;
    expect(new URL(url).host).toBe(env+'.api.tcloudbasegateway.com');
    calls.push(path);
    if (path.endsWith('/verification')) {
      expect(JSON.parse(req.body as string)).toEqual({target:'ANY',email});
      return Response.json({verification_id:'challenge'});
    }
    if (path.endsWith('/verify')) return Response.json({verification_token:'token'});
    if (path.endsWith('/signup')) {
      expect(JSON.parse(req.body as string).verification_token).toBe('token');
      return Response.json({sub:'123',access_token:'access',refresh_token:'refresh',expires_in:7200});
    }
    expect((req.headers as Record<string,string>).Authorization).toBe('Bearer access');
    return Response.json([]);
  });
  const client = new WebCloud(env,key,email);
  await client.sendCode();
  await client.login('example-password','123456');
  expect(await client.list()).toEqual([]);
  expect(calls).toEqual(['/auth/v1/verification','/auth/v1/verification/verify','/auth/v1/signup','/v1/rdb/rest/lede_papers']);
});

it('round trips browser PDFs and anchors through the desktop archive format', async () => {
  const objects = new Map<string,Blob>();
  const changes: object[] = [];
  vi.stubGlobal('fetch', async (url:string, req:RequestInit) => {
    const path = new URL(url).pathname;
    if(path.endsWith('/signin')) return Response.json({sub:'123',access_token:'access',refresh_token:'refresh'});
    if(path.startsWith('/v1/storages/object/lede-papers/123/')) {
      if(req.method==='POST') {objects.set(path,req.body as Blob); return Response.json({});}
      return new Response(objects.get(path));
    }
    if(path.endsWith('/lede_events')) {
      if(req.method==='POST') changes.push({...JSON.parse(req.body as string)[0],seq:1});
      return Response.json(changes);
    }
    expect(path.endsWith('/lede_papers')).toBe(true);
    expect(objects.size).toBe(2);
    return Response.json({});
  });
  const client = new WebCloud(env,key,email);
  await client.login('example-password');
  const pdf = new Blob(['%PDF-1.7\nsample']);
  const book:Book = {entry:{id:await digest(pdf),title:'Example',pages:2,filename:'test.pdf',page:2,words:[],
    created:new Date().toISOString(),opened:new Date().toISOString(),author:''},
    data:{pdf,blocks:[{id:'p2-b1',page_idx:1,bbox:[20,20,800,100],type:'paragraph',text:'Sentence',section:'body'}]}};
  const m = await client.publish(book);
  await client.save(m,book);
  const received = await client.load(m);
  expect(received.entry.page).toBe(2);
  expect(received.data.blocks).toEqual(book.data.blocks);
  const source = [...objects.keys()].find(name=>name.endsWith('source.pdf'))!;
  objects.set(source,new Blob(['truncated']));
  await expect(client.load(m)).rejects.toThrow('文件不完整');
});
