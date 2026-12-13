# Lede

> **本地优先的仿生科研英文文献阅读与轻量管理应用**  
> Local-first bionic reading & lightweight paper manager for researchers.

Lede 帮你直接读英文论文。导入后可以先打开原 PDF，等本机完成版面解析，再切换到词首加粗的精读视图。遇到难词或长句时单独查译，把生词、高亮和笔记留在本机。

## 核心特性 / Highlights

- **本机 PDF 解析** 使用 `pypdfium2` 和约 67 MB 的 `PP-DocLayoutV3-FP16` 版面模型，重组跨栏正文，裁切公式、表格和插图。Windows 发行版内置模型，从源码运行时可自动下载并校验 SHA-256，或指定本地模型路径。
- **仿生阅读（Bionic Reading）**：纯行内 `<span>` 词首加粗，不破坏复制粘贴与 `Ctrl+F`；顶栏 `关 / 轻 / 中 / 重` 快捷切换，弹层细调加粗比例、尾字母柔和度、停用词/全大写缩写跳过、字体/字号/行距/栏宽；支持 `B` 开关与长按 `Space` 暂看原文。
- **严格按需翻译（不做全文翻译）**：统一接入任意 OpenAI 兼容接口（DeepSeek / 通义千问 / 硅基流动 / Gemini / OpenAI / 本地 Ollama 等）。单击单词弹出科研语境释义浮层（含浏览器朗读与一键收录）；划选或 `Shift+点击` 整句翻译并可固定折叠在段下。所有译文均落盘 SQLite 缓存，重复点击零 token 消耗。
- **原 PDF 同步对照与引用预览**：默认纯净单栏沉浸读，需要核对复杂图表/页码时一键展开侧边原 PDF，正文滚动停稳后自动对齐页码并淡闪对应区域；悬停文内 `[12]` 即可预览对应参考文献并支持跳转返回。
- **书库与检索** 支持多级专栏、标签、阅读状态、星标、一句话小结、继续阅读、跨论文检索和中文批注回跳。列表每页 50 篇，导入进度单独刷新。
- **从 Zotero 导入** 打开 Zotero，在设置的高级选项中允许本机应用通信，再在 Lede 导入窗口搜索个人文库并选择已下载的 PDF。Lede 只导入副本，后续改动不会同步回 Zotero。
- **生词本与笔记** 从论文打开生词本可查看本篇收录，切换到「全部论文」可跨篇检索。按 `/` 搜索，按 `↑` 或 `↓` 换词。复习时可隐藏释义，先读原句，再在词表中按空格查看释义。点击铅笔可编辑释义，点击例句可回到原词。支持按筛选结果导出 Markdown 和 UTF-8 BOM CSV。阅读页保留四色高亮、短批注和 Markdown 笔记。
- **精读翻页** 页码两侧的箭头可前后翻页，单栏和双栏都有分页线。点分页线旁的页码可对照原 PDF，点图表可放大查看。首页识别出的作者和机构保留普通字重。
- **页宽和专注阅读** 在纸张两侧向上滚动可加宽，向下滚动可收窄，双击留白恢复舒适页宽。点击顶部的页宽百分比可以选紧凑、舒适、宽幅，或关闭两侧滚轮调宽。正文上滚动可翻阅，`Ctrl + 滚轮` 调字号。`F` 进入专注模式，鼠标移到顶部可唤回工具栏，`Esc` 可退出。
- **纸色与字体** 顶部圆点可切换常用纸色，点旁边的下拉箭头可选八套配色，或自定义纸张、文字和强调色。打开 `Aa → 字体 → 本机字体` 可选择或输入已安装的字体名。配色和字体偏好保存在当前设备上。
- **版本提醒** 发现新正式版后，书库会展示更新内容，阅读页会在工具栏提示。可以选择明天提醒或跳过此版，也可在设置中关闭自动检查、手动查看更新。下载后请先退出应用再安装，便携版请保留原有数据目录。
- **书库备份** 整库 ZIP 备份不含 `settings.json` 和模型，解压后大小上限 2 GiB。更大书库请完全退出应用后复制整个数据目录，并妥善保管其中的密钥。
- **免配置试读** 空库打开示例论文，点击 `prosody` 等预置词即可查看语境释义。其他词句可在配置翻译服务后查询。

## 快速启动 / Quick Start

### Windows 直接下载使用（推荐，免配环境）
可从 [Lede 官网国内线路](https://xumuxi142857.github.io/Lede/#download) 或 [GitHub Releases](https://github.com/xumuxi142857/Lede/releases) 下载，两个安装包都内置了 `PP-DocLayoutV3-FP16` 离线模型。

- **安装版** `Lede-Setup-<版本>-win64.exe`：安装时可自选文献数据目录（默认 `%LOCALAPPDATA%\Lede\data`），升级与卸载均不会删除已有数据。
- **绿色版** `Lede-Portable-<版本>-win64.zip`：解压后双击 `Lede.exe` 即可运行，数据默认存放在同级 `data\` 目录。

双击 `Lede.exe` 后会以独立桌面窗口打开（基于系统自带 Edge WebView2），点关闭会最小化到右下角系统托盘，右键可随时显示窗口、在浏览器中打开、打开数据目录、重启或退出；在 **设置 → 备份与恢复** 中可更换数据保存位置，有新版本时会在主页左下角和设置页提示。

从 0.6.1 开始，Windows 客户端优先向腾讯云查询新版本。手动检查会同时核对 GitHub 的发布记录。更新窗口提供与当前安装方式一致的下载链接和 SHA-256。确认下载后，由你决定何时退出应用并安装。

> 推送形如 `v0.6.1` 的正式版标签后，GitHub Actions 自动构建、测试并发布 Windows 安装包，随后[同步腾讯云和官网](packaging/site/README.md)。本地打包可安装 `packaging/windows/requirements-build.txt` 后运行 `.\packaging\windows\build.ps1`。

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

本地文件解析无需发送原 PDF。通过 arXiv 导入需要联网。以下题录选项默认关闭，每次导入时单独授权。

- 在线查题录会将标题、DOI 或 arXiv 编号发送到 arXiv、Crossref 或 Semantic Scholar。
- 用模型提取题录会将 PDF 元数据和开头最多 2,400 个字符发送到所选模型服务。按需查译会发送所选词句和语境。远程模型可能计费，也可使用本机模型。

从源码启动时，运行数据默认存放在项目根目录下已忽略的 `data/`，可通过环境变量 `LEDE_DATA_DIR` 修改。Windows 桌面版可在设置中选择新目录，选择复制后会在下次启动时迁移并保留原目录。

- `data/lede.db`：SQLite 主库与 FTS5 索引
- `data/settings.json`：OpenAI 兼容 API Key 等本机配置（绝不提交仓库、接口返回自动脱敏、不打入备份 `.zip`）
- `data/models/`：经过 SHA-256 校验的 `PP-DocLayoutV3-FP16` ONNX 模型
- `data/papers/<id>/`：原始 PDF 与高清裁剪图资产

> 目前精读排版需要 PDF 包含文字层，纯扫描件暂不支持。复杂图表请对照原 PDF 核实。

## 开源协议 / License

[MIT](./LICENSE)
