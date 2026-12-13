import { createHash } from 'node:crypto';
import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

const repo = 'xumuxi142857/Lede';
export const bucket = 'https://lede-download-1308654574.cos.ap-shanghai.myqcloud.com';
const cachePath = '.cache/lede-mirror.json';

// COS does not require CORS for a normal download link. Check anonymous access
// here instead of probing the bucket from every visitor's browser.
export async function verifyMirror(asset, cache, request) {
  const url = bucket + '/' + asset.name;
  try {
    if (!/^sha256:[a-f0-9]{64}$/.test(asset.digest)) throw Error('missing GitHub digest');
    const head = await request(url, { method: 'HEAD', redirect: 'error', signal: AbortSignal.timeout(12000) });
    if (head.status !== 200) throw Error('HTTP ' + head.status);
    if (Number(head.headers.get('content-length')) !== asset.size) throw Error('size mismatch');

    // A multipart ETag isn't a checksum. Only reuse an earlier full SHA-256
    // verification when the remote object and GitHub digest are unchanged.
    const ids = ['etag', 'last-modified', 'x-cos-hash-crc64ecma'].map(key => head.headers.get(key));
    const identity = [asset.digest, ...ids].join('|');
    if (!ids.every(Boolean) || cache[asset.name] !== identity) {
      const response = await request(url, { redirect: 'error', signal: AbortSignal.timeout(180000) });
      if (response.status !== 200) throw Error('HTTP ' + response.status);
      const hash = createHash('sha256');
      let size = 0;
      for await (const chunk of response.body) {
        size += chunk.length;
        if (size > asset.size) throw Error('unexpected extra data');
        hash.update(chunk);
      }
      if (size !== asset.size || 'sha256:' + hash.digest('hex') !== asset.digest) {
        throw Error('SHA-256 mismatch');
      }
      cache[asset.name] = identity;
    }
    console.log(asset.name + ': verified on Tencent COS');
    return url;
  } catch (err) {
    console.warn(asset.name + ': not verified (' + err.message + ')');
    return null;
  }
}

export async function selectDownloads(release, cache = {}, request = fetch) {
  const tag = release.tag_name;
  if (!/^v\d+\.\d+\.\d+$/.test(tag) || release.draft || release.prerelease) {
    throw Error('Expected a stable Lede release');
  }
  const version = tag.slice(1);
  const names = {
    setup: 'Lede-Setup-' + version + '-win64.exe',
    portable: 'Lede-Portable-' + version + '-win64.zip',
    checksum: 'SHA256SUMS.txt',
  };
  const result = { tag };
  await Promise.all(Object.entries(names).map(async ([kind, name]) => {
    const asset = release.assets.find(a =>
      a.name === name && a.state === 'uploaded' && Number.isSafeInteger(a.size) && a.size > 0);
    if (!asset) return;
    result[kind] = {
      name, size: asset.size,
      github: 'https://github.com/' + repo + '/releases/download/' + tag + '/' + name,
      china: await verifyMirror(asset, cache, request),
    };
  }));
  return result;
}

export async function latestRelease() {
  const headers = { Accept: 'application/vnd.github+json' };
  if (process.env.GH_TOKEN) headers.Authorization = 'Bearer ' + process.env.GH_TOKEN;
  const response = await fetch('https://api.github.com/repos/' + repo + '/releases/latest', {
    headers, signal: AbortSignal.timeout(20000),
  });
  if (!response.ok) throw Error('GitHub release lookup failed: ' + response.status);
  return response.json();
}

async function build() {
  const cache = JSON.parse(await readFile(cachePath, 'utf8').catch(() => '{}'));
  const release = await latestRelease();
  const downloads = await selectDownloads(release, cache);
  let status = 'disabled';
  if (process.env.SYNC_LEDE_COS === 'true') {
    try {
      const { createUploader, syncRelease } = await import('./sync.mjs');
      await syncRelease(release, downloads, cache, await createUploader());
      status = 'verified';
    } catch (error) {
      // Keep the website available, but make the problem visible after deployment.
      status = 'failed';
      console.error('::error::Tencent COS sync failed: ' + error.message);
    }
  }
  if (process.env.GITHUB_OUTPUT) await appendFile(process.env.GITHUB_OUTPUT, 'mirror=' + status + '\n');
  const page = 'docs/index.html';
  const html = await readFile(page, 'utf8');
  const marker = '<script type="application/json" id="site-release">null</script>';
  if (!html.includes(marker)) throw Error('Missing release placeholder in ' + page);
  await writeFile(page, html.replace(marker, marker.replace('null', JSON.stringify(downloads))));
  await mkdir('.cache', { recursive: true });
  await writeFile(cachePath, JSON.stringify(cache));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await build();
