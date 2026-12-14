import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { LangId, UpdateCheckResult } from '../../api/types';
import { getMessages, I18nContext } from '../../i18n';
import { ReleaseDialog } from './UpdateNotices';
import { updateLinks } from './updateLinks';

const github = 'https://github.com/xumuxi142857/Lede/releases';
const cos = 'https://lede-download-1308654574.cos.ap-shanghai.myqcloud.com';
const release = github + '/tag/v0.6.0';
const setup = 'Lede-Setup-0.6.0-win64.exe';
const portable = 'Lede-Portable-0.6.0-win64.zip';
const sha256 = 'a1'.repeat(32);

function update(name = setup): UpdateCheckResult {
  return {
    ok: true, has_update: true, cached: false, latest_version: '0.6.0', current_version: '0.5.1',
    release_url: release, download_source: 'cos', download_url: cos + '/' + name,
    github_download_url: github + '/download/v0.6.0/' + name, github_repo: 'xumuxi142857/Lede',
    asset_name: name, asset_size: 152000000, asset_sha256: sha256,
    published_at: '', notes: 'Changes', error: '',
  };
}

function dialog(info: UpdateCheckResult, lang: LangId = 'zh') {
  return renderToStaticMarkup(
    <I18nContext.Provider value={{ lang, t: getMessages(lang), setLang: () => {} }}>
      <ReleaseDialog info={info} onClose={() => {}} onRespond={() => {}} />
    </I18nContext.Provider>,
  );
}

describe('update downloads', () => {
  it.each(['arm64', 'x86_64'])('keeps both verified Mac download routes for %s', arch => {
    const info = update('Lede-Setup-0.6.0-macos-' + arch + '.dmg');
    expect(updateLinks(info)).toEqual({ release, china: info.download_url, github: info.github_download_url, sha256 });
    expect(dialog(info)).toContain('⌘Q');
    expect(dialog(info, 'en')).toContain('Applications');
  });

  it.each([setup, portable])('offers the matching China link first and GitHub second for %s', name => {
    const info = update(name);
    expect(updateLinks(info)).toEqual({ release, china: info.download_url, github: info.github_download_url, sha256 });
    const html = dialog(info);
    expect([...html.matchAll(/href="([^"]+)"/g)].map(match => match[1]))
      .toEqual([info.download_url, info.github_download_url, release]);
    expect(html.match(/target="_blank" rel="noopener noreferrer"/g)).toHaveLength(3);
    expect(html).toContain('国内下载');
    expect(html).toContain('GitHub 备用下载');
    expect(html).toContain(name === setup ? '再运行安装包' : '保留原来的 data 文件夹');
    expect(html).toContain(sha256);
    const en = dialog(info, 'en');
    expect(en).toContain('Download from China');
    expect(en).toContain('GitHub backup download');
    expect(en).toContain('Remind me tomorrow');
    expect(en).toContain('Skip this version');
  });

  it('uses one GitHub action for GitHub-only and legacy responses', () => {
    const info = update();
    const url = info.github_download_url!;
    for (const change of [
      { download_source: 'github' as const },
      { download_source: undefined, github_download_url: undefined, github_repo: undefined },
    ]) {
      const result = { ...info, ...change, asset_sha256: undefined, download_url: url };
      expect(updateLinks(result)).toEqual({ release, github: url });
      const html = dialog(result);
      expect(html).toContain('GitHub 下载');
      expect(html).not.toContain('国内下载');
      expect(html).not.toContain('SHA-256');
    }
  });

  it('falls back to the same GitHub asset for untrusted or incomplete mirror metadata', () => {
    const info = update();
    for (const change of [
      { asset_sha256: 'bad' }, { asset_sha256: undefined }, { download_source: undefined },
      { download_url: info.download_url.replace('https:', 'http:') },
      { download_url: cos + '.example.test/' + setup }, { download_url: cos + '/' + portable },
      { download_url: info.download_url + '?redirect=unexpected' }, { download_url: 'javascript:alert(1)' },
    ]) {
      const links = updateLinks({ ...info, ...change });
      expect(links.china).toBeUndefined();
      expect(links.github).toBe(info.github_download_url);
    }
  });

  it('rejects a different repository, release, package or incomplete upload', () => {
    for (const change of [
      { github_download_url: 'https://github.com/other/Lede/releases/download/v0.6.0/' + setup },
      { github_download_url: github + '/download/v0.5.1/' + setup },
      { github_download_url: github + '/download/v0.6.0/' + portable },
      { github_download_url: '' }, { asset_size: 0 }, { package_pending: true },
    ]) {
      expect(updateLinks({ ...update(), ...change })).toEqual({ release });
    }
    expect(updateLinks(update('Lede-Setup-0.5.1-win64.exe'))).toEqual({ release });
    expect(dialog({ ...update(), package_pending: true })).toContain('安装包尚未就绪');
    const bad = { ...update(), release_url: 'https://github.com.example.test/releases/tag/v0.6.0' };
    expect(dialog(bad)).not.toContain('href=');
  });

  it('supports configured GitHub repositories and macOS without exposing a COS link', () => {
    const info = update('Lede-0.6.0-macos-arm64.dmg');
    expect(updateLinks(info)).toEqual({ release, github: info.github_download_url, sha256 });
    const custom = 'https://github.com/owner/reader/releases';
    const url = custom + '/download/v0.6.0/Setup.exe';
    const page = custom + '/tag/v0.6.0';
    expect(updateLinks({ ...update('Setup.exe'), github_repo: 'owner/reader', release_url: page,
      download_source: 'github', github_download_url: url, download_url: url,
    })).toEqual({ release: page, github: url, sha256 });
  });
});
