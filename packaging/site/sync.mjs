import { createHash } from 'node:crypto';
import { bucket, latestRelease, verifyMirror } from './downloads.mjs';

// Keep historical Windows-only releases usable during the transition.
function packageKinds(downloads) {
  const [major, minor] = downloads.tag.slice(1).split('.').map(Number);
  return major > 0 || minor >= 7 || downloads.macArm || downloads.macIntel
    ? ['setup', 'portable', 'macArm', 'macIntel'] : ['setup', 'portable'];
}
const manifestUrl = bucket + '/latest.json';
const partSize = 1024 * 1024;
const retryable = new Set(['RequestTimeout', 'SlowDown', 'ETIMEDOUT', 'ECONNRESET', 'ESOCKETTIMEDOUT']);

function safeCode(error) {
  // Never emit a request object, signed headers or arbitrary remote messages.
  const code = error?.code;
  return typeof code === 'string' && /^[A-Za-z][A-Za-z0-9]{1,38}$/.test(code) ? code : '';
}

// Use the low-level API to keep the upload ID in memory. No bucket listing
// or object deletion permission is needed, even on failure.
async function uploadPackage(client, options, bytes) {
  let init;
  try {
    init = await client.multipartInit(options);
  } catch (error) {
    if (error.statusCode !== 403) throw error;
    console.warn('Multipart upload is not authorized. Using a single PUT for ' + options.Key);
    return client.putObject({ ...options, Body: bytes });
  }
  const { Bucket, Region, Key } = options;
  const session = { Bucket, Region, Key, UploadId: init.UploadId };
  const count = Math.ceil(bytes.length / partSize);
  const parts = new Array(count);
  let next = 0;
  let failed;
  async function worker() {
    while (!failed && next < count) {
      const index = next++;
      const PartNumber = index + 1;
      const Body = bytes.subarray(index * partSize, (index + 1) * partSize);
      try {
        const part = { ...session, PartNumber, Body, ContentLength: Body.length };
        let result;
        for (let attempt = 1; ; attempt++) {
          try {
            result = await client.multipartUpload({ ...part });
            break;
          } catch (error) {
            if (failed || attempt >= 3 || !retryable.has(error.code)) throw error;
            console.warn(Key + ': retrying part ' + PartNumber + ' after ' + safeCode(error));
          }
        }
        const { ETag } = result;
        if (!ETag) throw Error('No part ETag');
        parts[index] = { PartNumber, ETag };
        console.log(Key + ': uploaded part ' + PartNumber + '/' + count);
      } catch (error) {
        console.warn(Key + ': part ' + PartNumber + ' failed: ' + (safeCode(error) || 'missing response'));
        failed = error;
      }
    }
  }
  try {
    await Promise.all(Array.from({ length: Math.min(4, count) }, worker));
    if (failed) throw failed;
    await client.multipartComplete({ ...session, Parts: parts });
  } catch (error) {
    await client.multipartAbort(session).catch(() => console.warn('Could not abort incomplete upload of ' + Key));
    throw error;
  }
}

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
      const options = {
        Bucket: 'lede-download-1308654574', Region: 'ap-shanghai',
        Key: key, ACL: 'public-read',
        ContentType: json ? 'application/json' : text ? 'text/plain' : 'application/octet-stream',
        CacheControl: json || text ? 'no-store' : 'public, max-age=3600',
        ContentDisposition: 'attachment',
      };
      if (!json && !text && bytes.length > partSize) await uploadPackage(client, options, bytes);
      else await client.putObject({ ...options, Body: bytes });
    } catch (error) {
      const code = safeCode(error);
      throw Error('PUT ' + key + ' failed (HTTP ' + (Number(error.statusCode) || 'network error') + ')' +
        (code ? ' ' + code : ''));
    }
  };
}

function releaseAssets(release, downloads) {
  return [...packageKinds(downloads), 'checksum'].map(kind => {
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
  const kinds = packageKinds(downloads);
  for (let i = 0; i < kinds.length; i += 2) {
    const packages = await Promise.allSettled(kinds.slice(i, i + 2).map(syncFile));
    const failed = packages.filter(p => p.status === 'rejected');
    if (failed.length) throw Error(failed.map(p => p.reason.message).join(' / '));
  }
  await syncFile('checksum');

  if (previous !== manifest) {
    await assertLatest();
    await put('latest.json', Buffer.from(manifest));
    if (await getManifest(request) !== manifest) throw Error('Public latest.json did not match');
  }
  console.log(downloads.tag + ': domestic update manifest verified');
}
