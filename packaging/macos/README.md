# Lede for macOS

目标系统为 macOS 14 或更高版本。M 系列用 arm64，Intel 用 x86_64。安装完成后不依赖 Python、Node.js 或另行下载的模型。

## 在 Mac 上试装

如果拿到的是构建包，请解压到可写目录。准备好 Python 3.12 和 Apple 命令行开发工具后，双击根目录下的 **Build Lede.command**。也可在解压目录运行以下命令。

~~~bash
bash "Build Lede.command"
~~~

构建包含前端和离线模型。带 wheels 文件夹的构建包还包含两种芯片的 Python 依赖。每次只构建当前 Mac 对应的那一版。脚本会打开测试窗口，确认阅读器加载后自动关闭，成功后打开 release 文件夹。整个流程不会发布版本。

如果使用完整项目源码，请先准备 Node.js 22 和 Python 3.12，从仓库根目录运行以下命令。首次构建需要联网下载依赖，已有模型可用 LEDE_LOCAL_MODEL_SOURCE 指定。

~~~bash
bash "packaging/macos/Build Lede.command"
~~~

## 安装和验收

1. 打开 release 目录里的 DMG。把 Lede 拖进「应用程序」，弹出磁盘映像，再从「应用程序」启动。
2. 试读示例论文，导入一份自己的 PDF。试试 ⌘F 搜索、按 P 对照原文、查词和收藏。
3. 从设置导出备份。按 ⌘Q 退出再打开，检查阅读位置和生词。数据默认保存在 ~/Library/Application Support/Lede/data，日志为同级的 lede.log。

## 打包与分发

打包脚本会校验内置模型、应用签名和芯片架构。它在临时目录运行打包后的程序，用示例 PDF 实测渲染与版面识别，并在 Cocoa 窗口检查前端和原生文件接口。全部通过后才生成、校验 DMG。两种 Mac 安装包都以 Lede-Setup- 开头，沿用腾讯云的上传权限。

默认执行本地签名，未经过 Apple 公证。从互联网下载后 macOS 可能拦截打开。已有 Developer ID Application 证书和公证凭据时，可在本机设置 LEDE_SIGN_IDENTITY 和 LEDE_NOTARY_PROFILE，后者为 notarytool 保存在钥匙串内的配置名称。仅配置公证时才会将 DMG 提交给 Apple。不要把证书或口令放入源码目录。

Release Desktop 的手动构建默认关闭发布选项。正式发布时，工作流会核对 Windows 两个包及 Mac 两个包的版本并合并 SHA256SUMS.txt，随后发布同一版本并同步官网和腾讯云。默认工作流不使用 Apple 开发者凭据。
