# Windows 本地版需求与验收矩阵

源为 sdkdsd/TokenTracker main 4d1c1b5245ed81f1fcecb718123f66fad0958bc7，分支 windows-local。保留原 LICENSE、THIRD_PARTY_NOTICES.md 及上游署名。上游更新对照 `fa0f2e4`，上一版本地版为 `efe9f85`。会话按追加要求从六类扩展至八类，含豆包及 WorkBuddy。自动化测试使用隔离的合成数据，不连接真实账户或调用付费服务。迁移保留原始日志。

|ID|要求和验证方法|状态/证据|
|---|---|---|
|U1|按真实解析器、扫描入口、注册表核对 README 47 工具，逐项合成数据实测，会话限制不影响用量|保留所有旧入口。更新后 53 个开关和 51 个直接调用名，逐项见[合成解析实测](docs/PROVIDERS.md)|
|U2|原用量页面、日历/热图、时间区间、分组、来源、项目、模型、成本、单位和原有本地交互逐项对照|实际入口已通过日期、来源、模型、PNG 四种样式下载、本地导航。清单见 [UI](docs/UI.md)|
|U3|本地解析、自动/手动增量同步、重启、重放、去重及离线定价，运行 CLI 与本地 API|已通过。脚本 test-entry.cjs 真实本机服务首次与增量扫描一致。可选联网来源使用模拟响应|
|U4|本地路径/多安装、导入导出、原队列和游标无损迁移，旧设置和日志不清理|已通过合成迁移、启动器备份、旧配置保留、游标异常和快照测试。见 [VALIDATION](docs/VALIDATION.md)|
|V1|有效样本输出总数除以生成总秒数，端到端估算单列，未知与样本覆盖。排除缓存输入、长空闲和无效样本|已通过 session-speed、session-performance、session-registry 和第九种适配器混合计时测试|
|V2|用量 UI 按来源、模型、所选时间筛选速度并从真实本地入口核验|已通过实际 /?app=1。36 与 80 tok/s 为端到端估算，覆盖 2/3 和 1/1，前一天 50 tok/s，缺起点未知|
|S1|Codex 桌面和 CLI 识别、跨路径与重复日志去重、子会话|已通过桌面和 CLI 共用线程、活动归档镜像、压缩副本、父子线程及分叉尾部测试|
|S2|DSH / DeepSeek Harness|已通过 v4、版本回退、压缩、分支、步骤重试和同场入口 30 tok/s 估算|
|S3|Antigravity|已通过内联、摘要、T3 发现、原生逐请求计时、日期筛选与缓存复读测试，缺可靠请求秒数显示未知|
|S4|Claude Code 含桌面编程会话|已通过桌面编程日志、多根去重、镜像消失、故障恢复及同场入口|
|S5|ZCode|已通过原生和旧账本、跨安装去重、多次请求及同场入口 45 tok/s 估算|
|S6|OpenCode|已通过两代 SQLite 消息表、并存和同场入口 35 tok/s 估算|
|S7|会话仅八类，保留原有本地浏览、搜索、筛选、详情、分析功能|已通过八类同场界面、HTTP、JSON、CSV 核对，额外 Prime Agent 只归用量。详见 [UI](docs/UI.md)|
|S8|会话适配器与用量 provider 分离，时间戳、用量、性能、fixture、索引、注册接口有文档，实测新增第九种不改核心|已通过。直接运行 [文档](docs/SESSIONS.md) 中第九种适配器和样本，注册、重启与卸载均不改核心或账本|
|P1|优化前先建立基线，合成大量日志，冷启动、热启动、增量、筛选、滚动和内存对照|已完成初始基线、三轮交错及 1,200 条界面实测。本次对照上一本地版，冷构建 -21.2%，重启 -31.2%，跨日筛选 +10.4%。见 [PERFORMANCE](docs/PERFORMANCE.md)|
|P2|按需详情、分页或虚拟化、并发与缓存，索引重启、损坏、版本失效可恢复|已通过持久化索引、恢复、受限并发、50 根会话分页、按哈希请求详情、响应缓存测试|
|P3|新增、修改、删除、跨日、读失败、重复会话、不丢数据|已通过 session-registry、session-cross-day-usage 和各来源专测，镜像修正后完整回归通过，无跳过|
|R1|去除账号、云、付费、排行榜、技能、宠物、组件、服务状态、IP 等其它路由、API、代码及资源，验证旧路径不可用|已通过 windows-local-scope.test.js 旧路由、专用接口、命令和运行时依赖闭包检查|
|R2|去除专用依赖、旧发布/更新、Mac/Linux 发行入口和产物，检查实际包|已通过。按最终包清单逐字比对内嵌文件，无旧更新器或专用发行资源|
|W1|保留 Windows 本地服务、托盘、启动退出、主题、路径与设置，禁用原版自动更新|53 项 .NET 逻辑测试和另行模拟的原生桥已通过。托盘、WebView2、启动项仍须 Windows 真机验证|
|W2|Windows 构建与产物，实际能运行的测试和仅真机可测项分列|已交叉构建 x64 包、解压复验服务及 Chromium 模拟，未签名。真机步骤见 [WINDOWS](docs/WINDOWS.md)|
|D1|可重现源码、补丁、安装/运行/迁移、性能和验证报告，保留许可和署名，核对文件完整性|MIT 和上游署名文件逐字一致。可从分支生成归档与增量补丁，步骤见 [VALIDATION](docs/VALIDATION.md)|

## 1.5.70 增量验收

|ID|新增范围|可复现验证|
|---|---|---|
|U5|新增 DeepAI、FreePi、豆包，Ollama 回环代理及已有 MLX 账本。来源与会话注册分离|用量矩阵、local-provider-updates、ollama-proxy、doubao-parser、sync-free-pi|
|U6|新模型与别名、实测金额和部分费用、半小时时间窗、跨时区及夏令时、来源和模型分析、CSV|pricing、cursor-grok-reported-cost、local-time-window、local-api-profile-filter、UsageAnalysisTable、test-analysis.cjs|
|U7|后台归档清单、Claude 多配置和 SDK、OpenCode 多根、Gemini JSONL、Qoder 不可读文件、其他解析修正|sync-background、scan-roots-split、claude-cli-sdk-cli-dedup、opencode-multiroot、gemini-jsonl-parser、qoder-unreadable-r5、rollout-parser|
|S9|豆包本地工作任务，默认关闭，实际输入和估算输出不重复，缺计时显示未知|doubao-parser、local-provider-updates、test-entry.cjs|
|S10|WorkBuddy 两个版本分别去重，同一会话优先 JSONL，补读 trace 和显式数据库用量|local-provider-updates、sync-workbuddy、test-entry.cjs|
|P4|缓存优先、后台复核、索引失效、元数据变化、手动强制刷新|session-swr-and-incremental、session-antigravity-native、session-registry|
|W3|启动范围、网址保留时段、窄窗、关闭行为和静默启动、本地开关|test-analysis.cjs、test-windows-package.cjs --bridge、WindowBehaviorTests|
|U8|四种本地 PNG 报表、离线配文、读取不完整提示和网页存储满时保留偏好|test-entry.cjs、local-sync-warnings、use-usage-data.device、safe-browser|
|S11|会话页本地扫描明细，只显示来源、状态、数量及时间|session-registry、session-swr-and-incremental、SessionsPage|
|W4|法语网页与托盘、跟随系统显示语言、经典与轻量玻璃外观偏好及回退|locale、SettingsPage、WindowBehaviorTests、test-windows-package.cjs --bridge|

验收方法与环境限制见 [测试报告](docs/VALIDATION.md)。
