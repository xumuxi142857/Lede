import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { selectDownloads } from './downloads.mjs';

const tag = 'v0.6.0';
const setup = 'Lede-Setup-0.6.0-win64.exe';
const portable = 'Lede-Portable-0.6.0-win64.zip';
const sums = 'SHA256SUMS.txt';
const github = 'https://github.com/xumuxi142857/Lede/releases/download/' + tag + '/';
const cos = 'https://lede-download-1308654574.cos.ap-shanghai.myqcloud.com/';
const asset = (name, data = 'abcd') => ({
  name, state: 'uploaded', size: data.length,
  digest: 'sha256:' + createHash('sha256').update(data).digest('hex'),
});
const release = (...assets) => ({ tag_name: tag, assets });

// No sockets or real timers. Split the GET body to exercise streamed hashing.
function mirror({ etag = 'multipart-2', data = 'abcd', status = 200 } = {}) {
  const calls = [];
  const request = async (url, { method = 'GET' }) => {
    calls.push([method, url]);
    if (method === 'HEAD') return new Response(null, { status, headers: {
      'content-length': '4', etag, 'last-modified': 'Tue, 01 Jan 2030 00:00:00 GMT',
      'x-cos-hash-crc64ecma': '1234',
    } });
    return { status: 200, body: [Buffer.from(data.slice(0, 2)), Buffer.from(data.slice(2))] };
  };
  return { calls, request };
}

test('verified assets offer matching COS and GitHub links for the same release', async () => {
  const names = { setup, portable, checksum: sums };
  const result = await selectDownloads(release(asset(setup), asset(portable), asset(sums)), {}, mirror().request);
  assert.equal(result.tag, tag);
  for (const [kind, name] of Object.entries(names)) {
    assert.deepEqual(result[kind], { name, size: 4, github: github + name, china: cos + name });
  }
});

for (const [reason, request] of [
  ['incorrect SHA-256 at the correct length', mirror({ data: 'dcba' }).request],
  ['incomplete body', mirror({ data: 'ab' }).request],
  ['HTTP 403', mirror({ status: 403 }).request],
  ['timeout', async () => { throw new DOMException('Timed out', 'TimeoutError'); }],
]) {
  test(reason + ' falls back to GitHub without caching the object', async () => {
    const cache = {};
    const result = await selectDownloads(release(asset(setup)), cache, request);
    assert.equal(result.setup.china, null);
    assert.equal(result.setup.github, github + setup);
    assert.deepEqual(cache, {});
  });
}

test('ignores other versions, pending and empty assets, and skips COS without a digest', async () => {
  const { calls, request } = mirror();
  const result = await selectDownloads(release(
    asset('Lede-Setup-0.5.1-win64.exe'), { ...asset(setup), state: 'starter' },
    asset(portable, ''), { ...asset(sums), digest: undefined },
  ), {}, request);
  assert.deepEqual(result, { tag, checksum: { name: sums, size: 4, github: github + sums, china: null } });
  assert.deepEqual(calls, []);
});

test('an unavailable portable mirror leaves the verified installer available', async () => {
  const ready = mirror();
  const missing = mirror({ status: 404 });
  const result = await selectDownloads(release(asset(setup), asset(portable)), {},
    (url, init) => (url === cos + setup ? ready : missing).request(url, init));
  assert.equal(result.setup.china, cos + setup);
  assert.equal(result.portable.china, null);
  assert.equal(result.portable.github, github + portable);
  assert.equal(result.checksum, undefined);
});

test('only reuses a complete, unchanged identity after checking public access', async () => {
  const cache = {};
  const input = release(asset(setup));
  const original = mirror();
  await selectDownloads(input, cache, original.request);
  await selectDownloads(input, cache, original.request);
  assert.deepEqual(original.calls.map(([method]) => method), ['HEAD', 'GET', 'HEAD']);
  const privateObject = await selectDownloads(input, cache, mirror({ status: 403 }).request);
  assert.equal(privateObject.setup.china, null);
  const changed = mirror({ etag: 'replacement-2' });
  await selectDownloads(input, cache, changed.request);
  const replaced = await selectDownloads(release(asset(setup, 'efgh')), cache, changed.request);
  assert.equal(replaced.setup.china, null);
  assert.deepEqual(changed.calls.map(([method]) => method), ['HEAD', 'GET', 'HEAD', 'GET']);
  const noId = mirror({ etag: '' });
  await selectDownloads(input, cache, noId.request);
  await selectDownloads(input, cache, noId.request);
  assert.deepEqual(noId.calls.map(([method]) => method), ['HEAD', 'GET', 'HEAD', 'GET']);
});

test('draft, prerelease and non-version tags are rejected before any request', async () => {
  const { calls, request } = mirror();
  for (const invalid of [{ draft: true }, { prerelease: true }, { tag_name: 'latest' }]) {
    await assert.rejects(selectDownloads({ ...release(asset(setup)), ...invalid }, {}, request), /stable/);
  }
  assert.deepEqual(calls, []);
});

test('Mac guide receives only valid SHA-256 digests, including for GitHub-only downloads', async () => {
  const arm = asset('Lede-Setup-0.6.0-macos-arm64.dmg');
  const intel = asset('Lede-Setup-0.6.0-macos-x86_64.dmg');
  const result = await selectDownloads(release(arm, { ...intel, digest: 'invalid' }), {}, mirror({ status: 403 }).request);
  assert.equal(result.macArm.sha256, arm.digest.slice(7));
  assert.equal(result.macArm.china, null);
  assert.equal(result.macIntel.sha256, undefined);
  assert.equal(result.macIntel.github, github + intel.name);
});
