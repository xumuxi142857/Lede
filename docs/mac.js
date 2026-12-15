'use strict';

(function () {
  const byId = id => document.getElementById(id);
  const release = JSON.parse(byId('site-release').textContent);
  const packages = ['macArm', 'macIntel'].filter(key => release && release[key]);
  const translations = Array.from(document.querySelectorAll('[data-en]'), el => [el, el.textContent]);
  const button = byId('choose-dmg');
  const input = byId('dmg-file');
  const result = byId('verify-result');
  let english = document.documentElement.lang === 'en';
  let outcome = '';
  const messages = {
    checking: ['正在本机核对文件…', 'Checking the file on this device…'],
    macArm: ['文件与官方发布的 Apple 芯片版一致', 'File matches the Apple silicon release'],
    macIntel: ['文件与官方发布的 Intel 版一致', 'File matches the Intel release'],
    mismatch: [
      '文件与本页版本不符。请核对版本号，重新下载后再试。',
      'This file does not match this release. Check the version and download it again.',
    ],
    unavailable: [
      '浏览器无法核对文件。可用 SHA256SUMS.txt 手动比对。',
      'Verification unavailable. Compare the file with SHA256SUMS.txt manually.',
    ],
    error: [
      '无法读取文件，请重新选择下载完成的 .dmg 文件。',
      'Cannot read this file. Select the fully downloaded .dmg and try again.',
    ],
  };

  function showResult(status) {
    outcome = status;
    result.dataset.error = String(status === 'mismatch' || status === 'error');
    const tag = packages.includes(status) ? ' · ' + release.tag : '';
    byId('verify-return').hidden = !tag;
    result.textContent = status ? messages[status][english ? 1 : 0] + tag : '';
  }

  function render() {
    document.documentElement.lang = english ? 'en' : 'zh-CN';
    document.title = english ? 'Mac installation guide · Lede' : 'Mac 安装教程 · Lede';
    byId('lang-toggle').textContent = english ? '中文' : 'EN';
    translations.forEach(([el, zh]) => { el.textContent = english ? el.dataset.en : zh; });
    byId('apple-help').href = 'https://support.apple.com/' + (english ? 'en-us' : 'zh-cn') + '/102445';
    if (release) {
      byId('releases').href = 'https://github.com/xumuxi142857/Lede/releases/tag/' + release.tag;
      for (const key of packages) {
        const item = release[key];
        byId('card-' + key + '-link').href = (!english && item.china) || item.github;
      }
      if (release.checksum) byId('checksum-link').href = release.checksum.github;
      if (packages.length === 2) {
        const mirrors = packages.filter(key => release[key].china).length;
        byId('route').textContent = english ? 'Downloads from GitHub' :
          ['下载来自 GitHub', '部分安装包由腾讯云提供', '国内下载 · 腾讯云'][mirrors];
      }
    }
    showResult(outcome);
  }

  byId('lang-toggle').addEventListener('click', () => {
    english = !english;
    try { localStorage.setItem('lede.site.lang', english ? 'en' : 'zh'); } catch {}
    render();
  });

  function revealCheck() {
    if (location.hash === '#verify') byId('verify').open = true;
  }
  window.addEventListener('hashchange', revealCheck);
  document.querySelector('a[href="#verify"]').addEventListener('click', () => { byId('verify').open = true; });
  revealCheck();

  // Read only a file the visitor selected, and only if it matches a release size.
  // Verification uses the release metadata embedded at build time. No upload or API calls.
  if (window.crypto?.subtle && packages.length === 2 && packages.every(key => release[key].sha256)) {
    button.hidden = false;
    button.addEventListener('click', () => input.click());
    input.addEventListener('change', async () => {
      const file = input.files[0];
      if (!file) return;
      input.value = '';
      const candidates = packages.filter(key => release[key].size === file.size);
      if (!candidates.length) return showResult('mismatch');
      button.disabled = true;
      showResult('checking');
      try {
        const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
        const hex = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
        showResult(candidates.find(key => release[key].sha256 === hex) || 'mismatch');
      } catch {
        showResult('error');
      } finally {
        button.disabled = false;
      }
    });
  } else {
    outcome = 'unavailable';
  }
  render();
})();
