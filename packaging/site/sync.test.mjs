import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { bucket, selectDownloads } from './downloads.mjs';
import { createUploader, syncRelease } from './sync.mjs';

const tag = 'v0.6.0';
const setup = 'Lede-Setup-0.6.0-win64.exe';
const portable = 'Lede-Portable-0.6.0-win64.zip';
const checksum = 'SHA256SUMS.txt';
const latest = 'latest.json';
const repo = 'https://github.com/xumuxi142857/Lede/releases';
const github = repo + '/download/' + tag + '/';
const digest = bytes => 'sha256:' + createHash('sha256').update(bytes).digest('hex');

test('Pages entry point completes without network or credentials and embeds GitHub fallback', () => {
  const root = mkdtempSync(join(tmpdir(), 'lede-pages-'));
  const script = fileURLToPath(new URL('./build.mjs', import.meta.url));
  try {
    const arm = 'Lede-Setup-0.6.0-macos-arm64.dmg';
    const intel = 'Lede-Setup-0.6.0-macos-x86_64.dmg';
    const { release } = fixture(tag, [setup, portable, arm, intel, checksum]);
    mkdirSync(join(root, 'docs'));
    const guide = join(root, 'docs/mac.html');
    writeFileSync(guide, readFileSync(new URL('../../docs/mac.html', import.meta.url)));
    const html = join(root, 'docs/index.html');
    writeFileSync(html, readFileSync(new URL('../../docs/index.html', import.meta.url)));
    writeFileSync(join(root, 'stub.mjs'), `
      globalThis.fetch = async url => url.startsWith('https://api.github.com/')
        ? Response.json(${JSON.stringify(release)}) : new Response(null, {status: 403});
    `);
    execFileSync(process.execPath, ['--import', './stub.mjs', script], {
      cwd: root, timeout: 15000, stdio: 'pipe',
      env: { ...process.env, GH_TOKEN: '', SYNC_LEDE_COS: 'true', TENCENT_SECRET_ID: '',
        TENCENT_SECRET_KEY: '', GITHUB_OUTPUT: join(root, 'output') },
    });
    assert.equal(readFileSync(join(root, 'output'), 'utf8').trim(), 'mirror=failed');
    const result = readFileSync(html, 'utf8');
    assert.ok(result.includes('id="release-version">' + tag + '</span>'));
    for (const [kind, name] of [['setup', setup], ['portable', portable]]) {
      assert.ok(result.includes('id="card-' + kind + '-name">' + name + '</span>'));
      assert.equal(result.split('href="' + github + name + '"').length - 1, 2);
    }
    assert.ok(result.includes('href="' + github + checksum + '"'));
    const mac = readFileSync(guide, 'utf8');
    assert.ok(result.includes('href="./mac.html"'));
    assert.ok(mac.includes('id="release-version">' + tag + '</span>'));
    for (const file of [arm, intel]) {
      assert.ok(mac.includes('href="' + github + file + '"'));
      assert.ok(mac.includes('"sha256":"' + digest(file).slice(7) + '"'));
    }
  } finally {
    if (dirname(root) === tmpdir()) rmSync(root, { recursive: true, force: true });
  }
});

// Fake GitHub and anonymous COS reads share no state until a successful PUT.
function fixture(version = tag, names = [setup, portable, checksum]) {
  const prefix = repo + '/download/' + version + '/';
  const source = new Map(names.map(name => [name, Buffer.from(name)]));
  const release = {
    tag_name: version, published_at: '2026-12-13T00:00:00Z', body: '新版说明'.repeat(400),
    assets: [...source].map(([name, data]) => ({
      name, state: 'uploaded', size: data.length, digest: digest(data),
    })),
  };
  const cache = {};
  const objects = new Map();
  const writes = [];
  const put = async (name, bytes) => {
    writes.push(name);
    objects.set(name, Buffer.from(bytes));
  };
  const request = async (url, { method = 'GET' }) => {
    if (url.startsWith(prefix)) return new Response(source.get(url.slice(prefix.length)));
    assert.ok(url.startsWith(bucket + '/'), 'unexpected URL ' + url);
    const bytes = objects.get(url.slice(bucket.length + 1));
    if (!bytes) return new Response(null, { status: 403 });
    if (method === 'GET') return new Response(bytes);
    assert.equal(method, 'HEAD');
    return new Response(null, { headers: {
      'content-length': String(bytes.length), etag: digest(bytes),
      'last-modified': release.published_at, 'x-cos-hash-crc64ecma': '1234',
    } });
  };
  async function run({ read = request, upload = put, current = async () => release } = {}) {
    const downloads = await selectDownloads(release, cache, read);
    await syncRelease(release, downloads, cache, upload, read, current);
    return downloads;
  }
  return { source, release, objects, writes, put, request, run };
}

test('publishes both packages, then checksums, then the public manifest and skips a verified rerun', async () => {
  const { run, source, objects, writes, release } = fixture();
  const downloads = await run();
  assert.deepEqual(writes, [setup, portable, checksum, latest]);
  for (const [name, bytes] of source) assert.deepEqual(objects.get(name), bytes);
  for (const key of ['setup', 'portable', 'checksum']) {
    assert.equal(downloads[key].china, bucket + '/' + downloads[key].name);
  }
  assert.deepEqual(JSON.parse(objects.get(latest)), {
    tag_name: tag, draft: false, prerelease: false, html_url: repo + '/tag/' + tag,
    published_at: release.published_at, body: release.body.slice(0, 1200),
    assets: release.assets.map(asset => ({ ...asset, browser_download_url: bucket + '/' + asset.name })),
  });
  writes.length = 0;
  await run();
  assert.deepEqual(writes, []);
  objects.delete(portable);
  await run();
  assert.deepEqual(writes, [portable]);
});

test('a missing GitHub checksum digest blocks every write', async () => {
  const { run, release, writes } = fixture();
  delete release.assets[2].digest;
  await assert.rejects(run(), /Missing complete GitHub release asset/);
  assert.deepEqual(writes, []);
});

test('both uploads can progress independently but shared files wait for both', async () => {
  const { run, put, writes } = fixture();
  let finishSetup;
  const waiting = new Promise(resolve => { finishSetup = resolve; });
  await run({ upload: async (name, bytes) => {
    if (name === setup) await waiting;
    await put(name, bytes);
    if (name === portable) finishSetup();
  } });
  assert.deepEqual(writes, [portable, setup, checksum, latest]);
});

test('rejects a same-length GitHub substitution before uploading it', async () => {
  const { run, source, writes } = fixture();
  source.get(portable).fill(0);
  await assert.rejects(run(), /digest mismatch/);
  assert.deepEqual(writes, [setup]);
});

for (const failure of ['private', 'corrupt']) {
  test('a ' + failure + ' COS package prevents publication of shared files', async () => {
    const { run, objects, writes, request } = fixture();
    const read = async (url, options) => {
      if (url === bucket + '/' + portable && objects.has(portable) && !options.method) {
        return failure === 'private'
          ? new Response(null, { status: 403 })
          : new Response(Buffer.alloc(objects.get(portable).length));
      }
      return request(url, options);
    };
    await assert.rejects(run({ read }), /Cannot verify public download/);
    assert.deepEqual(writes, [setup, portable]);
  });
}

test('a failed upload leaves the previous manifest intact and is resumable', async () => {
  const { run, objects, put, writes } = fixture();
  objects.set(latest, Buffer.from('previous'));
  await assert.rejects(run({ upload: async (name, bytes) => {
    if (name === checksum) throw Error('PUT denied');
    await put(name, bytes);
  } }), /PUT denied/);
  assert.equal(objects.get(latest).toString(), 'previous');
  writes.length = 0;
  await run();
  assert.deepEqual(writes, [checksum, latest]);
});

test('an outdated run cannot overwrite either shared file when a version or binary changes', async () => {
  for (const change of [{ tag_name: 'v0.6.1' }, { draft: true }, { prerelease: true }, { replaced: true }]) {
    const { run, release, objects, writes } = fixture();
    const previous = Buffer.from('{"tag_name":"v0.6.1"}');
    objects.set(latest, previous);
    objects.set(checksum, Buffer.from('newer checksums'));
    const next = structuredClone(release);
    if (change.replaced) next.assets[0].digest = digest('new binary');
    else Object.assign(next, change);
    await assert.rejects(run({ current: async () => next }), /release changed/);
    assert.deepEqual(writes, [setup, portable]);
    assert.equal(objects.get(checksum).toString(), 'newer checksums');
    assert.deepEqual(objects.get(latest), previous);
  }
});

test('checks again immediately before publishing latest.json, including when checksums are current', async () => {
  for (const alreadyUploaded of [false, true]) {
    const { run, release, source, objects, writes } = fixture();
    if (alreadyUploaded) objects.set(checksum, source.get(checksum));
    const checks = [];
    const current = async () => {
      checks.push(writes.at(-1));
      // A newer tag appears after the checksum PUT (or was already available).
      return objects.has(checksum) ? { ...release, tag_name: 'v0.6.1' } : release;
    };
    await assert.rejects(run({ current }), /release changed/);
    assert.deepEqual(checks, alreadyUploaded ? [portable] : [portable, checksum]);
    assert.equal(objects.has(latest), false);
  }
});

test('requires a matching public manifest after its PUT', async () => {
  const { run, objects, request } = fixture();
  await assert.rejects(run({ read: (url, options) =>
    url === bucket + '/' + latest && objects.has(latest) ? new Response('stale') : request(url, options),
  }), /Public latest.json did not match/);
});

test('missing credentials fail before SDK initialization', async t => {
  const env = process.env;
  t.after(() => { process.env = env; });
  process.env = { TENCENT_SECRET_ID: 'fake', TENCENT_SECRET_KEY: ' ' };
  await assert.rejects(createUploader(), /TENCENT_SECRET_KEY/);
});

async function mockSdk(t) {
  const { default: COS } = await import('cos-nodejs-sdk-v5');
  const env = process.env;
  t.after(() => { process.env = env; });
  process.env = { TENCENT_SECRET_ID: 'fake-id', TENCENT_SECRET_KEY: 'fake-key' };
  return COS;
}

test('SDK PUT includes public read ACL and never exposes signed error details', async t => {
  const COS = await mockSdk(t);
  const calls = [];
  t.mock.method(COS.prototype, 'putObject', async params => {
    calls.push(params);
    if (params.Key === portable) throw Object.assign(Error('fake signed headers'), { statusCode: 403 });
  });
  const put = await createUploader();
  const bytes = Buffer.from('test');
  for (const name of [setup, checksum, latest]) await put(name, bytes);
  await assert.rejects(put(portable, bytes), { message: 'PUT ' + portable + ' failed (HTTP 403)' });
  assert.deepEqual(calls.map(c => c.Key), [setup, checksum, latest, portable]);
  for (const call of calls) {
    assert.equal(call.ACL, 'public-read');
    assert.equal('https://' + call.Bucket + '.cos.' + call.Region + '.myqcloud.com', bucket);
    assert.deepEqual(call.Body, bytes);
  }
  assert.equal(calls[1].CacheControl, 'no-store');
  assert.equal(calls[2].CacheControl, 'no-store');
  assert.equal(calls[2].ContentType, 'application/json');
});

test('multipart upload completes in byte order with a bounded number of concurrent requests', async t => {
  const COS = await mockSdk(t);
  const size = 1024 * 1024;
  const bytes = Buffer.alloc(4 * size + 19, 4);
  bytes[4 * size] = 9;
  let active = 0, high = 0, parts;
  const buffers = [];
  let tries = 0;
  t.mock.method(COS.prototype, 'multipartInit', async options => {
    assert.equal(options.ACL, 'public-read');
    assert.equal(options.Key, setup);
    return { UploadId: 'test' };
  });
  t.mock.method(COS.prototype, 'multipartUpload', async p => {
    assert.equal(p.UploadId, 'test');
    assert.equal(p.Body.length, p.ContentLength);
    if (p.PartNumber === 2 && ++tries === 1) throw { code: 'RequestTimeout', statusCode: 400 };
    high = Math.max(high, ++active);
    await new Promise(resolve => setImmediate(resolve));
    if (p.PartNumber === 1) await new Promise(resolve => setImmediate(resolve));
    buffers[p.PartNumber - 1] = p.Body;
    --active;
    return { ETag: 'chunk' + p.PartNumber };
  });
  t.mock.method(COS.prototype, 'multipartComplete', async options => { parts = options.Parts; });
  t.mock.method(COS.prototype, 'multipartAbort', async () => assert.fail('unexpected abort'));
  const put = await createUploader();
  await put(setup, bytes);
  assert.equal(high, 4);
  assert.equal(tries, 2);
  assert.deepEqual(Buffer.concat(buffers), bytes);
  assert.deepEqual(parts, [1, 2, 3, 4, 5].map(PartNumber => ({ PartNumber, ETag: 'chunk' + PartNumber })));
});

test('aborts incomplete multipart uploads, only falling back on missing init permission', async t => {
  const COS = await mockSdk(t);
  const bytes = Buffer.alloc(5 * 1024 * 1024);
  let denied = false, aborted, single;
  t.mock.method(COS.prototype, 'multipartInit', async () => {
    if (denied) throw { statusCode: 403 };
    return { UploadId: 'incomplete' };
  });
  t.mock.method(COS.prototype, 'multipartUpload', async () => { throw { statusCode: 500 }; });
  t.mock.method(COS.prototype, 'multipartComplete', async () => assert.fail('unexpected complete'));
  t.mock.method(COS.prototype, 'multipartAbort', async session => { aborted = session.UploadId; });
  t.mock.method(COS.prototype, 'putObject', async options => { single = options; });
  const put = await createUploader();
  await assert.rejects(put(portable, bytes), /HTTP 500/);
  assert.equal(aborted, 'incomplete');
  assert.equal(single, undefined);
  denied = true;
  await put(portable, bytes);
  assert.equal(single.ACL, 'public-read');
  assert.equal(single.Body, bytes);
});

test('publishes both Mac builds and both Windows builds before changing latest.json', async () => {
  const names = ['Lede-Setup-0.7.0-win64.exe', 'Lede-Portable-0.7.0-win64.zip',
    'Lede-Setup-0.7.0-macos-arm64.dmg', 'Lede-Setup-0.7.0-macos-x86_64.dmg', checksum];
  const { run, writes, objects } = fixture('v0.7.0', names);
  const items = await run();
  assert.deepEqual(writes, [...names, latest]);
  assert.equal(items.macArm.china, bucket + '/' + names[2]);
  assert.equal(items.macIntel.github, repo + '/download/v0.7.0/' + names[3]);
  assert.deepEqual(JSON.parse(objects.get(latest)).assets.map(a => a.name), names);
  for (const count of [2, 3]) {
    const incomplete = fixture('v0.7.0', [...names.slice(0, count), checksum]);
    await assert.rejects(incomplete.run(), /Missing complete GitHub release asset: mac/);
    assert.deepEqual(incomplete.writes, []);
  }
});
