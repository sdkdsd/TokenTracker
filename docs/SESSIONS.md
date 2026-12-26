# 本地会话与扩展

会话和用量独立。会话只显示注册表中的八类来源。用量继续使用原有的扫描器和半小时队列。删除或注册一个会话适配器不会增删用量来源，也不会将会话中的计数写回用量队列。

## 内置来源

|来源 ID|Windows 上的输入和身份|可用的速度依据|
|---|---|---|
|codex|默认 `%USERPROFILE%\.codex\sessions`、`archived_sessions` 和同级 `session_index.jsonl`。CLI、Desktop 共用 rollout 格式，支持 `.jsonl`、`.jsonl.zst`、`.jsonl.zstd`。按文件名中的线程 UUID 归组。重命名通过标题索引更新，归档副本暂时不可读时会重试并尽量保留上次完整结果。对于已改名且缺 UUID 后缀的文件，额外从普通或压缩流开头最多 16 KiB 尝试读取首条 `session_meta` 的线程 ID。同一线程的镜像按事件合并，子线程按谱系单独计数。|`turn_context`、请求输入或工具结果到有对应输出的用量事件。可匹配时使用响应记录时间，工具执行结束后才刷新的计数取最后输出边界。|
|dsh|DeepSeek Harness 的 `.dsh\sessions`，识别版本化和压缩文件。跨文件按消息身份认领，分支里的历史消息不重复计入。|成功的模型步骤起止，跳过重试、中断和失败。流首块单列首响应时间。|
|antigravity|用户资料中的 `.gemini\antigravity*`、CLI、T3 Code 和 Orca 的独立资料。按会话标识去重，结合本机摘要数据库的原生计数和转录数据，排除分支继承历史及旁支提问。展示重命名后的标题、子代理、编辑和重试。仅 CLI 变体支持复制 `agy --conversation` 命令。|基于原生请求元数据的首个 Token 等待时间与流式响应时长之和，统计有效请求的可见输出与推理 Token。等待时间可单独展示，仅有会话活跃时长时不推算速度。|
|claude|Claude Code 本机和桌面编程产生的 `.claude\projects\**\*.jsonl`，不读取普通聊天账号。优先采用 `custom-title`，按消息身份和跨根镜像去重。不同配置目录可分开计算 `claude`、`claude@work` 等用量来源的速度，会话页统一归为 Claude Code。|有效父用户事件或工具结果到最后完成的助手内容块，多块共用一次用量。|
|zcode|默认 `.zcode\cli\db\db.sqlite` 或原安装解析器选择的路径。使用原 ledger 读取器，去除重复的安装副本、外部子代理和分支重放。|成功请求的 `duration_ms`，日期按原始请求的 `started_at` 归属。|
|opencode|默认 `.local\share\opencode\opencode.db`，支持旧、新消息表及过渡期共存，自动发现 Orca 安装。使用 `TOKENTRACKER_OPENCODE_HOMES` 追加多个目录，Windows 中用分号隔开。按消息身份和可确认的分支来源去重。|成功助手事件同时给出 `time.created` 和 `time.completed` 时才取差值。数据库更新时间不参与。|
|doubao|豆包桌面版的本地智能体记录。须启用本地设置中的豆包开关或 `TOKENTRACKER_DOUBAO_ESTIMATE=1`。默认读取 `%LOCALAPPDATA%\Doubao\User Data\Default\.doubao\agent_mode\workspace\.sessions\*\agents\*\system\trajectory.jsonl`。用 `TOKENTRACKER_DOUBAO_HOME` 覆盖工作区根目录。|转录没有请求时间，批量估算按文件修改时间归桶。用量来自本机上报、估算，或两者混合。均无可靠请求时长，速度未知。|
|workbuddy|WorkBuddy 和 WorkBuddy AI 共用会话筛选项，安装及事件身份各自独立。默认目录为 `%USERPROFILE%\.workbuddy`、`%USERPROFILE%\.workbuddy-ai`。支持 `WORKBUDDY_HOME`、`WORKBUDDY_AI_HOME`。优先读取 JSONL，用 trace 和 `workbuddy.db` 中显式的用量计数依次补缺。用量来源仍分为 `workbuddy` 和 `workbuddy-ai`。|汇总计数没有可靠的逐请求时长，速度未知。|

豆包开关开启后，默认同时读取本机 IndexedDB 已上报的输入计数。若一次请求已有上报输入，则转录只补估算输出，避免双计。设置 `TOKENTRACKER_DOUBAO_EXACT=0` 仅使用转录估算。估算默认包含目录中可注入的工具说明开销，可用 `TOKENTRACKER_DOUBAO_SKILL_CATALOG=0` 禁用该项。关闭本地开关并取消环境变量后，下一次完整刷新移除豆包会话索引项，保留原始文件与用量历史。

特殊路径沿用用量侧规则，包括 `CODEX_HOME`、`CLAUDE_CONFIG_DIR`、本地配置 `scanRoots.codex` 和 `scanRoots.claude`、`DSH_HOME` 或 `TOKENTRACKER_DSH_HOME`、`ZCODE_HOME`、`OPENCODE_HOME` 或 `XDG_DATA_HOME`。桌面客户端若使用非默认的编程日志根，可在本地路径设置添加包含 `sessions` 或 `projects` 的根目录。支持 Windows 上的 WSL 安装发现。运行测试时只用临时资料和模拟安装，不读取机器上的用户日志。

## 计时和接口

`GET /functions/tokentracker-generation-speed` 接受 `from`、`to`（含首尾，YYYY-MM-DD）、`tz` 或 `tz_offset_minutes`、`source`、`model` 以及用量的来源和设备范围。可选 `time_window=2026-09-14T08:00/2026-09-14T11:30` 按本地半小时边界进一步筛选，含开始、不含结束。按来源、模型和计时类型分组。按用量事件所在分钟归属日期，同一会话不同时段的请求可分开筛选。

* `kind=decode` 仅接受适配器显式报告的可靠解码计时。现有八类没有可证实的纯解码秒数。若一个组同时有解码和墙钟观测，分两行显示，各自以组内总请求数为覆盖率分母。单个请求同时记录两种时长时，只进入解码行。
* `kind=end_to_end` 表示端到端估算。请求时长可能包含首响应等待、排队、网络等开销。内置估算器沿用保守门槛，每个有效请求输出至少 200 token、时长 1 至 3,600 秒，排除失败、缺失边界和过短观测。未过门槛的请求仍计入用量。首响应时间不作为生成时长，也不从墙钟时长中相减。
* `tokens_per_second = output_tokens × 1000 / duration_ms`。分子、分母只累加同一组的同一批有效请求，不平均各请求的速度值。分子只取生成的 token。Codex 输出已含推理，Claude、DSH 和 OpenCode 的分离推理列合并一次，ZCode 使用提供者返回的原始输出计数。输入、缓存读写、会话总时长和活动时长都不参与。
* `sample_count` 是采用的有效请求数，`total_requests` 是所选范围内可观察的带用量请求数。两者比值为 `coverage`。聚合队列没有可确认的请求分母时，覆盖率返回 null。没有合格计时时 `kind=unknown`，速度为 null。无日期的请求计入 `undated_requests`，不会归入任意一天。导入的设备快照不会提供新的计时样本。
* `GET /functions/tokentracker-sessions` 可传 `include_buckets=0&include_model_detail=0` 获取精简列表。传 `session_hash` 仅取该会话。可传 `limit` 和零基 `offset` 分页。先按范围聚合、解析父子关系，再切页。`facets.sources` 由注册表自动生成。会话 ID、生成的标题和工作目录只用于本机浏览与复制命令。CSV 和效率统计不含这些字段。

会话页接受用量趋势跳转，例如 `/sessions?from=2026-09-14&to=2026-09-15&sort=tokens&model=A`。模型匹配忽略大小写。会话可横跨多天、多个模型，跳转后保留匹配会话自身的完整用量。会话活跃时间会剔除超过 30 分钟的空闲间隔，不能当作请求计时。

## 添加第九种会话

1. 在 `src/lib/session-adapters/` 新建审查过的 CommonJS 模块。只读取该代理本地的必要元数据。不要发网络请求、读账号配置、读凭据、复制文件或写源日志。输入来自显式传入的 `home`，测试时必须允许注入临时根。
2. 在同目录 `extensions.js` 的数组中加一项 `require("./example")`。运行时不扫描插件目录，也不执行来自日志或配置的代码。无需修改会话核心、HTTP、前端、用量注册或发布脚本。
3. 模块导出 `source`（小写 ID，字母开头，允许数字、下划线和短横线）、正整数 `version`、`discover` 和 `scan`。更改解析、去重或计时口径时递增版本。可选 `resume` 是不含参数值的固定命令前缀。只有安全的会话 ID 会被附加，应用不会执行它。
4. `discover({ home, env, deps, scanRoots, incomplete })` 返回文件路径数组。一个逻辑输入若有多个镜像，可将对应的路径数组作为一个元素。声明 `batch: true` 则所有路径一起调用一次扫描，适合跨文件认领事件。缺失的目录可返回空数组，不可读的目录应抛错或报告到 `incomplete`。可选同步函数 `dependencies(paths)` 返回影响结果的附加路径，例如数据库的 WAL。顺序必须稳定。
5. `scan(paths, options)` 返回会话对象数组。错误、锁或只读到部分批次时抛错，避免完整索引被清空。每条记录提供稳定字符串 `id`、`events`，可选 `parentId`、`project`、工具自己生成的单行 `title`、`turns`、`edit_turns`、`retry_turns`、`subagent_calls`、`model_calls`、`tool_calls`、`tool_failures` 和 `error_count`。同一逻辑会话分布于多文件时由适配器先合并身份和不同末尾。
6. 每个事件提供稳定字符串 `id`、`model`、带时区的 ISO 8601 `timestamp` 或 null。事件是单次非累计增量，计数为互斥、非负安全整数。字段有 `input_tokens`、`cached_input_tokens`、`cache_creation_input_tokens`、`output_tokens`、`reasoning_output_tokens`，未提供的列按零处理。上游若已把推理并入输出，应先拆分或将推理列留零。转换器按事件 ID 去重、生成 UTC 分钟桶并计算总计。只有成功完成且能可靠计时的请求才填写 `completed: true` 和正数毫秒 `decode_duration_ms` 或 `request_duration_ms`。扩展模块负责检查工具执行、空闲和重试边界，核心拒绝非正数、非有限值及超过一小时的样本。
7. 要标示估算或缺失的计数，可填写记录级 `usage_precision` 为 `reported`、`estimated`、`mixed`、`unavailable`。事件默认 `usage_events=1`。若一批只给汇总计数，可以显式传入请求数，已合并到另一事件的请求或未知次数的汇总传 0。只有请求数为 1 的事件能提供计时样本。
8. 一个适配器可在模块的 `usageSources` 数组中声明其他用量来源 ID，在记录或事件上用 `profile_source` 指定归属。必须先声明再使用。它只影响用量归属，不增加会话筛选项。
9. 共享元数据或多安装需要单独失效时，可选 `plan(inputs, previousState, discovered, dependencyStat, previousRows)`。返回的 `groups` 指定扫描分组，`options(paths)` 的结果传入 `scan` 第二参数。通过 `signature` 标识全局版本，再用 `key(paths, stat)` 标识需重新解析的分组。可选 `state` 保存在本地元数据中。只写必要的非敏感标志或摘要，切勿写入环境变量、消息或认证信息。可参考 WorkBuddy 的按安装分组和 Antigravity 的共享元数据更新。

下面的 JSON 模块仅适用于自行生成的测试文件。实际示例及重复、失败、跨日、无日期、两类计时、依赖更新与卸载的断言在 `test/session-registry.test.js`。默认构建不启用该来源。

```js
const fs = require("node:fs");
const path = require("node:path");
module.exports = {
  source: "example", version: 1, resume: "example resume",
  discover({ home }) {
    const file = path.join(home, "sample.example");
    return fs.existsSync(file) ? [file] : [];
  },
  scan([file]) {
    const { id, events } = JSON.parse(fs.readFileSync(file, "utf8"));
    return [{ id, events }];
  },
};
```

```json
{"id":"fixture-1","events":[{"id":"event-1","timestamp":"2026-09-14T16:01:02Z","model":"A","output_tokens":300,"completed":true,"decode_duration_ms":4000}]}
```

## 本地索引和恢复

数据位于 `%USERPROFILE%\.tokentracker\tracker\session.local.jsonl` 及同名 `.meta.json`。原 `session.queue.jsonl` 不会被替换。首次升级只为旧 Claude 计费归属读取历史偏移，不复用旧的会话结果。索引包含会话标识、工作路径、代理标题、计数和时间元数据，请按本机私有文件保管。索引不存消息正文、工具参数或输出。源路径采用摘要作为索引键，工作目录用于展示和复制，仍会保存在本机。

手动刷新会重查目录并仅解析变化的逻辑输入。Codex 和 Claude 文件仅属性变化时核对内容摘要，避免无谓重解析。标题或 Antigravity 原生统计单独变化时可复用转录结果。列表查询命中过期但完整的兼容索引时，会先返回旧行及 `stale=true`、`refreshing=true`，页面随后用 `await_inflight=1` 等待同一次后台刷新。显式 `refresh=1`、CSV、单条详情与速度查询均不走过期数据优先路径。

进程内默认五分钟后重查，重启后即使在五分钟内也会重查。每次最多四个并发扫描任务，共享同一主页的在途请求。支持版本或注册变化、残缺 JSON、行数不符、元数据丢失和未完成的原子替换恢复。遇到临时数据库锁、读失败或部分遍历时保留完整索引，后续重试。批次适配器失败时保留整批旧行，防止同一分支被错误重新归属。删除日志后下次完整重查移除其索引行，已有用量账本不受影响。

运行 Node 24 的 `npm test -- "test/session*.test.js" test/antigravity-discovery.test.js test/adapter-entry.test.js test/codex-session-ledger-parity.test.js test/claude-backend.test.js`，用 `npm --prefix dashboard test -- src/pages/SessionsPage.test.jsx` 检查列表、详情和过滤。真实性能测量和限制见 [PERFORMANCE.md](PERFORMANCE.md)。
