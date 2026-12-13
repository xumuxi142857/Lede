import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { latestRelease, selectDownloads } from './downloads.mjs';
import { createUploader, syncRelease } from './sync.mjs';

const cachePath = '.cache/lede-mirror.json';

async function build() {
  const cache = JSON.parse(await readFile(cachePath, 'utf8').catch(() => '{}'));
  const release = await latestRelease();
  const downloads = await selectDownloads(release, cache);
  let status = 'disabled';
  if (process.env.SYNC_LEDE_COS === 'true') {
    try {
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

await build();
