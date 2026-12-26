# Windows 本地版验证记录

基线为 `4d1c1b5245ed81f1fcecb718123f66fad0958bc7`。使用独立的临时目录、合成日志、模拟接口和临时 SQLite 数据库。所有针对应用的验证均未连接个人账户、调用付费模型、推送或发布。依赖安装和构建需要下载公开的软件包。以下统计区分云主机可验证的逻辑和需 Windows 桌面环境才能判断的行为。

## 复现

Node 24 与 npm。在源码根目录运行下列 PowerShell 命令。TAP 由 Node 直接写出，避免 PowerShell 重定向改写编码。界面集成在 Windows 使用已安装的 Edge，在本次构建机使用无头 Chromium。

```powershell
npm ci --ignore-scripts
npm --prefix dashboard ci
npm --prefix dashboard run typecheck
npm --prefix dashboard run lint
npm --prefix dashboard test -- --silent
npm run dashboard:build
node scripts/test-local.cjs --test-reporter=tap --test-reporter-destination=suite.tap "test/*.test.js"
node scripts/verify-providers.cjs suite.tap
npm run test:entry
```

解压并核对 Windows 发行包后，可用同一入口脚本检查包内的服务和页面。将最后一条命令替换成 `node scripts/test-entry.cjs dist/check`，其中 `dist/check` 是含 `TokenTracker.exe` 的解压目录。在 Windows 上使用包内的 node.exe，其他构建机以当前 Node 运行包内代码。

如有基线的独立源码目录，可执行 `node scripts/verify-providers.cjs suite.tap --baseline ../baseline`。它会比对两版同步命令的来源开关和直接调用解析函数名，并从实际通过且未跳过的测试里逐一查找 47 款工具的解析证据。额外传 `--write` 可重建 [PROVIDERS.md](PROVIDERS.md)。只核对函数名无法证明解析结果，因此保留了各提供商合成数据上的数值、去重及格式断言。

[Windows 构建与包测试](WINDOWS.md) · [会话索引和适配器](SESSIONS.md) · [性能测试](PERFORMANCE.md) · [完整矩阵](../REQUIREMENTS.md)

## 已核验的构建与测试

- 从干净 Git 归档离线安装根依赖后，以 Node 24.22.3 跑完 2,028 项测试，2,028 项通过，0 失败、0 跳过、0 取消。代表性的 64 个用量测试逐一匹配 [47 款工具](PROVIDERS.md)，不重复加到总数。
- 版本基线的 48 个用量扫描开关和 45 个直接调用的解析函数名全部保留。后台扫描清单覆盖这 48 个开关。
- 前端 50 个测试文件共 380 项通过，无失败或跳过。TypeScript、ESLint 及生产构建通过。Vite 报告用量页脚本为 501.52 kB，gzip 149.30 kB，略超默认分块提醒线。
- .NET 逻辑测试 43 项通过，无失败或跳过。包含启动扫描、端口被占用后的回退、服务意外退出后重启、手工停止、不回用旧运行时和设置白名单。
- 性能报告提供三轮交错测试中位数。保留每页 50 个根会话。相比每页 100 个根会话，合成浏览和筛选用时较低，窗口节点和堆占用较小。代价是浏览 500 条的点击次数增加至 9 次。真实速度受机器和数据分布影响。
- 独立旧日志缺失测试和 Codex 修正回归共 42 项通过，包含有新日志但缺少旧游标时不抹掉早期小时桶的情况。该专项结果不重复计入完整后端数量。

## 重点断言

- 使用 `bin/tracker.js serve --port 0 --no-open --no-sync` 启动服务，以和 Windows 壳相同的方式请求本机授权、手动扫描和后台增量同步。在 `/?app=1` 读入实际打包前端，覆盖日期、来源、模型选择、会话检索、详情、设置路径保存。在合成数据中禁止网页请求外站。
- 入口脚本实测两种图片分享模板均生成有效 PNG，Ctrl+K 命令菜单选中会话页。追加 Antigravity、DSH、ZCode、OpenCode 后，六类来源同时出现在本机接口、浏览器列表、CLI JSON 和 CSV 中，原日志及 SQLite 文件未改动。端到端估算中 DSH 为 30、ZCode 为 45、OpenCode 为 35 tok/s，Antigravity 未知。
- Claude Code 同一来源与模型的有效样本为 400 Token / 20 秒和 500 Token / 5 秒，短样本 10 Token 只计用量。因此当日得到 (400 + 500) / (20 + 5) = 36 tok/s，覆盖 2/3。前一日为 50 tok/s。Codex 的 400 Token 含 200 个推理 Token，历时 5 秒，结果为 80 tok/s。两者均为端到端估算。缺少开始时间的记录和只有账本汇总的 Prime Agent 均显示未知。后者进入用量统计，未出现在会话列表。
- `test/adapter-entry.test.js` 将文档中的示例源码和 JSON 写入独立临时目录，通过子进程在初始化注册表前加载该模块。未加载时为 0 个会话，加载和重启各为 1 个，卸载后恢复为 0。样本和用量账本字节不变。另有注册表测试覆盖计时分列、重复、跨日、依赖变化、索引版本、失败恢复及禁止保留正文。
- `test/windows-local-scope.test.js` 针对旧页面、接口和 CLI 执行负向测试，覆盖携带本机授权的请求。旧 API 的 GET/POST 均为 404，跨站请求为 403，未授权写入为 401。扫描生产运行时引用图，检查 CLI 可达文件和运行依赖。最终包另用文件清单、许可、PE 架构和内嵌资源逐文件比对。
- `test/sync-mimo-repair.test.js` 等验证缺失历史、配置和游标损坏、重复同步、已有项目数据及非目标来源的保留。旧的上传队列进度文件不再写入。用基线启动器副本在合成 HOME 中额外运行了旧钩子命令，预览未改动文件，应用后备份与原件完全一致，重复应用无变更，经桥接执行本地同步成功。未知脚本拒绝覆盖。
- Windows 壳逻辑测试使用替身隔离注册表、用户下载目录和 Win32 特有调用。云主机上的 `--bridge` 检查用模拟 WebView2 的 JS 消息完成主题、开机开关、原生导出、刷新通知和退出操作。打包检查还会对合成 TRAE 数据库和 Codex 活动及归档日志做首次、增量和手动三轮读取。

## 交付完整性

在最终 Windows ZIP 的解压目录执行 `scripts/test-entry.cjs`，实际包内本地服务和前端再次通过六类会话、两种 PNG 报表、日期及速度筛选、搜索、详情、路径、JSON 和 CSV 测试。没有外站页面请求。

Windows x64 便携 ZIP 为 102,404,881 字节，SHA-256 为 `62a781d9e36d325764c970c1e55c77c1f2b609575feb1f0238846613ece6771e`。解压后 404 个文件的长度和 SHA-256 与构建清单一致，138 个嵌入输入与源码或当次前端输出逐字节相符。应用运行用 Node 依赖仅保留 wa-sqlite 的必要文件，开发工具和 npm 锁文件只在源码包中。包内提供 .NET 8 x64 自包含运行库、Node 24.22.3 和许可证。

源码包是本地 Git 提交的完整归档，包含所有构建文件、测试和文档。补丁用 `git diff --binary --full-index` 生成。保留原 `LICENSE` 和 `THIRD_PARTY_NOTICES.md`。验证时在未修改的基线副本先执行 `git apply --check --binary`，再在该副本上应用补丁，将整个文件树与解压的源码归档逐字节比较。补丁与 ZIP 提供同一份源代码，任选一种即可。

已有相应 Git 仓库时，可在独立工作树复核补丁。以下命令假定补丁位于仓库的上一级，目标工作树尚不存在。

```powershell
git worktree add --detach ../tt-local-verification 4d1c1b5245ed81f1fcecb718123f66fad0958bc7
Set-Location ../tt-local-verification
git apply --check --binary ../TokenTracker-Windows.patch
git apply --binary ../TokenTracker-Windows.patch
```

## 尚需真机核验

本次云端是 Linux x64。交叉构建和文件检查不能验证 Windows 上的系统策略、签名信任、WebView2 首启和渲染、原生托盘与系统主题、登录启动及注册表、下载目录权限、任务对象回收、剪贴板或真实 WSL 实例。没有使用真实用户数据或真实提供商登录状态。实际日志格式、存储权限、提供商线上服务行为和本地磁盘速度仍可能因版本和设备而异。
