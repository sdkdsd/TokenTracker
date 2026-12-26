# TokenTracker Windows 本地版

从 [sdkdsd/TokenTracker](https://github.com/sdkdsd/TokenTracker) 的 main 提交 `4d1c1b5245ed81f1fcecb718123f66fad0958bc7` 精简。原项目为 [xiufengsun/TokenTracker](https://github.com/xiufengsun/TokenTracker)，保留 [MIT 许可](LICENSE) 与[原第三方声明](THIRD_PARTY_NOTICES.md)。本地分支为 `windows-local`。本次从本地版 `efe9f85` 选择性移植[原作者 1.5.70 的用量、会话和 Windows 更新](https://github.com/xiufengsun/TokenTracker/tree/fa0f2e4d299aee1db173fbfe5e993fb7dac553da)。原版在线服务、账户、自动更新机制和其他平台的发行流程均未引入。

## Windows 本地版 1.5.70 r1

[下载 Windows x64 发行包](https://github.com/sdkdsd/TokenTracker/releases/tag/windows-local-v1.5.70-r1)。选择完整离线安装包 EXE 或便携 ZIP，两者提供相同的程序文件。安装包不覆盖已有目录，不注册自启动或自动更新。

- Antigravity 会话读取原生首个 Token 等待时间和流式响应时长，按模型、日期和会话统计端到端速度。缺少有效计时的请求不会计入速度样本。
- Codex 压缩归档按块读取，支持解压后超过 256 MiB 的文件。单行仍有 256 MiB 内存保护。
- DSH 会话和用量使用相同的自定义主目录设置。

## 在 Windows 运行

1. 关闭旧版开机启动并从托盘退出。先备份数据并核对下载文件的 SHA-256。运行 `TokenTracker-Local-Setup-win-x64.exe` 选择空目录，或解压完整的 `TokenTracker-Local-win-x64.zip`。不要覆盖旧安装目录。
2. Windows 10/11 x64 需有 Microsoft Edge WebView2 Runtime。双击 `TokenTracker.exe`。包内含 Node 和 .NET，未签名。启动后先显示已有账本，后台更新数据。可从托盘手动刷新或退出。默认关闭窗口时收起到托盘。可在设置里改为关闭即退出，也可开启静默启动。
3. 用量页查看日期、热图、趋势、来源、模型、成本、项目、设备和平均生成速度。会话页可检索、筛选、展开子会话、查看详情及复制恢复命令。设置中可切换主题、语言、单位、币种、开机启动，管理额外扫描路径和本地设备快照。详见[操作说明](docs/UI.md)。

[安装、旧钩子迁移、构建步骤和真机检查](docs/WINDOWS.md) · [逐项验收](REQUIREMENTS.md) · [测试记录](docs/VALIDATION.md) · [性能报告](docs/PERFORMANCE.md)

## 两套独立的来源清单

- **用量** 保留原来的 48 个扫描开关，增加 DeepAI Code、FreePi、豆包、Ollama 和 MLX-LM 账本读取，共 53 个开关。用量读取器和本地增量同步在 `src/commands/sync.js`、`src/lib/rollout.js` 及配套模块中。[每款工具对应的解析实测](docs/PROVIDERS.md)。
- **会话** 仅启用 Codex 桌面与 CLI、DeepSeek Harness（DSH）、Antigravity、Claude Code（含桌面编程日志）、ZCode、OpenCode、豆包、WorkBuddy，共八类。后者包含 WorkBuddy AI，两个版本分别统计。共用同一线程的桌面与命令行镜像去重。适配器通过 `src/lib/session-adapters/extensions.js` 注册，新增来源无需改动核心或用量解析器。[格式、示例和测试](docs/SESSIONS.md)。
- **平均生成速度** 按所选日期范围、来源、模型统计。每种计时口径分别累加有效输出 Token 和对应秒数，再相除。内置来源只能在请求边界可确认时给出端到端估算，包括排队和等待。该值不代表纯解码速度。有效样本要求输出至少 200 Token、耗时 1 至 3,600 秒。输入、缓存、整段会话时长均不计入速度。计时不足显示未知。覆盖为有效请求数除以可观测请求数。没有日期的记录不分摊到任意一天。只有汇总的设备快照不能提供请求计时。

## 1.5.70 本地版变化

- 用量页支持按本地时间每半小时选择起止时间。开始时刻计入，结束时刻不计。可按工具或模型分析、排序、显示缓存命中率并导出 CSV。启动时段可配置，带范围的网址优先。趋势图支持年度曲线和会话下钻。
- 本地 PNG 报表保留霓虹、特刊，增加战绩与星际，支持复制配文。设置中可切换七种语言、经典或轻量玻璃控件。用量页会提示部分 Qoder 或 Cursor 数据未能读取。会话页可查看本地来源扫描情况。
- 新增 Codex 后台归档扫描、Claude Code 额外目录分组、Antigravity 原生用量与分叉去重、OpenCode 多目录和 DSH 压缩日志兼容。保留原有元数据索引、分页、按需详情和有效样本速度。刷新时可以先看已有会话，再等后台校验完成。
- WorkBuddy 自动读取本地记录，优先使用逐次用量，缺少时尝试摘要。**豆包需要在设置中打开「豆包会话与用量」**。支持桌面工作任务的本地轨迹和可用的输入计数。没有逐条时间的轨迹用文件修改时间归档，输出为估算，不能推算生成速度。
- Ollama 采集也默认关闭，启用前需把本机 Ollama 移至 `127.0.0.1:11435`。本机代理只在 `127.0.0.1:11434` 监听，不安装系统钩子。MLX-LM 只处理本地已有的 `tracker/mlx-usage.jsonl` 账本。具体路径和停用步骤见 [Windows 说明](docs/WINDOWS.md)。

## 数据与迁移

- 继续使用 `%USERPROFILE%\.tokentracker\tracker` 下的 `queue.jsonl`、`project.queue.jsonl`、游标、`config.json` 和已有快照。不要重复导入同一台电脑的历史，也不用复制整套会话目录。首次启动前如需回退保障，请在停机状态备份这几项以及游标目录。对比时使用相同的时区、日期、设备和来源，检查刷新两次后没有重复计数。
- 本版沿用各工具原日志位置。Codex 额外根目录应包含 `sessions`，Claude Code 应包含 `projects`。在设置中每行填写一个根目录，保存后手动刷新。Windows 上仍可识别兼容的 WSL 安装。只扫描 Windows 原生位置可设置 `TOKENTRACKER_WSL_MODE=native-only`。
- 本地统计修正可能更新派生账本和游标。不会清理工具原始日志、旧上传进度或旧会话索引。新会话索引为 `session.local.jsonl` 及配套元数据，可从原日志重建。旧日志已缺失时，保留下来的汇总用量无法还原逐次会话或耗时。索引包含本机路径、会话标识和统计信息，应按私有文件保管。
- 既有本机 ID 用于避免重复导入，新资料使用随机 ID。快照导出含本机标识、设备名及用量，手动分享前请检查内容。设置页导入先预览，确认后写入独立汇总，不会写回会话日志。
- 旧程序、旧版启动项或自行安装的计划任务独立存在。请按 [Windows 迁移说明](docs/WINDOWS.md) 处理旧通知钩子。本版不安装全局钩子，不拉取上游应用更新。回退旧版时应先彻底退出本版，恢复匹配的备份和启动器，避免两个版本同时写入。
- 删除账号、云同步、付费、排行榜、技能、宠物、桌面组件、服务状态、IP 查询等入口、接口和发行内容。壳只启动本机回环服务。日常统计使用内置和缓存的价格。手工汇率可在设置中维护。仅在主动开启用量相关实验分析时使用对应统计，其中 Git 归因可用 `TOKENTRACKER_DISABLE_GIT_ATTRIBUTION=1` 关闭。

### 可选联网读取

默认关闭。若只需离线历史，保持下列环境变量未设置。更改后完全退出并重启本版。测试仅使用合成响应，没有验证真实账户或服务。

|变量|开启后的行为|
|---|---|
|`TOKENTRACKER_CURSOR_USAGE=1`|使用已存在的受支持 Cursor 登录状态，向 Cursor 请求用量 CSV 及 Grok Bot 用量明细。没有本机登录入口。受保护或已过期的状态可能无法使用。|
|`TOKENTRACKER_TRAE_CN_USAGE=1`|使用已登录的 TRAE Work CN 客户端状态，向该提供商请求用量。与单独的 TRAE 本地数据库读取器相互独立。|
|`TOKENTRACKER_REFRESH_PRICING=1`|允许读取公开 LiteLLM 价格表。本机应用不会因此升级。|

## 从源码运行或构建

需要 Node 24、npm。Windows 打包还需 .NET 8 SDK 和 curl。首次安装和构建会下载依赖。建议使用短目录名。

```powershell
npm ci --ignore-scripts
npm --prefix dashboard ci
npm run dashboard:build
npm test
npm run test:entry
node scripts/test-analysis.cjs
npm run build:windows
```

仅本机开发时可运行 `node bin/tracker.js serve --no-open`，打开输出的回环地址。用 `node bin/tracker.js sync` 完整扫描，`node bin/tracker.js sessions --refresh --format csv --out sessions.csv` 导出会话汇总。以上开发命令会使用当前用户目录。自动化验证使用隔离的合成资料，步骤见[测试记录](docs/VALIDATION.md)。
