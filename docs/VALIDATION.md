# Windows 本地版验证记录

基线为 `4d1c1b5245ed81f1fcecb718123f66fad0958bc7`。本次更新从 `efe9f85` 对照上游 `fa0f2e4`。使用独立的临时目录、合成日志、模拟接口和临时 SQLite 数据库。应用测试未连接个人账户或调用付费模型。源代码提交和远端核对与应用测试分开进行。依赖安装和构建需要下载公开的软件包。以下统计区分云主机可验证的逻辑和需 Windows 桌面环境才能判断的行为。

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
node scripts/test-analysis.cjs
```

解压并核对 Windows 发行包后，可用同一入口脚本检查包内的服务和页面。另行执行 `node scripts/test-entry.cjs dist/check` 和 `node scripts/test-analysis.cjs dist/check`，其中 `dist/check` 是含 `TokenTracker.exe` 的解压目录。在 Windows 上使用包内的 node.exe，其他构建机以当前 Node 运行包内代码。

如有基线的独立源码目录，可执行 `node scripts/verify-providers.cjs suite.tap --baseline ../baseline`。它会比对两版同步命令的来源开关和直接调用解析函数名，并从实际通过且未跳过的测试里逐一查找 52 个用量条目的解析证据。额外传 `--write` 可重建 [PROVIDERS.md](PROVIDERS.md)。只核对函数名无法证明解析结果，因此保留了各提供商合成数据上的数值、去重及格式断言。

[Windows 构建与包测试](WINDOWS.md) · [会话索引和适配器](SESSIONS.md) · [性能测试](PERFORMANCE.md) · [完整矩阵](../REQUIREMENTS.md)

## 已核验的构建与测试

- Node 24.22.3 隔离套件 2,421 项通过，0 失败、0 跳过。用 [来源矩阵](PROVIDERS.md) 从 TAP 验证通过的解析样例。
- 保留上个版本的 48 个来源开关和 45 个解析函数。新增 5 个用量开关，更新后共 53 个开关和 51 个直接调用的解析函数名。对照两个源码基线，后台清单覆盖所有开关。
- 前端 57 个文件、478 项通过，0 跳过。TypeScript、ESLint 及生产构建均通过。
- .NET 逻辑测试 53 项通过，0 失败、0 跳过。包含启动扫描、端口回退、本地服务重启、启动与关闭设置及迁移白名单。
- 性能结果与限制见[会话性能报告](PERFORMANCE.md)。保留每页 50 个根会话与按需详情。

## 重点断言

- 使用 `bin/tracker.js serve --port 0 --no-open --no-sync` 启动服务，以和 Windows 壳相同的方式请求本机授权、手动扫描和后台增量同步。在 `/?app=1` 读入实际打包前端，覆盖日期、来源、模型选择、会话检索、详情、设置路径保存。在合成数据中禁止网页请求外站。
- 入口脚本实测四种图片分享模板均生成有效 PNG（Neon 2160×3730、Broadsheet 2400×3260、Stats 2160×3120、Orbit 2160×2700），离线配文与总量一致，Ctrl+K 命令菜单选中会话页。追加 Antigravity、DSH、ZCode、OpenCode、豆包和 WorkBuddy 后，八类来源同时出现在本机接口、浏览器列表、CLI JSON 和 CSV 中，原日志及 SQLite 文件未改动。端到端估算中 DSH 为 30、ZCode 为 45、OpenCode 为 35 tok/s，Antigravity 未知。
- Claude Code 同一来源与模型的有效样本为 400 Token / 20 秒和 500 Token / 5 秒，短样本 10 Token 只计用量。因此当日得到 (400 + 500) / (20 + 5) = 36 tok/s，覆盖 2/3。前一日为 50 tok/s。Codex 的 400 Token 含 200 个推理 Token，历时 5 秒，结果为 80 tok/s。两者均为端到端估算。缺少开始时间的记录和只有账本汇总的 Prime Agent 均显示未知。后者进入用量统计，未出现在会话列表。
- `scripts/test-analysis.cjs` 在 09:00–09:30 的窗口中核验 1,140 Token，排除 08:30 和 09:30 的记录。刷新后仍保留网址时段，验证 Claude 配置筛选、豆包估算标签、WorkBuddy AI、CSV 预览与下载、年度曲线和 420 像素窗口。该脚本在独立浏览器环境中测试复制功能。
- `test/local-sync-warnings.test.js` 模拟托盘触发的读取失败、锁被占用和恢复。用量页只获得约定的提示代码，不返回路径和错误正文。`safe-browser.test.ts` 验证存储空间不足时只清除可重建的网页缓存。会话页通过折叠明细显示本地扫描和跳过情况。
- `test/adapter-entry.test.js` 将文档中的示例源码和 JSON 写入独立临时目录，通过子进程在初始化注册表前加载该模块。未加载时为 0 个会话，加载和重启各为 1 个，卸载后恢复为 0。样本和用量账本字节不变。另有注册表测试覆盖计时分列、重复、跨日、依赖变化、索引版本、失败恢复及禁止保留正文。
- `test/windows-local-scope.test.js` 针对旧页面、接口和 CLI 执行负向测试，覆盖携带本机授权的请求。旧 API 的 GET/POST 均为 404，跨站请求为 403，未授权写入为 401。扫描生产运行时引用图，检查 CLI 可达文件和运行依赖。最终包另用文件清单、许可、PE 架构和内嵌资源逐文件比对。
- `test/sync-mimo-repair.test.js` 等验证缺失历史、配置和游标损坏、重复同步、已有项目数据及非目标来源的保留。旧的上传队列进度文件不再写入。用基线启动器副本在合成 HOME 中额外运行了旧钩子命令，预览未改动文件，应用后备份与原件完全一致，重复应用无变更，经桥接执行本地同步成功。未知脚本拒绝覆盖。
- Windows 壳逻辑测试使用替身隔离注册表、用户下载目录和 Win32 特有调用。云主机上的 `--bridge` 检查用模拟 WebView2 的 JS 消息完成主题、开机开关、外观切换、原生导出、刷新通知和退出操作。打包检查还会对合成 TRAE 数据库和 Codex 活动及归档日志做首次、增量和手动三轮读取。

## 交付完整性

在最终 Windows ZIP 的解压目录执行 `scripts/test-entry.cjs`，实际包内本地服务和前端再次通过八类会话、四种 PNG 报表、日期及速度筛选、搜索、详情、路径、JSON 和 CSV 测试。没有外站页面请求。

本次未签名的 x64 ZIP 共 102,583,958 字节，包含 418 个文件。解压后重新生成的所有文件哈希与构建时清单一致，152 个打包输入与工作区逐字节一致。ZIP 的 SHA-256 为 `d9f3e8f9ff81d1940b2dd72abb61a80facbadff025308e60fe27635ac32d9cc3`。构建脚本在 dist 下输出 SHA-256 和文件清单，时间戳等构建元数据会影响重新构建的哈希值。

本次仅将源码推送到 `windows-local`。以下命令可从该提交重建源码包及相对前一本地版的补丁。

```powershell
git archive --format=zip -o ../TokenTracker-source.zip HEAD
git diff --binary --full-index --output=../TokenTracker-Windows.patch efe9f85a578ff5b4a678d6737ec6fad1da48d9ae HEAD
git worktree add --detach ../tt-local-verification efe9f85a578ff5b4a678d6737ec6fad1da48d9ae
Set-Location ../tt-local-verification
git apply --check --binary ../TokenTracker-Windows.patch
git apply --binary ../TokenTracker-Windows.patch
```

## 尚需真机核验

本次云端是 Linux x64。交叉构建和文件检查不能验证 Windows 上的系统策略、签名信任、WebView2 首启和渲染、原生托盘与系统主题、登录启动及注册表、下载目录权限、任务对象回收、剪贴板或真实 WSL 实例。没有使用真实用户数据或真实提供商登录状态。实际日志格式、存储权限、提供商线上服务行为和本地磁盘速度仍可能因版本和设备而异。
