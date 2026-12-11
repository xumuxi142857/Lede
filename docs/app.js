'use strict';

(function () {
  var REPO = 'xumuxi142857/Lede';
  var PRESETS = {
    off: { ratio: 0, tail: 100 },
    light: { ratio: 0.3, tail: 96 },
    medium: { ratio: 0.38, tail: 92 },
    heavy: { ratio: 0.48, tail: 84 },
  };

  var STOPWORDS = new Set([
    'a', 'an', 'the', 'and', 'or', 'but', 'of', 'in', 'on', 'at', 'to', 'for',
    'from', 'by', 'with', 'as', 'is', 'are', 'was', 'were', 'be', 'that', 'this',
    'while', 'under', 'across', 'into', 'than',
  ]);

  var GLOSSARY = {
    prosody: {
      phonetic: '/ˈprɒsədi/',
      pos: 'n.',
      zh: '韵律；语调（语音中的重音、停顿与起伏特征）',
      en: 'Stress, rhythm, and intonation patterns in spoken language.',
    },
    redundant: {
      phonetic: '/rɪˈdʌndənt/',
      pos: 'adj.',
      zh: '冗余的；重复多余的',
      en: 'Duplicative or unnecessary relative to signal already captured.',
    },
    disentanglement: {
      phonetic: '/ˌdɪsɪnˈtæŋɡlmənt/',
      pos: 'n.',
      zh: '解耦；表征分离（将混合因素拆分到独立子空间）',
      en: 'Separating mixed latent factors into distinct representations.',
    },
    degraded: {
      phonetic: '/dɪˈɡreɪdɪd/',
      pos: 'adj.',
      zh: '退化的；质量受损的（如带噪音频）',
      en: 'Lowered in fidelity due to noise, blur, or missing signal.',
    },
    calibration: {
      phonetic: '/ˌkælɪˈbreɪʃn/',
      pos: 'n.',
      zh: '校准度（预测置信度与真实准确率的吻合程度）',
      en: 'Alignment between predicted confidence and empirical accuracy.',
    },
    dropout: {
      phonetic: '/ˈdrɒpaʊt/',
      pos: 'n.',
      zh: '缺失；丢弃（此处指测试时部分模态不可用）',
      en: 'Unavailability or omission of a modality or unit at runtime.',
    },
  };

  var CITATIONS = {
    '[1]': {
      title: '[1] Tsai et al., ACL 2019',
      body: 'Multimodal Transformer for Unaligned Multimodal Language Sequences.',
    },
    '[2]': {
      title: '[2] Hazarika et al., ACM MM 2020',
      body: 'MISA: Modality-Invariant and -Specific Representations for Multimodal Sentiment Analysis.',
    },
  };

  var P1_SEGMENTS = [
    { text: 'Understanding human sentiment in conversational video requires integrating ' },
    { text: 'complementary signals from spoken language', highlight: true },
    { text: ', vocal ' },
    { word: 'prosody' },
    { text: ', and facial expressions ' },
    { cite: '[1]' },
    { text: '. Early approaches concatenated unaligned embeddings directly, leaving downstream classifiers vulnerable to distribution shift and ' },
    { word: 'redundant' },
    { text: ' noise across sensory channels.' },
  ];

  var P2_SEGMENTS = [
    { text: 'Recent representation ' },
    { word: 'disentanglement' },
    { text: ' frameworks ' },
    { cite: '[2]' },
    { text: ' show that separating common semantic intent from channel-specific style improves generalization. However, dense cross-attention treats ' },
    { word: 'degraded' },
    { text: ' audio and blurred frames identically to crisp transcripts, hurting ' },
    { word: 'calibration' },
    { text: ' under partial modality ' },
    { word: 'dropout' },
    { text: '.' },
  ];

  var COPY = {
    zh: {
      title: 'Lede — 纯本地英文文献仿生阅读器',
      langBtn: 'EN',
      navFeatures: '功能',
      navDownload: '下载',
      navFaq: '常见问题',
      eyebrow: 'Windows 独立桌面端 · 纯本地运行 · MIT 开源',
      heroTitle: '自己读完英文论文，只在卡壳处停一下。',
      heroSub:
        '把科研 PDF 在本机拆成适合长读的正文，用柔和的仿生词首加粗带视线前进。不做全文机翻，需要时再点词查义或译一句，顺手留好原 PDF 对照、Markdown 笔记和生词清单。',
      downloadSetup: '下载 Windows 安装版',
      downloadPortable: '绿色免安装版',
      heroNoteOffline: '已内置 67 MB 本地版面模型，装完免配环境',
      allReleases: '全部版本',
      demoBack: '← 回到主页',
      presetOff: '关',
      presetLight: '轻',
      presetMedium: '中',
      presetHeavy: '重',
      colSingle: '单栏',
      colTwo: '双栏',
      demoHint: '上面可直接试用：切换「关 / 轻 / 中 / 重」、换顶部纸色，或点击带虚线的英文词与 [1] 引用。',
      saveWord: '记入生词本',
      savedWord: '已收录',
      vocabSavedCount: function (n) {
        return n > 0 ? '示例已记 ' + n + ' 词' : '';
      },
      featuresTitle: '只保留读论文真正用得上的东西',
      f1Title: '纯本地 PDF 解析',
      f1Desc:
        '用 pypdfium2 配合内置的 PP-DocLayoutV3-FP16 模型（约 67 MB，SHA-256 校验）直接在本机处理，不上传文件，也不消耗解析 token。自动去掉页眉页脚、修复断行连字符并按阅读顺序重组双栏；公式、复杂表格、算法框与图表裁成高清图融纸显示。',
      f2Title: '不发虚的仿生阅读',
      f2Desc:
        '未加粗部分用混色实墨而不是半透明，长时间看字不糊；默认跳过常见虚词（the、and、of 等），词首加粗强度、字号、行距、栏宽都能细调。内置 6 种常见英文字体与白纸、暖纸、青纸、深灰四套纸色，不影响复制粘贴与搜索。',
      f3Title: '点词即译，不做全文翻',
      f3Desc:
        '单击单词看当前语境释义，划选或 Shift+点击 翻译整句并可折叠钉在段落下方，译文缓存在本地 SQLite，重复点击不再花钱。内置 DeepSeek、通义千问、智谱、Kimi、硅基流动、Gemini、OpenAI、Ollama 与自定义接口，Key 只留在你自己的硬盘里。',
      f4Title: '原 PDF 对照与实时笔记',
      f4Desc:
        '要核对图表或页码时一键拉开连续滚动的原 PDF，正文停稳后自动滚到对应位置。右侧笔记栏带常用格式工具栏，支持编辑、实时、预览三种视图（拉宽自动左右分栏）；生词本只保留词条、释义和来源原句回跳，没有打卡和记忆曲线。',
      f5Title: '像目录一样管理论文和笔记',
      f5Desc:
        '支持多级专栏、标签、星标、阅读状态与全文搜索。主页每篇论文都可以像 Zotero 一样点箭头展开，正文阅读、原 PDF 对照、写过的笔记摘要、高亮数和生词数收在同一条目下，点一下直接定位过去。',
      treePdf: 'PDF 正文阅读',
      treeSplit: '对照原 PDF',
      treeNote: '笔记',
      treeNoteSample: '把模态共享表征与私有情绪特征拆开后，残缺视觉输入下掉点小很多',
      treeHighlights: '高亮与批注',
      treeVocab: '生词',
      treeEmpty: '阅读时记笔记、高亮或存生词后会显示在这里',
      downloadTitle: '下载 Lede',
      downloadSub: '适用 Windows 10 / 11（64 位），数据完全保存在你自己指定的目录中。',
      cardSetupTitle: '安装版',
      recommended: '推荐',
      cardSetupDesc:
        '安装向导中可直接挑选数据保存位置（默认在 %LOCALAPPDATA%\\Lede\\data），支持免管理员权限安装与桌面快捷方式。以后覆盖升级或卸载都不会删除论文数据。',
      cardPortableTitle: '绿色免安装版',
      cardPortableDesc:
        '解压后双击 Lede.exe 即可启动，数据默认保存在同级 data 文件夹里（依赖同级 portable.flag），适合放进移动硬盘或自己的同步目录。',
      otherPlatforms: 'macOS / Linux 目前可通过仓库内的 start.sh 或 Docker 从源码运行。',
      faqTitle: '常见问题',
      q1: '软件免费吗？需要联网才能用吗？',
      a1: 'Lede 按 MIT 协议免费开源。PDF 解析模型已经打进安装包里，导入、阅读、高亮、记笔记和检索都完全离线；只有查词、译句和在线补全题录时需要联网，并填写你自己的大模型 API Key（也可以接本地 Ollama）。',
      q2: 'Windows 提示“未知发布者 / 已保护你的电脑”怎么办？',
      a2: '个人开源项目没有购买商业代码签名证书，SmartScreen 首次拦截属常见现象。点击提示里的「更多信息 → 仍要运行」即可。所有安装包均由 GitHub Actions 公开构建，可随时对照 SHA256SUMS.txt 或从源码自行打包。',
      q3: '论文、笔记和 API Key 存在哪里？',
      a3: '全部存在你自己本机的数据目录里（lede.db、settings.json 与 papers 文件夹），没有账号系统，也不上传任何私人数据。在右上角「设置 → 备份与恢复」可以随时打开目录、迁移到别的盘，或导出不含密钥的 .zip 备份。',
      q4: '关闭窗口后程序去哪了？怎么升级？',
      a4: '点窗口右上角 × 会最小化到右下角系统托盘，方便随时点开继续读；右键托盘图标可以显示窗口、在浏览器打开、打开数据目录、重启或彻底退出。有新版本时软件左下角和设置页会提示，下载新版覆盖安装即可保留全部数据。',
      q5: '支持纯图片扫描版 PDF 吗？',
      a5: '目前面向带有原生文字层的数字版英文论文 PDF；纯扫描件在导入时会被识别并提示暂不支持。',
      issues: '问题反馈',
      themes: { editorial: '白纸', sepia: '暖纸', mist: '青纸', graphite: '深灰' },
    },
    en: {
      title: 'Lede — Local Bionic Paper Reader',
      langBtn: '中文',
      navFeatures: 'Features',
      navDownload: 'Download',
      navFaq: 'FAQ',
      eyebrow: 'Windows Desktop · Local-First · MIT Open Source',
      heroTitle: 'Read English papers yourself. Pause only where it counts.',
      heroSub:
        'Lede parses research PDFs locally into clean readable text with subtle bionic word anchors. No full-text machine translation — look up only the words or sentences you miss, alongside the original PDF, live Markdown notes, and a minimal word ledger.',
      downloadSetup: 'Download for Windows',
      downloadPortable: 'Portable Archive',
      heroNoteOffline: 'Includes the verified 67 MB local layout model — no Python or Node setup',
      allReleases: 'All releases',
      demoBack: '← Home',
      presetOff: 'Off',
      presetLight: 'Light',
      presetMedium: 'Med',
      presetHeavy: 'Heavy',
      colSingle: '1 col',
      colTwo: '2 col',
      demoHint: 'Try it above: switch Off / Light / Med / Heavy, change the paper tone, or click a dotted word or [1].',
      saveWord: 'Save word',
      savedWord: 'Saved',
      vocabSavedCount: function (n) {
        return n > 0 ? n + ' saved in demo' : '';
      },
      featuresTitle: 'Only what helps while reading a paper',
      f1Title: 'Local PDF extraction',
      f1Desc:
        'Built on pypdfium2 and the bundled PP-DocLayoutV3-FP16 model (~67 MB, SHA-256 verified). Papers never leave your drive and cost zero parser tokens. Headers, footers, and broken soft hyphens are cleaned automatically; equations, tables, algorithms, and figures stay crisp as cropped assets.',
      f2Title: 'Crisp bionic anchors',
      f2Desc:
        'Trailing letters use solid color-mixed ink instead of hazy opacity, and common stopwords are skipped by default. Tune fixation length, tail tone, size, line height, and column width across 6 reading fonts and 4 paper tones without breaking copy or Ctrl+F.',
      f3Title: 'On-demand lookup only',
      f3Desc:
        'Click any word for a context-aware gloss, or select / Shift+click a sentence to translate and pin it collapsed below the paragraph. Translations cache in SQLite. Preset cards cover DeepSeek, Qwen, GLM, Kimi, SiliconFlow, Gemini, OpenAI, Ollama, and custom endpoints.',
      f4Title: 'Split PDF & live notes',
      f4Desc:
        'Open a smooth multi-page view of the original PDF whenever you need to double-check a table or page number; it aligns as your reading scroll settles. The notes pane offers edit, live preview, and preview modes, and the vocabulary list stays plain with source jump-back — no flashcards or streaks.',
      f5Title: 'Expandable library rows',
      f5Desc:
        'Organize with nested collections, tags, stars, reading status, and full-text search. Expand any row like Zotero to jump straight to the reader, split PDF view, saved note excerpt, highlight count, or paper-filtered vocabulary.',
      treePdf: 'PDF / Reader',
      treeSplit: 'Split original PDF',
      treeNote: 'Note',
      treeNoteSample: 'Separating invariant and private cues cuts drop under missing visual input',
      treeHighlights: 'Highlights',
      treeVocab: 'Vocabulary',
      treeEmpty: 'Notes, highlights, and saved words appear here as you read',
      downloadTitle: 'Download Lede',
      downloadSub: 'For 64-bit Windows 10 / 11. All files stay in a local folder you choose.',
      cardSetupTitle: 'Installer',
      recommended: 'Recommended',
      cardSetupDesc:
        'Pick your own data folder during setup (defaults to %LOCALAPPDATA%\\Lede\\data), with per-user install (no admin prompt required) and desktop shortcut. Upgrading or uninstalling never deletes your library.',
      cardPortableTitle: 'Portable (.zip)',
      cardPortableDesc:
        'Unzip and run Lede.exe directly. Stores data beside the executable in .\\data via portable.flag — handy for USB drives or synced folders.',
      otherPlatforms: 'On macOS / Linux, run from source via start.sh or Docker in the repository.',
      faqTitle: 'Frequently asked questions',
      q1: 'Is Lede free? Does it work offline?',
      a1: 'Yes, MIT open source. The layout model is bundled inside the download, so importing, reading, highlights, notes, and search all work offline. Internet access is only needed for word/sentence lookup with your own API key (or use local Ollama) and metadata lookup.',
      q2: 'Why does Windows SmartScreen warn about an unknown publisher?',
      a2: 'Releases are unsigned open-source builds without a paid code-signing certificate. Choose "More info → Run anyway", or verify SHA256SUMS.txt against the public GitHub Actions build log.',
      q3: 'Where are my papers, notes, and API keys stored?',
      a3: 'Strictly inside your chosen local folder (lede.db, settings.json, and papers/). There are no accounts or telemetry. Open or relocate the folder anytime in Settings, or export a .zip backup (keys excluded).',
      q4: 'Where does the app go when I close the window?',
      a4: 'Clicking × hides Lede to the Windows system tray so you can resume quickly. Right-click the tray icon to show the window, open in a browser, open your data folder, restart, or quit. New releases show up in the sidebar and Settings.',
      q5: 'Does it support scanned image-only PDFs?',
      a5: 'Lede currently targets digital research PDFs with an embedded text layer; scanned PDFs are detected and flagged as unsupported.',
      issues: 'Issues',
      themes: { editorial: 'Paper', sepia: 'Warm', mist: 'Mist', graphite: 'Graphite' },
    },
  };

  var state = {
    lang: document.documentElement.getAttribute('lang') === 'en' ? 'en' : 'zh',
    theme: document.documentElement.getAttribute('data-theme') || 'editorial',
    preset: 'medium',
    cols: 'single',
    savedWords: new Set(['disentanglement']),
    activeWord: null,
  };

  var demoSurface = document.getElementById('demo-surface');
  var demoArticle = document.getElementById('demo-article');
  var demoP1 = document.getElementById('demo-p1');
  var demoP2 = document.getElementById('demo-p2');
  var popover = document.getElementById('demo-popover');
  var popWord = document.getElementById('pop-word');
  var popPhonetic = document.getElementById('pop-phonetic');
  var popMeaning = document.getElementById('pop-meaning');
  var popFoot = document.getElementById('pop-foot');
  var popPos = document.getElementById('pop-pos');
  var popSave = document.getElementById('pop-save');
  var vocabCountEl = document.getElementById('demo-vocab-count');

  function appendBionicWord(parent, word, ratio) {
    if (ratio <= 0 || word.length <= 1 || STOPWORDS.has(word.toLowerCase())) {
      parent.appendChild(document.createTextNode(word));
      return;
    }
    var leadLen = Math.max(1, Math.min(word.length - 1, Math.ceil(word.length * ratio)));
    var lead = document.createElement('span');
    lead.className = 'b-lead';
    lead.textContent = word.slice(0, leadLen);
    var tail = document.createElement('span');
    tail.className = 'b-tail';
    tail.textContent = word.slice(leadLen);
    parent.appendChild(lead);
    parent.appendChild(tail);
  }

  function appendBionicText(parent, text, ratio) {
    var tokens = text.split(/([A-Za-z]+)/);
    for (var i = 0; i < tokens.length; i++) {
      var tok = tokens[i];
      if (!tok) continue;
      if (/^[A-Za-z]+$/.test(tok)) {
        appendBionicWord(parent, tok, ratio);
      } else {
        parent.appendChild(document.createTextNode(tok));
      }
    }
  }

  function renderParagraph(el, segments) {
    var cfg = PRESETS[state.preset] || PRESETS.medium;
    el.textContent = '';
    for (var i = 0; i < segments.length; i++) {
      var seg = segments[i];
      if (seg.text) {
        if (seg.highlight) {
          var mark = document.createElement('span');
          mark.className = 'demo-hl';
          appendBionicText(mark, seg.text, cfg.ratio);
          el.appendChild(mark);
        } else {
          appendBionicText(el, seg.text, cfg.ratio);
        }
      } else if (seg.word) {
        var btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'demo-word' + (state.savedWords.has(seg.word) ? ' is-saved' : '');
        btn.dataset.word = seg.word;
        appendBionicWord(btn, seg.word, cfg.ratio);
        btn.addEventListener('click', onWordClick);
        el.appendChild(btn);
      } else if (seg.cite) {
        var cbtn = document.createElement('button');
        cbtn.type = 'button';
        cbtn.className = 'demo-cite';
        cbtn.dataset.cite = seg.cite;
        cbtn.textContent = seg.cite;
        cbtn.addEventListener('click', onCiteClick);
        el.appendChild(cbtn);
      }
    }
  }

  function renderDemo() {
    var cfg = PRESETS[state.preset] || PRESETS.medium;
    document.documentElement.style.setProperty('--bionic-tail-pct', cfg.tail + '%');
    demoArticle.setAttribute('data-cols', state.cols);
    renderParagraph(demoP1, P1_SEGMENTS);
    renderParagraph(demoP2, P2_SEGMENTS);
    vocabCountEl.textContent = COPY[state.lang].vocabSavedCount(state.savedWords.size);
  }

  function placePopover(anchor) {
    popover.hidden = false;
    var sRect = demoSurface.getBoundingClientRect();
    var aRect = anchor.getBoundingClientRect();
    var pWidth = popover.offsetWidth || 280;
    var pHeight = popover.offsetHeight || 110;
    var left = aRect.left - sRect.left;
    if (left + pWidth > sRect.width - 12) left = sRect.width - pWidth - 12;
    if (left < 12) left = 12;
    var top = aRect.bottom - sRect.top + 8;
    if (top + pHeight > sRect.height - 10) {
      top = Math.max(10, aRect.top - sRect.top - pHeight - 8);
    }
    popover.style.left = Math.round(left) + 'px';
    popover.style.top = Math.round(top) + 'px';
  }

  function updateSaveButton() {
    if (!state.activeWord) return;
    var dict = COPY[state.lang];
    var saved = state.savedWords.has(state.activeWord);
    popSave.textContent = saved ? dict.savedWord : dict.saveWord;
    popSave.classList.toggle('is-saved', saved);
  }

  function onWordClick(e) {
    e.stopPropagation();
    var word = e.currentTarget.dataset.word;
    var entry = GLOSSARY[word];
    if (!entry) return;
    state.activeWord = word;
    popWord.textContent = word;
    popPhonetic.textContent = entry.phonetic;
    popMeaning.textContent = state.lang === 'en' ? entry.en : entry.zh;
    popPos.textContent = entry.pos;
    popFoot.hidden = false;
    updateSaveButton();
    placePopover(e.currentTarget);
  }

  function onCiteClick(e) {
    e.stopPropagation();
    var key = e.currentTarget.dataset.cite;
    var cite = CITATIONS[key];
    if (!cite) return;
    state.activeWord = null;
    popWord.textContent = cite.title;
    popPhonetic.textContent = '';
    popMeaning.textContent = cite.body;
    popFoot.hidden = true;
    placePopover(e.currentTarget);
  }

  function closePopover() {
    popover.hidden = true;
    state.activeWord = null;
  }

  popSave.addEventListener('click', function () {
    if (!state.activeWord) return;
    if (state.savedWords.has(state.activeWord)) {
      state.savedWords.delete(state.activeWord);
    } else {
      state.savedWords.add(state.activeWord);
    }
    updateSaveButton();
    renderDemo();
  });

  document.getElementById('pop-close').addEventListener('click', closePopover);
  document.addEventListener('click', function (e) {
    if (!popover.hidden && !popover.contains(e.target)) {
      closePopover();
    }
  });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') closePopover();
  });

  function applyTheme(next) {
    state.theme = next;
    document.documentElement.setAttribute('data-theme', next);
    try {
      localStorage.setItem('lede.site.theme', next);
    } catch (e) {}
    document.querySelectorAll('.theme-dot').forEach(function (dot) {
      dot.classList.toggle('is-active', dot.dataset.setTheme === next);
    });
  }

  function applyLang(next) {
    state.lang = next;
    var dict = COPY[next];
    document.documentElement.setAttribute('lang', next === 'en' ? 'en' : 'zh-CN');
    document.title = dict.title;
    document.getElementById('lang-toggle').textContent = dict.langBtn;
    try {
      localStorage.setItem('lede.site.lang', next);
    } catch (e) {}
    document.querySelectorAll('[data-i18n]').forEach(function (el) {
      var key = el.dataset.i18n;
      if (typeof dict[key] === 'string') {
        el.textContent = dict[key];
      }
    });
    document.querySelectorAll('.theme-dot').forEach(function (dot) {
      var label = dict.themes[dot.dataset.setTheme];
      if (label) {
        dot.title = label;
        dot.setAttribute('aria-label', label);
      }
    });
    if (state.activeWord && !popover.hidden) {
      popMeaning.textContent = next === 'en' ? GLOSSARY[state.activeWord].en : GLOSSARY[state.activeWord].zh;
      updateSaveButton();
    }
    vocabCountEl.textContent = dict.vocabSavedCount(state.savedWords.size);
  }

  document.querySelectorAll('.theme-dot').forEach(function (dot) {
    dot.addEventListener('click', function () {
      applyTheme(dot.dataset.setTheme);
    });
  });

  document.getElementById('lang-toggle').addEventListener('click', function () {
    applyLang(state.lang === 'zh' ? 'en' : 'zh');
  });

  document.querySelectorAll('[data-preset]').forEach(function (btn) {
    btn.addEventListener('click', function () {
      state.preset = btn.dataset.preset;
      document.querySelectorAll('[data-preset]').forEach(function (b) {
        b.classList.toggle('is-active', b === btn);
      });
      renderDemo();
    });
  });

  document.querySelectorAll('[data-cols]').forEach(function (btn) {
    btn.addEventListener('click', function () {
      state.cols = btn.dataset.cols;
      document.querySelectorAll('[data-cols]').forEach(function (b) {
        b.classList.toggle('is-active', b === btn);
      });
      closePopover();
      renderDemo();
    });
  });

  function wireTreeToggle(btnId, panelId) {
    var btn = document.getElementById(btnId);
    var panel = document.getElementById(panelId);
    if (!btn || !panel) return;
    function toggle() {
      var open = panel.hidden;
      panel.hidden = !open;
      btn.classList.toggle('is-open', open);
      btn.setAttribute('aria-expanded', open ? 'true' : 'false');
    }
    btn.addEventListener('click', toggle);
    btn.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        toggle();
      }
    });
  }

  wireTreeToggle('tree-p1-btn', 'tree-p1-children');
  wireTreeToggle('tree-p2-btn', 'tree-p2-children');

  function safeHttps(url) {
    return typeof url === 'string' && url.indexOf('https://') === 0 ? url : '';
  }

  function formatMb(bytes) {
    return typeof bytes === 'number' && bytes > 0 ? Math.round(bytes / (1024 * 1024)) + ' MB' : '';
  }

  function hydrateLatestRelease() {
    fetch('https://api.github.com/repos/' + REPO + '/releases/latest', {
      headers: { Accept: 'application/vnd.github+json' },
    })
      .then(function (resp) {
        return resp.ok ? resp.json() : null;
      })
      .then(function (data) {
        if (!data || !data.tag_name) return;
        document.getElementById('release-version').textContent = data.tag_name;
        var assets = Array.isArray(data.assets) ? data.assets : [];
        var setup = assets.find(function (a) {
          var n = String(a.name || '').toLowerCase();
          return n.indexOf('setup') !== -1 && n.endsWith('.exe');
        });
        var portable = assets.find(function (a) {
          var n = String(a.name || '').toLowerCase();
          return n.indexOf('portable') !== -1 && n.endsWith('.zip');
        });
        var sums = assets.find(function (a) {
          return String(a.name || '') === 'SHA256SUMS.txt';
        });
        if (setup && safeHttps(setup.browser_download_url)) {
          document.getElementById('hero-setup-link').href = setup.browser_download_url;
          document.getElementById('card-setup-link').href = setup.browser_download_url;
          document.getElementById('card-setup-name').textContent = setup.name;
          var sSize = formatMb(setup.size);
          if (sSize) document.getElementById('hero-setup-size').textContent = sSize;
        }
        if (portable && safeHttps(portable.browser_download_url)) {
          document.getElementById('hero-portable-link').href = portable.browser_download_url;
          document.getElementById('card-portable-link').href = portable.browser_download_url;
          document.getElementById('card-portable-name').textContent = portable.name;
          var pSize = formatMb(portable.size);
          if (pSize) document.getElementById('hero-portable-size').textContent = pSize;
        }
        if (sums && safeHttps(sums.browser_download_url)) {
          document.getElementById('checksum-link').href = sums.browser_download_url;
        }
      })
      .catch(function () {
        // Keep safe releases/latest fallback links when offline or rate-limited.
      });
  }

  applyTheme(state.theme);
  applyLang(state.lang);
  renderDemo();
  hydrateLatestRelease();
})();
