import { createHash } from 'node:crypto';
import { bucket, latestRelease, verifyMirror } from './downloads.mjs';

const kinds = ['setup', 'portable', 'checksum'];
const manifestUrl = bucket + '/latest.json';

// Only the Pages upload step has these credentials. Avoid passing SDK errors
// (which may include signed request headers) to the Actions logger.
export async function createUploader() {
  const SecretId = process.env.TENCENT_SECRET_ID?.trim();
  const SecretKey = process.env.TENCENT_SECRET_KEY?.trim();
  if (!SecretId || !SecretKey) throw Error('Set TENCENT_SECRET_ID and TENCENT_SECRET_KEY in Actions Secrets');
  const { default: COS } = await import('cos-nodejs-sdk-v5');
  const client = new COS({
    SecretId, SecretKey, Protocol: 'https:', Timeout: 180000, UploadCheckContentMd5: true,
  });
  return async (key, bytes) => {
    const json = key === 'latest.json';
    const text = key === 'SHA256SUMS.txt';
    try {
      console.log('Uploading ' + key + ' (' + bytes.length + ' bytes)');
      // One PUT, including the object ACL. No bucket-wide or delete privileges.
      await client.putObject({
        Bucket: 'lede-download-1308654574', Region: 'ap-shanghai',
        Key: key, Body: bytes, ACL: 'public-read',
        ContentType: json ? 'application/json' : text ? 'text/plain' : 'application/octet-stream',
        CacheControl: json || text ? 'no-store' : 'public, max-age=3600',
        ContentDisposition: 'attachment',
      });
    } catch (error) {
      throw Error('PUT ' + key + ' failed (HTTP ' + (Number(error.statusCode) || 'network error') + ')');
    }
  };
}

function releaseAssets(release, downloads) {
  return kinds.map(kind => {
    const item = downloads[kind];
    const asset = item && release.assets.find(a => a.name === item.name && a.state === 'uploaded');
    if (!asset || !/^sha256:[0-9a-f]{64}$/.test(asset.digest) || asset.size !== item.size) {
      throw Error('Missing complete GitHub release asset: ' + kind);
    }
    return {
      name: item.name, state: 'uploaded', size: item.size, digest: asset.digest,
      browser_download_url: bucket + '/' + item.name,
    };
  });
}

async function getManifest(request) {
  const response = await request(manifestUrl, {
    cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(15000),
  });
  // A private bucket also returns 403 for a missing object.
  if ([403, 404].includes(response.status)) return '';
  if (response.status !== 200) throw Error('Reading latest.json failed: HTTP ' + response.status);
  return response.text();
}

export async function syncRelease(release, downloads, cache, put, request = fetch, current = latestRelease) {
  const assets = releaseAssets(release, downloads);
  const manifest = JSON.stringify({
    tag_name: downloads.tag, draft: false, prerelease: false,
    html_url: 'https://github.com/xumuxi142857/Lede/releases/tag/' + downloads.tag,
    published_at: release.published_at, body: (release.body || '').slice(0, 1200), assets,
  }) + '\n';
  const previous = await getManifest(request);
  async function assertLatest() {
    // A newer tag or replacement asset may have landed while uploading.
    const latest = await current();
    if (latest.tag_name !== downloads.tag || latest.draft || latest.prerelease ||
        JSON.stringify(releaseAssets(latest, downloads)) !== JSON.stringify(assets)) {
      throw Error('The latest GitHub release changed during sync. Retry with the new release.');
    }
  }

  async function syncFile(kind) {
    const item = downloads[kind];
    if (item.china) return;
    const asset = assets.find(a => a.name === item.name);
    console.log('Retrieving ' + asset.name + ' from GitHub');
    const response = await request(item.github, { signal: AbortSignal.timeout(180000) });
    if (!response.ok) throw Error('GitHub download failed: ' + asset.name + ' HTTP ' + response.status);
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length !== asset.size || 'sha256:' + createHash('sha256').update(bytes).digest('hex') !== asset.digest) {
      throw Error('GitHub asset digest mismatch: ' + asset.name);
    }
    if (kind === 'checksum') await assertLatest();
    await put(asset.name, bytes);
    item.china = await verifyMirror(asset, cache, request);
    if (!item.china) throw Error('Cannot verify public download: ' + asset.name);
  }

  // Independent transfers can overlap on a slow route to Shanghai. Wait for
  // both even on failure, so a retry only needs to fill the remaining gap.
  const packages = await Promise.allSettled([syncFile('setup'), syncFile('portable')]);
  const failed = packages.find(p => p.status === 'rejected');
  if (failed) throw failed.reason;
  await syncFile('checksum');

  if (previous !== manifest) {
    await assertLatest();
    await put('latest.json', Buffer.from(manifest));
    if (await getManifest(request) !== manifest) throw Error('Public latest.json did not match');
  }
  console.log(downloads.tag + ': domestic update manifest verified');
}
