"use strict";

// Check successful, non-skipped, executable parser cases in the TAP produced by
// the isolated suite. A provider icon, a resolver alone or a filename is never
// considered evidence that a provider can parse a recording.
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const root = path.resolve(__dirname, "..");
const matrix = [
  ["DeepAI Code", "deepai", "parseDeepaiCodeIncremental maps pi usage"],
  ["FreePi CLI", "free-pi", "CLI sync resumes shared Pi session after scoped free-pi sync"],
  ["豆包", "doubao", "parseDoubaoIncremental rebuilds every round trip", "parseDoubaoUsageIncremental bills exact input once"],
  ["Ollama", "ollama", "Ollama ledger parser buckets usage once", "Ollama proxy relays responses unchanged"],
  ["MLX-LM 本地账本", "mlx", "MLX ledger sync is idempotent"],
  ["Claude Code", "claude", "parseClaudeIncremental aggregates usage into half-hour buckets"],
  ["Codex CLI / Desktop", "codex", "parseRolloutIncremental separates interleaved cumulative usage lineages", "compressed Codex archives are discovered and counted once"],
  ["AStudio", "acode", "parseRolloutIncremental deduplicates Acode live and archived session copies"],
  ["Cursor", "cursor", "parseCursorApiIncremental treats Cursor CSV as authoritative", "all-local background sync refreshes Cursor"],
  ["Gemini CLI", "gemini", "parseGeminiIncremental aggregates gemini tokens and model"],
  ["Antigravity", "antigravity", "parseAntigravityIncremental bills only newly added context"],
  ["Kiro / Kiro CLI", "kiro", "kiro DB→JSONL fallback", "parseKiroCliIncremental aggregates user_turn_metadatas"],
  ["OpenCode", "opencode", "parseOpencodeIncremental aggregates message tokens and model", "parseOpencodeDbIncremental buckets opencode2 messages"],
  ["OpenSquilla", "opensquilla", "OpenSquilla imports finalized model rows"],
  ["OpenClaw", "openclaw", "parseOpenclawIncremental counts duplicate stable IDs once", "OpenClaw SQLite imports and auto hooks are idempotent"],
  ["Every Code", "every-code", "parseRolloutIncremental handles Every Code token_count envelope"],
  ["Hermes Agent", "hermes", "parseHermesIncremental processes sessions incrementally"],
  ["GitHub Copilot", "copilot", "parseCopilotIncremental aggregates chat spans", "session store adopts existing rows", "parseCopilotAppDbIncremental reads sessions table summaries"],
  ["Kimi Code", "kimi kimi-code", "parseKimiIncremental reads StatusUpdate events", "parseKimiCodeIncremental reads step.end events"],
  ["CodeBuddy", "codebuddy", "parseCodebuddyIncremental subtracts cached_tokens"],
  ["WorkBuddy", "workbuddy", "parseWorkbuddyIncremental subtracts BOTH cache reads"],
  ["WorkBuddy AI", "workbuddy-ai", "WorkBuddy builds count identical response IDs separately"],
  ["Grok Build", "grok", "parseGrokBuildIncremental prefers turn_completed.usage"],
  ["oh-my-pi", "omp", "parseOmpIncremental parses a single session and queues correct"],
  ["OmO", "omo", "parseOmoIncremental reads OmO's"],
  ["pi", "pi", "parsePiIncremental splits Anthropic and GitHub Copilot providers"],
  ["Dots", "pi", "parsePiIncremental routes provider 'dots' to the pi-dots source"],
  ["Prime Agent", "prime-agent", "parsePrimeAgentIncremental reads usage metadata", "all-local background scans include Prime Agent"],
  ["Craft Agents", "craft", "parseCraftIncremental aggregates growing snapshots"],
  ["Reasonix", "reasonix", "parseReasonixIncremental maps cache and reasoning"],
  ["Muse Code", "muse", "parseMuseIncremental reads appended records once"],
  ["Kilo CLI", "kilo-cli", "Kilo CLI: parseOpencodeDbIncremental with cursorKey"],
  ["Kilo Code", "kilocode", "Kilo Code: parseKilocodeIncremental aggregates"],
  ["Roo Code", "roocode", "parseRoocodeIncremental aggregates tokens"],
  ["Zed Agent", "zed", "parseZedIncremental: aggregates hosted + BYO providers"],
  ["Goose", "goose", "parseGooseIncremental: cumulative-delta"],
  ["Droid", "droid", "parseDroidIncremental emits a queue row per session"],
  ["Mimo Code", "mimo", "Mimo: readMimoDbMessages keeps only mimo-native rows", "Mimo: cursor namespace"],
  ["DuMate", "dumate", "DuMate counts its Qianfan runtime", "DuMate SQLite downward and zero corrections"],
  ["ZCode", "zcode", "parseOpencodeDbIncremental aggregates ZCode GLM rows", "readZcodeDbMessages queries a real native schema"],
  ["Qoder / Qoder CN", "qoder qoder-cn", "parseQoderDbIncremental aggregates assistant calls", "parseQoderNewIncremental tracks new Qoder CN usage", "parseQoderDbIncremental with qoder-cn source"],
  ["AnythingLLM Desktop", "anythingllm", "AnythingLLM parser reads metrics only"],
  ["Claude Science", "claude-science", "parseClaudeScienceIncremental aggregates frame tokens"],
  ["DeepSeek Harness", "dsh", "parseDshIncremental writes queue rows", "parseDshIncremental parses DeepSeek Harness v3"],
  ["TRAE Work CN", "trae-cn", "non-background auto trae-cn sync fetches the exact rolling range", "first insert maps direct and extra_info shapes"],
  ["LM Studio", "lmstudio", "LM Studio reads chat and Responses API usage"],
  ["Unsloth Studio", "unsloth", "Unsloth incremental parsing is idempotent"],
  ["Devin CLI", "devin", "Devin cross-session fork copies share request_id"],
  ["Cline", "cline", "parseClineIncremental includes teammate transcript usage"],
  ["MiniMax Code", "minimax-code", "parseMinimaxCodeIncremental maps columns"],
  ["Command Code", "command-code", "parseCommandCodeIncremental queues the committed fixture"],
  ["TRAE", "trae", "TRAE parser is idempotent after a persisted cursor reload", "TRAE parser detects usage updates written only to the SQLite WAL"],
];
const sync = fs.readFileSync(path.join(root, "src/commands/sync.js"), "utf8");
const gates = new Set(Array.from(sync.matchAll(/sourceAllowed\("([^"]+)"\)/g), m => m[1]));
const background = new Set(Array.from(sync.match(/const AUTO_SYNC_SOURCES = new Set\(\[([\s\S]+?)\]\);/)[1].matchAll(/"([^"]+)"/g), m => m[1]));
assert.equal(matrix.length, 52);
assert.deepEqual(gates, new Set(matrix.flatMap(([, keys]) => keys.split(" "))));
assert.deepEqual(background, gates);
const base = process.argv.indexOf("--baseline");
if (base !== -1) {
  const prior = fs.readFileSync(path.resolve(process.argv[base+1], "src/commands/sync.js"), "utf8");
  const readCalls = source => new Set(Array.from(
    source.matchAll(/(?:await|=)\s+(parse\w+(?:Incremental|Usage|Records|Sessions|Csv))\s*\(/g), m => m[1]));
  const previous = new Set(Array.from(prior.matchAll(/sourceAllowed\("([^"]+)"\)/g), m => m[1]));
  assert.deepEqual(previous.difference(gates), new Set(), "Every baseline source must remain");
  assert.deepEqual(readCalls(prior).difference(readCalls(sync)), new Set(), "Every baseline parser must remain");
  console.log("Baseline matches " + gates.size + " source IDs and " + readCalls(sync).size + " directly called parser names.");
}
if (!process.argv[2]) throw new Error("Usage: node scripts/verify-providers.cjs suite.tap [--baseline folder] [--write]");
const tap = fs.readFileSync(process.argv[2], "utf8");
assert.ok(/^# fail 0\s*$/m.test(tap) && /^# cancelled 0\s*$/m.test(tap) && !/^\s*not ok /m.test(tap),
  "Run the full, passing Node suite with --test-reporter=tap before verifying providers");
const passed = [...tap.matchAll(/^\s*ok \d+ - (.+)$/gm)].map(m => m[1].trim()).filter(s => !/ # (SKIP|TODO)/.test(s));
const output = [
  "# 用量兼容性实测",
  "",
  "基线 4d1c1b5 的 README 列出 47 款工具。保留原有 48 个来源开关，另增 5 个，共 53 个。MLX-LM 仅读取本地已有账本，不安装 Python 钩子。Kimi 和 Qoder 各有两个开关，Dots 由 pi 解析为 pi-dots。Kiro CLI 归入 Kiro，Copilot 的三条读取路径单独验证。实际队列还允许按供应商细分的 pi-* 和 prime-agent-* 等来源。会话适配器清单独立维护。",
  "",
  "以下取自隔离测试中通过且未跳过的用例。每个名称都可以在 test 下定位。Cursor 与 TRAE Work CN 的上网读取使用合成响应，未验证真实登录或线上返回。不同版本的可选格式、路径和组合不等同于逐台 Windows 真机验证。",
  "",
  "|工具|用量扫描开关|通过的代表性回归用例|",
  "|---|---|---|",
];
const misses = [];
for (const [name, ids, ...cases] of matrix) {
  const results = cases.map(prefix => {
    const hit = passed.find(s => s.startsWith(prefix));
    if (!hit) misses.push(prefix);
    return hit?.replace(/\|/g, "\\|").replace(/\(currently fails until TASK-003\)/, "").trim();
  });
  output.push(`|${name}|${ids}|${results.join("<br>")}|`);
}
assert.deepEqual(misses, [], "Missing successful provider cases");

if (process.argv.includes("--write")) fs.writeFileSync(path.join(root, "docs/PROVIDERS.md"), output.join("\n") + "\n");
console.log(`${matrix.length} tools, ${gates.size} scanner IDs, ${matrix.reduce((n, r) => n + r.length - 2, 0)} passing cases`);
