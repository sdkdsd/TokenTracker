# 用量兼容性实测

基线 4d1c1b5 的 README 列出 47 款工具。保留原有 48 个来源开关，另增 5 个，共 53 个。MLX-LM 仅读取本地已有账本，不安装 Python 钩子。Kimi 和 Qoder 各有两个开关，Dots 由 pi 解析为 pi-dots。Kiro CLI 归入 Kiro，Copilot 的三条读取路径单独验证。实际队列还允许按供应商细分的 pi-* 和 prime-agent-* 等来源。会话适配器清单独立维护。

以下取自隔离测试中通过且未跳过的用例。每个名称都可以在 test 下定位。Cursor 与 TRAE Work CN 的上网读取使用合成响应，未验证真实登录或线上返回。不同版本的可选格式、路径和组合不等同于逐台 Windows 真机验证。

|工具|用量扫描开关|通过的代表性回归用例|
|---|---|---|
|DeepAI Code|deepai|parseDeepaiCodeIncremental maps pi usage, buckets by half hour, and skips non-usage records|
|FreePi CLI|free-pi|CLI sync resumes shared Pi session after scoped free-pi sync|
|豆包|doubao|parseDoubaoIncremental rebuilds every round trip from the transcript<br>parseDoubaoUsageIncremental bills exact input once per model call|
|Ollama|ollama|Ollama ledger parser buckets usage once and resumes from its offset<br>Ollama proxy relays responses unchanged and ledgers token counts only|
|MLX-LM 本地账本|mlx|MLX ledger sync is idempotent across restart and handles appended records without installing hooks|
|Claude Code|claude|parseClaudeIncremental aggregates usage into half-hour buckets|
|Codex CLI / Desktop|codex|parseRolloutIncremental separates interleaved cumulative usage lineages<br>compressed Codex archives are discovered and counted once (issue \#817)|
|AStudio|acode|parseRolloutIncremental deduplicates Acode live and archived session copies independently|
|Cursor|cursor|parseCursorApiIncremental treats Cursor CSV as authoritative and replaces prior cursor buckets<br>all-local background sync refreshes Cursor while default background stays offline|
|Gemini CLI|gemini|parseGeminiIncremental aggregates gemini tokens and model|
|Antigravity|antigravity|parseAntigravityIncremental bills only newly added context per planner call|
|Kiro / Kiro CLI|kiro|kiro DB→JSONL fallback does not re-read rows the DB path already consumed<br>parseKiroCliIncremental aggregates user_turn_metadatas into half-hour kiro buckets|
|OpenCode|opencode|parseOpencodeIncremental aggregates message tokens and model<br>parseOpencodeDbIncremental buckets opencode2 messages under source=opencode with the nested model id|
|OpenSquilla|opensquilla|OpenSquilla imports finalized model rows, normalizes cache/reasoning, and deduplicates copies|
|OpenClaw|openclaw|parseOpenclawIncremental counts duplicate stable IDs once per scan<br>OpenClaw SQLite imports and auto hooks are idempotent for agent main|
|Every Code|every-code|parseRolloutIncremental handles Every Code token_count envelope|
|Hermes Agent|hermes|parseHermesIncremental processes sessions incrementally|
|GitHub Copilot|copilot|parseCopilotIncremental aggregates chat spans and subtracts cache from input<br>session store adopts existing rows, then emits only new App/CLI requests<br>parseCopilotAppDbIncremental reads sessions table summaries into copilot buckets|
|Kimi Code|kimi kimi-code|parseKimiIncremental reads StatusUpdate events from wire.jsonl<br>parseKimiCodeIncremental reads step.end events with Anthropic-style usage|
|CodeBuddy|codebuddy|parseCodebuddyIncremental subtracts cached_tokens from prompt_tokens (avoid double-count)|
|WorkBuddy|workbuddy|parseWorkbuddyIncremental subtracts BOTH cache reads and writes from prompt_tokens (no ~2x inflation)|
|WorkBuddy AI|workbuddy-ai|WorkBuddy builds count identical response IDs separately and replay neither|
|Grok Build|grok|parseGrokBuildIncremental prefers turn_completed.usage over context-window totalTokens|
|oh-my-pi|omp|parseOmpIncremental parses a single session and queues correct 30-min bucket|
|OmO|omo|parseOmoIncremental reads OmO's `reasoning` field and keeps totalTokens exclusive of it|
|pi|pi|parsePiIncremental splits Anthropic and GitHub Copilot providers into independent sources|
|Dots|pi|parsePiIncremental routes provider 'dots' to the pi-dots source|
|Prime Agent|prime-agent|parsePrimeAgentIncremental reads usage metadata with an independent cursor and ignores attribution bookkeeping<br>all-local background scans include Prime Agent with no duplicate on restart|
|Craft Agents|craft|parseCraftIncremental aggregates growing snapshots into the same bucket without double-counting|
|Reasonix|reasonix|parseReasonixIncremental maps cache and reasoning without double-counting|
|Muse Code|muse|parseMuseIncremental reads appended records once and keeps the model across syncs|
|Kilo CLI|kilo-cli|Kilo CLI: parseOpencodeDbIncremental with cursorKey='kiloCli' isolates messages from OpenCode index|
|Kilo Code|kilocode|Kilo Code: parseKilocodeIncremental aggregates api_req_started + api_req_deleted, skips other says, dedups by (taskUuid, ts)|
|Roo Code|roocode|parseRoocodeIncremental aggregates tokens and dedupes across re-runs|
|Zed Agent|zed|parseZedIncremental: aggregates hosted + BYO providers, deltas across runs|
|Goose|goose|parseGooseIncremental: cumulative-delta across runs (no double-count)|
|Droid|droid|parseDroidIncremental emits a queue row per session with delta tokens|
|Mimo Code|mimo|Mimo: readMimoDbMessages keeps only mimo-native rows, drops mirrored Claude data<br>Mimo: cursor namespace `mimo` is isolated from a pre-seeded opencode index|
|DuMate|dumate|DuMate counts its Qianfan runtime and excludes imported Claude and OpenCode history<br>DuMate SQLite downward and zero corrections remain idempotent in the local queue|
|ZCode|zcode|parseOpencodeDbIncremental aggregates ZCode GLM rows into source=zcode buckets (idempotent)<br>readZcodeDbMessages queries a real native schema and ignores unfinished requests|
|Qoder / Qoder CN|qoder qoder-cn|parseQoderDbIncremental aggregates assistant calls and counts one request once<br>parseQoderNewIncremental tracks new Qoder CN usage with BYOK model ids and streamed duplicates<br>parseQoderDbIncremental with qoder-cn source keeps a separate cursor and bucket namespace|
|AnythingLLM Desktop|anythingllm|AnythingLLM parser reads metrics only, aggregates incrementally, and stays idempotent|
|Claude Science|claude-science|parseClaudeScienceIncremental aggregates frame tokens into half-hour buckets|
|DeepSeek Harness|dsh|parseDshIncremental writes queue rows, dedups on rerun, and adds appended delta<br>parseDshIncremental parses DeepSeek Harness v3 session files end-to-end|
|TRAE Work CN|trae-cn|non-background auto trae-cn sync fetches the exact rolling range and queues the row<br>first insert maps direct and extra_info shapes into canonical buckets|
|LM Studio|lmstudio|LM Studio reads chat and Responses API usage without retaining content|
|Unsloth Studio|unsloth|Unsloth incremental parsing is idempotent and reconciles updated counters|
|Devin CLI|devin|Devin cross-session fork copies share request_id and count once|
|Cline|cline|parseClineIncremental includes teammate transcript usage|
|MiniMax Code|minimax-code|parseMinimaxCodeIncremental maps columns, buckets by half hour, and skips zero-usage rows|
|Command Code|command-code|parseCommandCodeIncremental queues the committed fixture, skips unchanged files, and dedups on rerun|
|TRAE|trae|TRAE parser is idempotent after a persisted cursor reload and unchanged rescan<br>TRAE parser detects usage updates written only to the SQLite WAL|
