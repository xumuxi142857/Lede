# Lede

> **本地优先的仿生科研英文文献阅读与轻量管理应用**  
> Local-first bionic reading & lightweight paper manager for researchers.

Lede 拒绝用「一键全文机翻」取代阅读：导入论文 PDF 后在**本机数秒拆解双栏版面**，用柔和的仿生阅读（Bionic Reading）词首锚点引导视线，只在卡壳的单词或句子处轻点即译，并顺手沉淀生词、高亮与笔记。

## 核心特性 / Highlights

- **纯本地 PDF 提取（零云端上传、零解析 Token）**：采用 `pypdfium2`（Apache-2.0）+ 轻量 ONNX 版面检测模型 `PP-DocLayoutV3-FP16`（约 67 MB，首次自动下载并校验 SHA-256，支持 `hf-mirror.com` 镜像回退及本地离线路径）。自动剔除页眉/页脚与侧边噪声、按跨栏阅读顺序重组正文，并将独立公式、复杂合并表格、算法框与图表直接高清裁图为 PNG 无缝融纸渲染。
- **仿生阅读（Bionic Reading）**：纯行内 `<span>` 词首加粗，不破坏复制粘贴与 `Ctrl+F`；顶栏 `关 / 轻 / 中 / 重` 快捷切换，弹层细调加粗比例、尾字母柔和度、停用词/全大写缩写跳过、字体/字号/行距/栏宽；支持 `B` 开关与长按 `Space` 暂看原文。
- **严格按需翻译（不做全文翻译）**：统一接入任意 OpenAI 兼容接口（DeepSeek / 通义千问 / 硅基流动 / Gemini / OpenAI / 本地 Ollama 等）。单击单词弹出科研语境释义浮层（含浏览器朗读与一键收录）；划选或 `Shift+点击` 整句翻译并可固定折叠在段下。所有译文均落盘 SQLite 缓存，重复点击零 token 消耗。
- **原 PDF 同步对照与引用预览**：默认纯净单栏沉浸读，需要核对复杂图表/页码时一键展开侧边原 PDF，正文滚动停稳后自动对齐页码并淡闪对应区域；悬停文内 `[12]` 即可预览对应参考文献并支持跳转返回。
- **Zotero 式专栏与全文检索**：多级嵌套子专栏、论文多对多归属、自由标签、阅读状态（首次阅读超 10% 自动转为在读）与星标、一句话小结、SQLite FTS5 跨论文全文检索，并支持「首页片段小额 LLM + CrossRef / arXiv / Semantic Scholar」题录补全与顶会简称徽标。
- **极简生词本与笔记**：生词本只做纯净词汇清单（词/音标/语境释义/来源原句回跳/筛选/导出 Markdown 与 UTF-8 BOM CSV，无繁杂打卡与翻卡）；阅读页支持 4 色柔和高亮、短批注与本文自由 Markdown 笔记（导出 `.md`）。
- **温润学术杂志风 · 双语 · 备份**：象牙刊纸 / 暖纸护眼 / 暖炭暗夜三套主题，中/英界面切换，整库 `.zip` 备份与恢复（默认**不含** `settings.json` 密钥与 67 MB 模型文件）。
- **零配置开箱体验**：空库首次打开可点击「体验示例论文」，无需下载模型或填写 API Key 即可预览完整阅读交互。

## 快速启动 / Quick Start

### Windows 直接下载使用（推荐，免配环境）
前往本仓库 [Releases](https://github.com/xumuxi142857/Lede/releases) 页面下载（已内置校验好的 `PP-DocLayoutV3-FP16` 离线模型）：

- **安装版** `Lede-Setup-<版本>-win64.exe`：安装时可自选文献数据目录（默认 `%LOCALAPPDATA%\Lede\data`），升级与卸载均不会删除已有数据。
- **绿色版** `Lede-Portable-<版本>-win64.zip`：解压后双击 `Lede.exe` 即可运行，数据默认存放在同级 `data\` 目录。

双击 `Lede.exe` 后会以独立桌面窗口打开（基于系统自带 Edge WebView2），点关闭会最小化到右下角系统托盘，右键可随时显示窗口、在浏览器中打开、打开数据目录、重启或退出；在 **设置 → 备份与恢复** 中可更换数据保存位置，有新版本时会在主页左下角和设置页提示。

> 推送形如 `v0.1.0` 的 Git tag 后，`.github/workflows/release.yml` 会自动在 GitHub Actions 上构建、冒烟校验并发布上述安装包；本地打包可安装 `packaging/windows/requirements-build.txt` 后运行 `.\packaging\windows\build.ps1`。

### 从源码运行
环境要求：**Python 3.12+** 与 **Node.js 20+**（仅首次构建前端需要）。

### Windows
双击或运行：
```powershell
.\start.bat
```

### macOS / Linux
```bash
chmod +x start.sh
./start.sh
```

服务默认仅监听本机 `http://127.0.0.1:8421`。

### Docker
```bash
docker compose up -d --build
```

## 开发模式 / Development

```powershell
# 终端 1：启动 FastAPI 后端
.\.venv\Scripts\python.exe -m uvicorn lede.main:app --app-dir backend --reload --host 127.0.0.1 --port 8421

# 终端 2：启动 Vite 前端（自动代理 /api）
cd frontend
npm.cmd run dev
```

## 目录与数据安全 / Data & Privacy

所有运行数据默认存放在项目根目录下已 `.gitignore` 的 `data/`（可通过 `.env` / 环境变量 `LEDE_DATA_DIR` 修改）：

- `data/lede.db`：SQLite 主库与 FTS5 索引
- `data/settings.json`：OpenAI 兼容 API Key 等本机配置（绝不提交仓库、接口返回自动脱敏、不打入备份 `.zip`）
- `data/models/`：经过 SHA-256 校验的 `PP-DocLayoutV3-FP16` ONNX 模型
- `data/papers/<id>/`：原始 PDF 与高清裁剪图资产

> 说明：v1 面向包含原生文字层的数字版科研 PDF；纯扫描件会被自动识别并提示暂不支持（可选本地 OCR 留待后续扩展）。

## 开源协议 / License

[MIT](./LICENSE)
