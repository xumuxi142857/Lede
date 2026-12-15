# 发布 Windows 和 macOS 更新

## 首次授权

1. 在[腾讯云访问管理](https://console.cloud.tencent.com/cam/policy)选择「新建自定义策略 → 按策略语法创建 → 空白模板」，粘贴 [lede-cos-policy.json](lede-cos-policy.json)，保存为 `LedeReleaseUpload`。这份策略只允许向上海下载桶写入安装包、便携包、校验文件和更新清单。
2. 在[用户列表](https://console.cloud.tencent.com/cam)自定义创建专用子用户 `lede-release`，仅开启编程访问，只关联上述策略。在这个子用户的「API 密钥」中生成密钥并妥善保存。
3. 在仓库的 [Actions Secrets](https://github.com/xumuxi142857/Lede/settings/secrets/actions) 分别创建 `TENCENT_SECRET_ID` 和 `TENCENT_SECRET_KEY`，填入子用户的 SecretId 和 SecretKey。不要把这两个值写入仓库、客户端或聊天记录。
4. 进入 [Deploy Docs Site](https://github.com/xumuxi142857/Lede/actions/workflows/pages.yml) 选择「Run workflow」和 `main`。检查最后一行同步日志是否为 `domestic update manifest verified`，并确认[国内更新清单](https://lede-download-1308654574.cos.ap-shanghai.myqcloud.com/latest.json)的版本与 GitHub 最新正式版一致。

## 日常发布

1. 更新客户端版本号和 `CHANGELOG.md`，将改动推到 `main`，再推送对应的 `vX.Y.Z` 标签。
2. [Release Desktop](https://github.com/xumuxi142857/Lede/actions/workflows/release.yml) 构建、测试并发布 GitHub Release。发布工作流成功后，GitHub 通过 workflow_run 从默认分支启动 [Deploy Docs Site](https://github.com/xumuxi142857/Lede/actions/workflows/pages.yml)，读取最新正式版，自动补齐 COS 文件，并更新官网。Pages 环境继续限制为从 main 部署。仅构建、不发布的手动运行也只会核对当前公开的正式版。
3. 检查各平台构建、发布和官网同步都成功。发布后可以打开[官网](https://xumuxi142857.github.io/Lede/#download)，或在旧客户端「设置 → 检查更新」核对版本和下载地址。0.6.0 及更早的客户端升级到 0.6.1 后才支持国内检查。

0.7.0 起，同步需要两个 Windows 包、Apple 芯片和 Intel 两个 DMG 以及 SHA256SUMS.txt。旧版仍可只同步 Windows 包。Mac 文件名复用 Lede-Setup-* 的授权范围。发布程序先核对 GitHub 的 SHA-256，再上传文件并从外网匿名检验。确认本次版本仍是最新正式版后，最后写入 `latest.json`。存储桶可保持私有，程序只给这些发布文件设置公有读私有写。同步不会删除旧安装包。

大文件按 1 MiB 分块并行上传，单个文件最多同时传 4 块。网络超时时会重试单个分块。如果原策略只允许 `PutObject`，初始化分块返回 403 时会退回整包上传。更新同一个 CAM 策略即可启用分块传输，无需更换密钥。

## 重试

遇到密钥缺失、权限错误、文件不完整或校验失败，官网只展示可验证的下载线路。修复问题后，单独重跑 **Deploy Docs Site** 即可，无需重建安装包或重新打标签。重新运行时会检查公开访问状态，已验证且未变化的对象可复用上次校验结果，减少下行流量。

本地测试在仓库根目录运行 `npm ci --prefix packaging/site --ignore-scripts` 和 `npm test --prefix packaging/site`，不需要腾讯云账号。
