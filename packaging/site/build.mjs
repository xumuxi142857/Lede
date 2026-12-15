import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { latestRelease, selectDownloads } from './downloads.mjs';
import { createUploader, syncRelease } from './sync.mjs';

const cachePath = '.cache/lede-mirror.json';

// Render the default Chinese downloads before app.js loads. Use only the
// versioned names and URLs constructed by selectDownloads, never release notes.
function renderDownloads(html, downloads) {
  function setLink(id, asset) {
    if (!asset) return;
    const href = new RegExp('(id="' + id + '"[^>]*?href=")[^"]*"');
    html = html.replace(href, (_, prefix) => prefix + (asset.china || asset.github) + '"');
  }
  function setText(id, value) {
    html = html.replace(new RegExp('(id="' + id + '">)[^<]*'), (_, prefix) => prefix + value);
  }
  setText('release-version', downloads.tag);
  const kinds = ['setup', 'portable'];
  if (downloads.macArm && downloads.macIntel) {
    kinds.push('macArm', 'macIntel');
    html = html.replace('id="mac-download" hidden', 'id="mac-download"');
  }
  for (const kind of kinds) {
    const asset = downloads[kind];
    setLink('hero-' + kind + '-link', asset);
    setLink('card-' + kind + '-link', asset);
    setText('card-' + kind + '-name', asset?.name ?? '查看最新发布页');
    if (asset) setText('hero-' + kind + '-size', (asset.size / 1048576).toFixed(1) + ' MiB');
  }
  setLink('checksum-link', downloads.checksum);
  return html;
}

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
  const marker = '<script type="application/json" id="site-release">null</script>';
  for (const page of ['docs/index.html', 'docs/mac.html']) {
    const html = await readFile(page, 'utf8');
    if (!html.includes(marker)) throw Error('Missing release placeholder in ' + page);
    const rendered = renderDownloads(html, downloads);
    await writeFile(page, rendered.replace(marker, marker.replace('null', JSON.stringify(downloads))));
  }
  await mkdir('.cache', { recursive: true });
  await writeFile(cachePath, JSON.stringify(cache));
}

await build();
