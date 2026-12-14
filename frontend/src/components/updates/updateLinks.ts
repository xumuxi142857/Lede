import type { UpdateCheckResult } from '../../api/types';

const official = 'xumuxi142857/Lede';
const china = 'https://lede-download-1308654574.cos.ap-shanghai.myqcloud.com';

export interface UpdateLinks {
  release?: string;
  github?: string;
  china?: string;
  sha256?: string;
}

// Only expose canonical URLs. The repository comes from local backend
// configuration, never from release notes or a mirror-provided redirect.
export function updateLinks(info: UpdateCheckResult): UpdateLinks {
  const repo = info.github_repo ?? official;
  const version = info.latest_version;
  if (!info.ok || !info.has_update || typeof version !== 'string' ||
      !/^\d+(?:\.\d+){1,3}(?:\+[A-Za-z0-9.-]+)?$/.test(version)) return {};
  if (typeof repo !== 'string' || !/^[\w-][\w.-]*\/[\w.-]+$/.test(repo) || /\/\.{1,2}$/.test(repo)) return {};

  const releases = `https://github.com/${repo}/releases`;
  const tag = ['v', '', 'V'].map(prefix => encodeURIComponent(prefix + version))
    .find(candidate => info.release_url === `${releases}/tag/${candidate}`);
  if (!tag) return {};
  const links: UpdateLinks = { release: info.release_url };
  const name = info.asset_name;
  if (info.package_pending || typeof name !== 'string' ||
      !Number.isSafeInteger(info.asset_size) || (info.asset_size ?? 0) <= 0) return links;

  const windows = name === `Lede-Setup-${version}-win64.exe` || name === `Lede-Portable-${version}-win64.zip`;
  const mac = ['arm64', 'x86_64'].some(arch => name === 'Lede-Setup-' + version + '-macos-' + arch + '.dmg');
  // Older macOS names and self-hosted versions stay GitHub-only.
  const dmg = /^[\w.+-]+\.dmg$/i.test(name);
  const custom = repo !== official && /^[\w.+-]+\.(?:zip|exe)$/i.test(name);
  if (!windows && !dmg && !custom) return links;

  const github = `${releases}/download/${tag}/${encodeURIComponent(name)}`;
  // Versions before the mirror was introduced only provided download_url.
  if ((info.github_download_url ?? info.download_url) !== github) return links;
  links.github = github;
  if (typeof info.asset_sha256 === 'string' && /^[a-f0-9]{64}$/.test(info.asset_sha256)) links.sha256 = info.asset_sha256;
  if (repo === official && (windows || mac) && info.download_source === 'cos' && links.sha256 &&
      /^v\d+\.\d+\.\d+$/.test(tag) && info.download_url === `${china}/${name}`) {
    links.china = info.download_url;
  }
  return links;
}
