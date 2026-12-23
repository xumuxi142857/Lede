'use strict';

(function () {
  var releaseInfo = document.getElementById('site-release');
  var release = releaseInfo && JSON.parse(releaseInfo.textContent);
  var PRESETS = {
    off: { ratio: 0, tail: 100, min: Infinity, stroke: 0, ink: 0 },
    light: { ratio: 0.28, tail: 96, min: 8, stroke: 0.014, ink: 48 },
    medium: { ratio: 0.36, tail: 93, min: 6, stroke: 0.023, ink: 79 },
    heavy: { ratio: 0.46, tail: 87, min: 2, stroke: 0.036, ink: 100 },
  };

  var FONT_VARS = {
    serif: 'var(--font-latex)',
    latex: '"Literata", Georgia, serif',
    palatino: 'var(--font-palatino)',
    source: '"Source Serif 4", Georgia, serif',
    sans: 'var(--font-ui)',
    newsreader: 'var(--font-serif)',
  };

  var STOPWORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'been', 'being', 'by', 'can', 'do',
  'for', 'from', 'had', 'has', 'have', 'he', 'in', 'into', 'is', 'it', 'its',
  'may', 'of', 'on', 'or', 'our', 'she', 'so', 'such', 'than', 'that', 'the',
  'their', 'them', 'these', 'they', 'this', 'those', 'to', 'was', 'we', 'were',
  'which', 'who', 'will', 'with',
]);

  var GLOSSARY = {
    prosody: {
      phonetic: '/ˈprɒsədi/',
      pos: 'n.',
      zh: '韵律；语调（语音里的重音、停顿与起伏）',
      en: 'Stress, rhythm, and intonation patterns in speech.',
    },
    redundant: {
      phonetic: '/rɪˈdʌndənt/',
      pos: 'adj.',
      zh: '冗余的；重复多余的',
      en: 'Unnecessarily duplicative across channels.',
    },
    disentanglement: {
      phonetic: '/ˌdɪsɪnˈtæŋɡlmənt/',
      pos: 'n.',
      zh: '解耦；表征分离',
      en: 'Separating mixed latent factors into independent subspaces.',
    },
    degraded: {
      phonetic: '/dɪˈɡreɪdɪd/',
      pos: 'adj.',
      zh: '退化的；质量受损的',
      en: 'Lowered in fidelity by noise or blur.',
    },
    calibration: {
      phonetic: '/ˌkælɪˈbreɪʃn/',
      pos: 'n.',
      zh: '校准度（预测置信度与真实准确率的吻合度）',
      en: 'Alignment between predicted confidence and empirical accuracy.',
    },
    dropout: {
      phonetic: '/ˈdrɒpaʊt/',
      pos: 'n.',
      zh: '缺失；丢弃（测试时部分模态不可用）',
      en: 'Omission or unavailability of a modality at runtime.',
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
    { text: '. Early approaches concatenated unaligned embeddings directly, leaving classifiers vulnerable to ' },
    { word: 'redundant' },
    { text: ' noise across sensory channels.' },
  ];

  var P2_SEGMENTS = [
    { text: 'As illustrated in ' },
    { fig: 'Fig. 1' },
    { text: ', recent representation ' },
    { word: 'disentanglement' },
    { text: ' frameworks ' },
    { cite: '[2]' },
    { text: ' separate shared intent from channel-specific style. Dense cross-attention still treats ' },
    { word: 'degraded' },
    { text: ' audio like crisp text, hurting ' },
    { word: 'calibration' },
    { text: ' under partial modality ' },
    { word: 'dropout' },
    { text: '.' },
  ];

  var COPY = {
    zh: {
      title: 'Lede — Stay in the flow of reading.',
      langBtn: 'EN',
      navWeb: '网页版',
      openWeb: '打开网页版',
      navSpec: '排版',
      navDownload: '下载',
      navFaq: '问答',
      eyebrow: release && release.macArm && release.macIntel ? 'Web · Windows · macOS · 本地解析 · MIT 开源' : '网页版与桌面版 · 本地解析 · MIT 开源',
      heroSub: '沉浸阅读、自然积累。',
      bionicLabel: '词首加粗',
      downloadSetup: 'Windows 安装版',
      downloadPortable: '便携版',
      sourceGitHub: 'GitHub 下载',
      sourceChina: '腾讯云国内下载',
      sourceSetupOnly: '安装版由腾讯云提供，便携版由 GitHub 提供',
      sourcePortableOnly: '安装版由 GitHub 提供，便携版由腾讯云提供',
      alternateSetup: 'GitHub 安装版',
      alternatePortable: 'GitHub 便携版',
      alternateLink: 'GitHub 备用下载',
      allReleases: '全部版本',
      releasePage: '查看最新发布页',
      tabHome: '主页',
      presetOff: '原文',
      presetLight: '轻',
      presetMedium: '中',
      presetHeavy: '重',
      colSingle: '单栏',
      colTwo: '双栏',
      tryWord: '点击下方的 prosody 查看释义。',
      demoHint: '点击 [1] 查看文献，点击 Fig. 1 看图。',
      libHint: '展开论文标题旁的箭头，查看笔记、高亮和生词。',
      backReader: '回到阅读预览 →',
      saveWord: '记入生词本',
      savedWord: '已收录',
      figCaption: 'Fig. 1: Decoupled Cross-Modal Gating 架构示意（点击正文里的图表引用直接预览）。',
      vocabSavedCount: function (n) {
        return n > 0 ? '已记 ' + n + ' 词' : '';
      },
      sideAll: '全部论文',
      sideUncat: '未分类',
      sideStar: '星标',
      sideCols: '专栏',
      col1: '多模态情感分析',
      col1Sub: '基准与数据集',
      col2: '大语言模型推理',
      pillAll: '全部',
      pillUnread: '未读',
      pillReading: '在读',
      pillDone: '已读',
      treePdf: 'PDF 正文',
      treePages1: '12 页',
      treePages2: '15 页',
      treeSplit: '对照原 PDF',
      treeNote: '笔记',
      treeNoteSample: '分开建模后，缺少视频时的准确率下降更少。',
      treeHighlights: '高亮与批注',
      treeVocab: '生词',
      treeEmpty: '这篇论文的笔记、高亮和生词会显示在这里。',
      t1Title: '八套纸色，六种字体预设',
      t1Sub: '点下方色卡和字体试读。桌面端还可自选纸张、文字和强调色，检查对比度，并在「Aa → 字体」里预览本机字体。',
      thEditorial: '白瓷',
      thSepia: '暖纸',
      thMist: '青雾',
      thGraphite: '墨夜',
      thFrost: '霜蓝',
      thBlush: '浅绯',
      thMidnight: '深海',
      thUmber: '褐墨',
      t2Title: '离线拆解双栏与图表',
      t2Sub: '内置约 67 MB 的版面模型。可折叠目录定位章节，单独放大图表，也能对照原 PDF。',
      pipeOut: '正文 · 公式 · 图表',
      t3Title: '记单词，也记表达',
      t3Sub: '划选短语，点「记表达」存下原句。写下自己的理解，日后也能搜到。查词和译句可选用下方服务。',
      t4Title: '文件留在你的硬盘里',
      t4Sub: '导入 PDF 时就能新建专栏。保存位置由你选，整个书库可备份为 ZIP 文件。',
      t5Title: '调页宽，专注阅读',
      t5Sub: '在纸张两侧滚动调页宽，双击留白还原。点击页码，输入数字后按回车跳转。划选文字，可加高亮、下划线或波浪线。',
      kBionic: '词首加粗',
      kSpace: '按住看原文',
      kFocus: '专注',
      kPdf: '原 PDF',
      kNote: '笔记',
      kFind: '搜本文',
      macTutorial: 'Mac 安装教程',
      macGuide: '在苹果菜单的「关于本机」里查看芯片。Lede 尚未通过 Apple 公证，首次打开时如遇提示，请查看安装教程。',
      macQuestion: 'Mac 上第一次打开 Lede 时提示无法验证，怎么办？',
      macAnswer: '先核对下载来源和安装包，再根据提示处理。',
      macHelp: '查看首次打开的详细步骤 →',
      macArmDesc: '适用于 M 系列芯片。',
      macIntelDesc: '适用于搭载 Intel 处理器的 Mac。',
      downloadTitle: '下载',
      downloadSub: 'Windows 10 / 11（64 位）· 内置离线版面模型',
      cardSetupTitle: '安装版',
      recommended: '推荐',
      cardSetupDesc: '向导里自选数据目录，免管理员权限，覆盖升级不删论文。',
      cardPortableTitle: '绿色便携版',
      cardPortableDesc: '解压双击即用，数据默认存在同级 data 目录。',
      otherPlatforms: '也可以用 start.sh 或 Docker 从源码运行。',
      faqTitle: '问答',
      qWeb: '用网页版读论文需要登录吗？',
      aWeb: '不用登录。导入的 PDF 在浏览器里解析，书库保存在当前网站。清除网站数据或切换域名后，本机书库不会跟着迁移。云书库需要自己的 CloudBase 环境，只有确认上传的论文才会同步。',
      q1: '完全离线也能用吗？',
      a1: 'PDF 解析、阅读、批注、搜索和收藏单词或表达都能离线使用。题录联网查询和模型提取默认关闭。查词译句时将所选内容和语境交给你配置的模型，也可连接本机 Ollama。',
      q2: 'Windows 提示“未知发布者”怎么办？',
      a2: '未购商业代码签名，点「更多信息 → 仍要运行」即可。安装包由 GitHub Actions 公开构建，可核对 SHA256SUMS.txt。',
      q3: '关掉窗口后程序去哪了？',
      a3: 'Windows 上点 × 会收到系统托盘，单击图标可恢复窗口。Mac 上关闭窗口或按 ⌘Q 即可退出。',
      q4: '支持纯扫描件 PDF 吗？',
      a4: '精读需要 PDF 自带文字层。网页版遇到扫描页会显示原 PDF，暂不支持 OCR。',
      q5: '怎样查看更新或稍后再提醒？',
      a5: '有新正式版时，书库会显示更新内容，阅读时只在顶栏提示。可选「明天提醒」或「跳过此版」。在「设置 → 版本与更新」可手动检查或关闭自动检查。升级前请退出 Lede，升级便携版时请保留原来的 data 文件夹。',
      issues: '反馈',
    },
    en: {
      title: 'Lede — Stay in the flow of reading.',
      langBtn: '中文',
      navWeb: 'Web reader',
      openWeb: 'Open web reader',
      navSpec: 'Design',
      navDownload: 'Download',
      navFaq: 'FAQ',
      eyebrow: release && release.macArm && release.macIntel ? 'Web · Windows · macOS · Local-First · MIT' : 'Web & desktop · Local-First · MIT',
      heroSub: 'Read deeply. Pick up new words as you go.',
      bionicLabel: 'Emphasis',
      downloadSetup: 'Windows installer',
      downloadPortable: 'Portable',
      sourceGitHub: 'Download from GitHub',
      alternateSetup: 'China mirror · Installer',
      alternatePortable: 'China mirror · Portable',
      alternateLink: 'Download from China mirror',
      allReleases: 'All releases',
      releasePage: 'View latest release',
      tabHome: 'Home',
      presetOff: 'Original',
      presetLight: 'Light',
      presetMedium: 'Medium',
      presetHeavy: 'Heavy',
      colSingle: '1 col',
      colTwo: '2 col',
      tryWord: 'Try the underlined word prosody to see its meaning in context.',
      demoHint: 'Click [1] for the reference or Fig. 1 for the figure.',
      libHint: 'Drag papers into collections, write topic notes, import by arXiv ID, and catch duplicate PDFs.',
      backReader: 'Back to reader →',
      saveWord: 'Save word',
      savedWord: 'Saved',
      figCaption: 'Fig. 1: Decoupled Cross-Modal Gating overview (inline figure preview on click).',
      vocabSavedCount: function (n) {
        return n > 0 ? n + ' saved' : '';
      },
      sideAll: 'All Papers',
      sideUncat: 'Uncategorized',
      sideStar: 'Starred',
      sideCols: 'Collections',
      col1: 'Multimodal Sentiment',
      col1Sub: 'Benchmarks',
      col2: 'LLM Reasoning',
      pillAll: 'All',
      pillUnread: 'Unread',
      pillReading: 'Reading',
      pillDone: 'Done',
      treePdf: 'Read paper',
      treePages1: '12 pages',
      treePages2: '15 pages',
      treeSplit: 'Compare with PDF',
      treeNote: 'Note',
      treeNoteSample: 'Separating shared and private cues lowers drop under missing visual input',
      treeHighlights: 'Highlights',
      treeVocab: 'Vocabulary',
      treeEmpty: 'Notes, highlights, and saved words show up here',
      t1Title: 'Eight paper tones, six font presets',
      t1Sub: 'Try the colors and fonts below. In the desktop app, choose your own paper, text and accent colors, check contrast, and preview installed fonts under Aa → Font.',
      thEditorial: 'Paper',
      thSepia: 'Warm',
      thMist: 'Mist',
      thGraphite: 'Graphite',
      thFrost: 'Frost',
      thBlush: 'Blush',
      thMidnight: 'Midnight',
      thUmber: 'Umber',
      t2Title: 'Offline layout & figure crops',
      t2Sub: 'A built-in 67 MB model processes PDFs locally. Navigate the collapsible outline, enlarge figures and tables, or compare with the original PDF.',
      pipeOut: 'Text · Math · Figures',
      t3Title: 'Save words and phrases',
      t3Sub: 'Select a phrase to save it with its sentence. Add a searchable note of your own. For translations, choose a service below.',
      t4Title: 'Files stay on your drive',
      t4Sub: 'Create a collection as you import PDFs. Choose where to keep your files and back up your library as a ZIP.',
      t5Title: 'Set the page width and focus',
      t5Sub: 'Scroll over a margin to resize the page. Double-click to reset. Type a page number and press Enter to jump. Mark text with a highlight or a straight or wavy underline.',
      kBionic: 'Emphasis',
      kSpace: 'Hold to peek',
      kFocus: 'Focus',
      kPdf: 'PDF',
      kNote: 'Notes',
      kFind: 'Find',
      macTutorial: 'Mac installation guide',
      macGuide: 'Check your chip in Apple menu → About This Mac. Lede is not notarized by Apple. If macOS blocks the first launch, see the guide.',
      macQuestion: 'What if macOS cannot verify Lede when I first open it?',
      macAnswer: 'Check the download source and the disk image before proceeding.',
      macHelp: 'See the first launch instructions →',
      macArmDesc: 'For Macs with an M-series chip.',
      macIntelDesc: 'For Macs with an Intel processor.',
      downloadTitle: 'Download',
      downloadSub: 'Windows 10 / 11 (64-bit) with offline layout model included.',
      cardSetupTitle: 'Installer',
      recommended: 'Recommended',
      cardSetupDesc: 'Pick your data folder during setup. Upgrades keep all papers intact.',
      cardPortableTitle: 'Portable (.zip)',
      cardPortableDesc: 'Unzip and launch Lede.exe directly. Stores data beside the app.',
      otherPlatforms: 'Run from source with start.sh or Docker.',
      faqTitle: 'FAQ',
      qWeb: 'Do I need an account for the web reader?',
      aWeb: 'No. Your browser processes PDFs locally and keeps your library on this site. Clearing site data removes that library. It does not move across domains. Cloud sync requires your own CloudBase environment and only uploads papers you choose.',
      q1: 'Does it work offline?',
      a1: 'Read, annotate, search and save words and phrases offline. Network metadata lookup and model extraction are opt-in. Lookups send selected text and context to your chosen model, which can be local Ollama.',
      q2: 'Why does Windows show SmartScreen?',
      a2: 'Releases are unsigned open-source builds. Pick "More info → Run anyway", or verify SHA256SUMS.txt.',
      q3: 'Where does it go when I close the window?',
      a3: 'On Windows, click the tray icon to reopen Lede. On Mac, closing the window or pressing ⌘Q quits the app.',
      q4: 'Are scanned PDFs supported?',
      a4: 'Reflow needs a text layer. The web reader displays scanned pages in their original layout without OCR.',
      q5: 'How do I check for updates or defer a reminder?',
      a5: 'The library shows release notes for new stable versions. While reading, you only see a toolbar notice. Choose “Remind me tomorrow” or “Skip this version”. In Settings you can check manually or turn off automatic checks. Quit Lede before upgrading. For portable installs, keep your existing data folder.',
      issues: 'Issues',
    },
  };

  var state = {
    lang: document.documentElement.getAttribute('lang') === 'en' ? 'en' : 'zh',
    theme: document.documentElement.getAttribute('data-theme') || 'editorial',
    preset: 'medium',
    cols: 'single',
    font: 'serif',
    appTab: 'reader',
    savedWords: new Set(['disentanglement']),
    activeWord: null,
  };

  var bionicSample = document.getElementById('bionic-sample');
  var sampleText = bionicSample.textContent;
  var demoSurface = document.getElementById('demo-surface');
  var demoArticle = document.getElementById('demo-article');
  var demoP1 = document.getElementById('demo-p1');
  var demoP2 = document.getElementById('demo-p2');
  var popover = document.getElementById('demo-popover');
  var popWord = document.getElementById('pop-word');
  var popPhonetic = document.getElementById('pop-phonetic');
  var popFigure = document.getElementById('pop-figure');
  var popMeaning = document.getElementById('pop-meaning');
  var popFoot = document.getElementById('pop-foot');
  var popPos = document.getElementById('pop-pos');
  var popSave = document.getElementById('pop-save');
  var vocabCountEl = document.getElementById('demo-vocab-count');

  function buildMiniFigureSvg() {
    var ns = 'http://www.w3.org/2000/svg';
    var svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 280 96');
    var boxes = [
      { x: 8, y: 10, w: 66, h: 22, fill: '#eef4f1', stroke: '#9ab9ab', label: 'Text' },
      { x: 8, y: 38, w: 66, h: 22, fill: '#f6f0e4', stroke: '#cbb894', label: 'Audio' },
      { x: 8, y: 66, w: 66, h: 22, fill: '#edf1f6', stroke: '#9fb4cb', label: 'Vision' },
      { x: 102, y: 20, w: 82, h: 56, fill: '#2d5a4e', stroke: '#2d5a4e', label: 'Gated Fusion', light: true },
      { x: 210, y: 34, w: 62, h: 28, fill: '#f8f7f2', stroke: '#ccc8bc', label: 'Score y' },
    ];
    var lines = [
      [74, 21, 102, 36],
      [74, 49, 102, 48],
      [74, 77, 102, 60],
      [184, 48, 210, 48],
    ];
    lines.forEach(function (pts) {
      var ln = document.createElementNS(ns, 'line');
      ln.setAttribute('x1', String(pts[0]));
      ln.setAttribute('y1', String(pts[1]));
      ln.setAttribute('x2', String(pts[2]));
      ln.setAttribute('y2', String(pts[3]));
      ln.setAttribute('stroke', '#9b988e');
      ln.setAttribute('stroke-width', '1.3');
      svg.appendChild(ln);
    });
    boxes.forEach(function (b) {
      var rect = document.createElementNS(ns, 'rect');
      rect.setAttribute('x', String(b.x));
      rect.setAttribute('y', String(b.y));
      rect.setAttribute('width', String(b.w));
      rect.setAttribute('height', String(b.h));
      rect.setAttribute('rx', '6');
      rect.setAttribute('fill', b.fill);
      rect.setAttribute('stroke', b.stroke);
      svg.appendChild(rect);
      var txt = document.createElementNS(ns, 'text');
      txt.setAttribute('x', String(b.x + b.w / 2));
      txt.setAttribute('y', String(b.y + b.h / 2 + 4));
      txt.setAttribute('text-anchor', 'middle');
      txt.setAttribute('font-size', '10');
      txt.setAttribute('font-family', 'system-ui, sans-serif');
      txt.setAttribute('fill', b.light ? '#f8f7f2' : '#2a2a26');
      txt.textContent = b.label;
      svg.appendChild(txt);
    });
    return svg;
  }

  function appendBionicWord(parent, word, cfg) {
    var stem = word.split('-')[0];
    if (word.replace(/-/g, '').length < cfg.min || stem.length <= 1 || /^[A-Z]{2,}|[a-z][A-Z]/.test(word) ||
        STOPWORDS.has(word.toLowerCase()) || state.savedWords.has(word)) {
      parent.appendChild(document.createTextNode(word));
      return;
    }
    var leadLen = stem.length <= 3 ? 1 : Math.max(1, Math.min(stem.length - 1, Math.round(Math.pow(stem.length, 0.92) * cfg.ratio + 0.2)));
    var lead = document.createElement('span');
    lead.className = 'b-lead';
    lead.textContent = word.slice(0, leadLen);
    var tail = document.createElement('span');
    tail.className = 'b-tail';
    tail.textContent = word.slice(leadLen);
    parent.appendChild(lead);
    parent.appendChild(tail);
  }

  function appendBionicText(parent, text, cfg) {
    var tokens = text.split(/([A-Za-z]+(?:-[A-Za-z]+)*)/);
    for (var i = 0; i < tokens.length; i++) {
      var tok = tokens[i];
      if (!tok) continue;
      if (/^[A-Za-z]/.test(tok)) {
        appendBionicWord(parent, tok, cfg);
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
          appendBionicText(mark, seg.text, cfg);
          el.appendChild(mark);
        } else {
          appendBionicText(el, seg.text, cfg);
        }
      } else if (seg.word) {
        var btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'demo-word' + (state.savedWords.has(seg.word) ? ' is-saved' : '');
        btn.dataset.word = seg.word;
        appendBionicWord(btn, seg.word, cfg);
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
      } else if (seg.fig) {
        var fbtn = document.createElement('button');
        fbtn.type = 'button';
        fbtn.className = 'demo-cite';
        fbtn.textContent = seg.fig;
        fbtn.addEventListener('click', onFigClick);
        el.appendChild(fbtn);
      }
    }
  }

  function renderDemo() {
    var cfg = PRESETS[state.preset] || PRESETS.medium;
    document.documentElement.style.setProperty('--bionic-tail-pct', cfg.tail + '%');
    document.documentElement.style.setProperty('--demo-font', FONT_VARS[state.font] || FONT_VARS.serif);
    var scale = { serif: 1, latex: 0.91, newsreader: 1.04, source: 0.96, palatino: 0.94, sans: 0.88 };
    document.documentElement.style.setProperty('--lead-stroke', (cfg.stroke * (scale[state.font] || 1)) + 'em');
    document.documentElement.style.setProperty('--lead-ink-pct', cfg.ink + '%');
    bionicSample.textContent = '';
    appendBionicText(bionicSample, sampleText, cfg);
    demoArticle.setAttribute('data-cols', state.cols);
    renderParagraph(demoP1, P1_SEGMENTS);
    renderParagraph(demoP2, P2_SEGMENTS);
    vocabCountEl.textContent = COPY[state.lang].vocabSavedCount(state.savedWords.size);
  }

  function placePopover(anchor) {
    popover.hidden = false;
    var sRect = demoSurface.getBoundingClientRect();
    var aRect = anchor.getBoundingClientRect();
    var pWidth = popover.offsetWidth || 300;
    var pHeight = popover.offsetHeight || 120;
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
    popFigure.hidden = true;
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
    popFigure.hidden = true;
    popMeaning.textContent = cite.body;
    popFoot.hidden = true;
    placePopover(e.currentTarget);
  }

  function onFigClick(e) {
    e.stopPropagation();
    state.activeWord = null;
    popWord.textContent = 'Fig. 1';
    popPhonetic.textContent = '';
    popFigure.textContent = '';
    popFigure.appendChild(buildMiniFigureSvg());
    popFigure.hidden = false;
    popMeaning.textContent = COPY[state.lang].figCaption;
    popFoot.hidden = true;
    placePopover(e.currentTarget);
  }

  function closePopover() {
    popover.hidden = true;
    state.activeWord = null;
  }

  popSave.addEventListener('click', function () {
    if (!state.activeWord) return;
    if (state.savedWords.has(state.activeWord)) state.savedWords.delete(state.activeWord);
    else state.savedWords.add(state.activeWord);
    updateSaveButton();
    renderDemo();
  });

  document.getElementById('pop-close').addEventListener('click', closePopover);
  document.addEventListener('click', function (e) {
    if (!popover.hidden && !popover.contains(e.target)) closePopover();
  });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') closePopover();
  });

  function switchAppTab(tab) {
    state.appTab = tab;
    closePopover();
    document.getElementById('pane-reader').hidden = tab !== 'reader';
    document.getElementById('pane-library').hidden = tab !== 'library';
    document.getElementById('reader-controls').hidden = tab !== 'reader';
    document.querySelectorAll('[data-app-tab]').forEach(function (btn) {
      var active = btn.dataset.appTab === tab;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-selected', active ? 'true' : 'false');
    });
  }

  document.querySelectorAll('[data-app-tab]').forEach(function (btn) {
    btn.addEventListener('click', function () {
      switchAppTab(btn.dataset.appTab);
    });
  });

  document.getElementById('back-to-reader').addEventListener('click', function () {
    switchAppTab('reader');
  });

  function applyTheme(next) {
    state.theme = next;
    document.documentElement.setAttribute('data-theme', next);
    try {
      localStorage.setItem('lede.site.theme', next);
    } catch (e) {}
    document.querySelectorAll('[data-set-theme]').forEach(function (el) {
      el.classList.toggle('is-active', el.dataset.setTheme === next);
      el.setAttribute('aria-pressed', String(el.dataset.setTheme === next));
    });
  }

  function applyLang(next) {
    state.lang = next;
    var dict = COPY[next];
    renderDownloads();
    document.documentElement.setAttribute('lang', next === 'en' ? 'en' : 'zh-CN');
    document.title = dict.title;
    document.getElementById('lang-toggle').textContent = dict.langBtn;
    try {
      localStorage.setItem('lede.site.lang', next);
    } catch (e) {}
    document.querySelectorAll('[data-i18n]').forEach(function (el) {
      var key = el.dataset.i18n;
      if (typeof dict[key] === 'string') {
        if (el.childNodes.length === 2 && el.lastChild.nodeName === 'SPAN') {
          el.firstChild.nodeValue = dict[key];
        } else {
          el.textContent = dict[key];
        }
      }
    });
    document.querySelectorAll('.theme-dot').forEach(function (dot) {
      var id = dot.dataset.setTheme;
      var label = dict['th' + id[0].toUpperCase() + id.slice(1)];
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

  document.querySelectorAll('[data-set-theme]').forEach(function (el) {
    el.addEventListener('click', function () {
      applyTheme(el.dataset.setTheme);
    });
  });

  document.querySelectorAll('[data-demo-font]').forEach(function (btn) {
    btn.style.fontFamily = FONT_VARS[btn.dataset.demoFont];
    btn.setAttribute('aria-pressed', String(btn.dataset.demoFont === state.font));
    btn.addEventListener('click', function () {
      state.font = btn.dataset.demoFont;
      document.querySelectorAll('[data-demo-font]').forEach(function (b) {
        b.classList.toggle('is-active', b === btn);
        b.setAttribute('aria-pressed', String(b === btn));
      });
      renderDemo();
    });
  });

  document.getElementById('lang-toggle').addEventListener('click', function () {
    applyLang(state.lang === 'zh' ? 'en' : 'zh');
  });

  document.querySelectorAll('[data-preset]').forEach(function (btn) {
    btn.setAttribute('aria-pressed', String(btn.dataset.preset === state.preset));
    btn.addEventListener('click', function () {
      state.preset = btn.dataset.preset;
      document.querySelectorAll('[data-preset]').forEach(function (b) {
        b.classList.toggle('is-active', b === btn);
        b.setAttribute('aria-pressed', String(b === btn));
      });
      if (state.appTab !== 'reader') switchAppTab('reader');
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

  function renderDownloads() {
    // Pages embeds the checked links in the HTML. No GitHub API or COS
    // request is needed on page load, including when changing languages.
    if (!release) return;
    var dict = COPY[state.lang];
    var preferChina = state.lang === 'zh';
    document.getElementById('release-version').textContent = release.tag;
    var hasMac = !!(release.macArm && release.macIntel);
    // A Mac browser cannot reliably distinguish Intel from Apple silicon.
    var mac = hasMac && /^Mac/.test(navigator.platform) && navigator.maxTouchPoints < 2;
    document.getElementById('hero-mac-guide').hidden = !mac;
    var hero = mac ? ['macArm', 'macIntel'] : ['setup', 'portable'];
    document.getElementById('mac-download').hidden = !hasMac;
    var other = document.getElementById('other-desktop');
    other.hidden = !hasMac;
    other.href = mac ? '#download' : '#mac-download';
    other.textContent = mac ? 'Windows ↓' : 'macOS ↓';
    var alternatives = {
      setup: dict.alternateSetup, portable: dict.alternatePortable,
      macArm: (preferChina ? 'GitHub' : 'China') + ' · Apple Silicon',
      macIntel: (preferChina ? 'GitHub' : 'China') + ' · Intel'
    };
    ['setup', 'portable', 'macArm', 'macIntel'].forEach(function (kind) {
      var visible = hero.includes(kind);
      document.getElementById('hero-' + kind + '-link').hidden = !visible;
      var asset = release[kind];
      var card = document.getElementById('card-' + kind + '-name');
      if (!asset) {
        card.textContent = dict.releasePage;
        return;
      }
      var china = preferChina && asset.china;
      var primary = china || asset.github;
      var size = (asset.size / 1048576).toFixed(1) + ' MiB';
      document.getElementById('hero-' + kind + '-link').href = primary;
      document.getElementById('card-' + kind + '-link').href = primary;
      document.getElementById('hero-' + kind + '-size').textContent = size;
      card.textContent = asset.name;
      document.getElementById('card-' + kind + '-route').hidden = false;
      document.getElementById('card-' + kind + '-source').textContent =
        (china ? dict.sourceChina : dict.sourceGitHub) + ' · ' + size;
      if (asset.china) {
        var heroAlt = document.getElementById('hero-' + kind + '-alt');
        var cardAlt = document.getElementById('card-' + kind + '-alt');
        heroAlt.hidden = !visible;
        cardAlt.hidden = false;
        heroAlt.href = cardAlt.href = china ? asset.github : asset.china;
        heroAlt.textContent = alternatives[kind];
        cardAlt.textContent = dict.alternateLink;
      }
    });
    var source = dict.sourceGitHub;
    if (preferChina) {
      var setup = release[hero[0]] && release[hero[0]].china;
      var portable = release[hero[1]] && release[hero[1]].china;
      if (setup && portable) source = dict.sourceChina;
      else if (mac && (setup || portable)) source = (setup ? 'Apple Silicon' : 'Intel') + ' · ' + dict.sourceChina;
      else if (setup) source = dict.sourceSetupOnly;
      else if (portable) source = dict.sourcePortableOnly;
    }
    document.getElementById('hero-route').hidden = false;
    document.getElementById('hero-source').textContent = source;
    if (release.checksum) {
      document.getElementById('checksum-link').href =
        (preferChina && release.checksum.china) || release.checksum.github;
    }
  }

  applyTheme(state.theme);
  applyLang(state.lang);
  renderDemo();
})();
