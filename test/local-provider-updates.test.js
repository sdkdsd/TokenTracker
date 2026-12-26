"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { buildSessionAnalytics, resolveSessionSidecarPath } = require("../src/lib/session-analytics");
const { summarizeGenerationSpeed } = require("../src/lib/session-speed");
const { readLocalModels, writeLocalModels } = require("../src/lib/local-models");
const { getModelPricing } = require("../src/lib/pricing");

function profile(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "tt-agents-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const tracker = path.join(home, ".tokentracker", "tracker");
  fs.mkdirSync(tracker, { recursive: true });
  function write(name, ...entries) {
    const file = path.join(home, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, entries.map(x => JSON.stringify(x)).join("\n") + "\n");
    return file;
  }
  return { home, tracker, write, scan: () => buildSessionAnalytics({ home, recheck: true }) };
}

test("MLX ledger sync is idempotent across restart and handles appended records without installing hooks", t => {
  const { home, tracker, write } = profile(t);
  const line = { at: "2026-12-02T10:05:00Z", input_tokens: 31, output_tokens: 8, model: "my-local" };
  const ledger = write(".tokentracker/tracker/mlx-usage.jsonl", line);
  const sync = () => execFileSync(process.execPath, [path.resolve(__dirname, "../bin/tracker.js"), "sync", "--auto",
    "--background", "--all-local-sources", "--from-notify", "--source=mlx"], {
    env: { ...process.env, HOME: home, USERPROFILE: home }, timeout: 45000, windowsHide: true,
  });
  sync();
  sync();
  const rows = () => fs.readFileSync(path.join(tracker, "queue.jsonl"), "utf8").trim().split("\n").map(JSON.parse);
  assert.deepEqual(rows().map(row => [row.source, row.total_tokens]), [["mlx", 39]]);
  fs.appendFileSync(ledger, JSON.stringify({ ...line, output_tokens: 12 }) + "\n");
  sync();
  assert.equal(rows().at(-1).total_tokens, 82);
});

test("WorkBuddy and WorkBuddy AI share one session adapter but deduplicate independently", async t => {
  const { home, tracker, write, scan } = profile(t);
  const entry = {
    type: "function_call", timestamp: Date.parse("2026-12-01T15:59:40Z"), sessionId: "one",
    content: "do-not-retain", cwd: "C:/synthetic", providerData: { model: "auto", messageId: "req",
      rawUsage: { prompt_tokens: 75, cache_read_input_tokens: 10, cache_creation_input_tokens: 5,
        completion_tokens: 30, completion_tokens_details: { reasoning_tokens: 6 } } },
  };
  const log = write(".workbuddy/projects/demo/one.jsonl", entry, { ...entry, type: "message", uuid: "mirror" });
  write(".workbuddy/traces/1/trace_123.json", { trace: { sessionId: "one", traceId: "trace",
    modelInfo: { totalInputTokens: 1000, totalOutputTokens: 400 }, startedAt: entry.timestamp } });
  write(".workbuddy-ai/projects/demo/one.jsonl", entry);
  const first = await scan();
  assert.equal(first.length, 2);
  for (const row of first) {
    assert.equal(row.source, "workbuddy");
    assert.equal(row.total_tokens, 105);
    assert.equal(row.tokens.input_tokens, 60);
    assert.equal(row.tokens.reasoning_output_tokens, 6);
    assert.equal(row.tool_calls, 1);
  }
  assert.deepEqual(summarizeGenerationSpeed(first).rows.map(x => x.source).sort(), ["workbuddy", "workbuddy-ai"]);
  assert.equal(new Set(first.map(x => x.session_hash)).size, 2);
  assert.ok(!fs.readFileSync(resolveSessionSidecarPath(home), "utf8").includes(entry.content));
  const next = { ...entry, timestamp: entry.timestamp + 60000, providerData: { ...entry.providerData, messageId: "new" } };
  fs.appendFileSync(log, JSON.stringify(next) + "\n");
  assert.deepEqual((await scan()).map(x => x.total_tokens).sort(), [105, 210]);
  fs.unlinkSync(log);
  assert.deepEqual((await scan()).map(x => x.total_tokens).sort((a,b) => a - b), [105, 1400]);
  assert.equal(fs.existsSync(path.join(tracker, "queue.jsonl")), false);
});

test("Doubao local opt-in covers multiple agents, keeps estimated sessions untimed and preserves originals", async t => {
  const { home, tracker, write, scan } = profile(t);
  const base = process.platform === "win32" ? "AppData/Local/Doubao/User Data/Default/.doubao" : ".doubao";
  const file = agent => base + "/agent_mode/workspace/.sessions/conversation/agents/" + agent + "/system/trajectory.jsonl";
  const canary = "must-not-appear-in-index";
  const source = write(file("main"), { role: "user", content: canary },
    { role: "assistant", content: "synthetic", tool_calls: [{ type: "function" }] });
  const original = fs.readFileSync(source);
  const sub = write(file("other"), { role: "assistant", content: "reply" });
  fs.writeFileSync(path.join(path.dirname(sub), "..", "assignment.md"), "- Role: subagent");
  assert.deepEqual(readLocalModels(tracker), { ollama: false, doubao: false });
  assert.equal((await scan()).length, 0);
  writeLocalModels(tracker, { ollama: false, doubao: true });
  const rows = await scan();
  assert.equal(rows.length, 1);
  const [row] = rows;
  assert.equal(row.usage_precision, "estimated");
  assert.equal(row.turns, 2);
  assert.equal(row.subagent_calls, 1);
  assert.equal(row.tool_calls, 1);
  assert.ok(row.tokens.output_tokens > 0);
  assert.equal(summarizeGenerationSpeed(rows).rows[0].tokens_per_second, null);
  assert.ok(!fs.readFileSync(resolveSessionSidecarPath(home), "utf8").includes(canary));
  assert.equal(fs.existsSync(path.join(tracker, "queue.jsonl")), false);
  writeLocalModels(tracker, { ollama: false, doubao: false });
  assert.equal((await scan()).length, 0);
  assert.deepEqual(fs.readFileSync(source), original);
});

test("upstream 1.5.70 curated rates and alias resolution work offline", () => {
  for (const [model, input, output] of [
    ["claude-opus-5-6", 4, 20], ["claude-sonnet-5-6", 2, 10], ["gpt-6.3-astra-law", 8, 40],
    ["gemini4helium", 1.5, 7.5], ["glm-5.4", 1.4, 4.4], ["step-5", 1, 2.7],
    ["minimax-m4-highspeed", 1.6, 6.2], ["minimax-m3.1-flash", 0.15, 0.6],
    ["kimi-k3.2-flash", 0.3, 1.2], ["mimo-v2.6-flash", 0.14, 0.28], ["spark-x2.6", 0.13, 0.5],
  ]) {
    const price = getModelPricing(model, model.startsWith("spark") ? { source: "acode" } : {});
    assert.deepEqual([price.input, price.output], [input, output], model);
  }
});

test("optional sources cannot overwrite malformed settings or enable on truthy strings", t => {
  const { tracker, write } = profile(t);
  const file = write(".tokentracker/tracker/local-models.json", { ollama: "true", future: "preserve" });
  assert.equal(readLocalModels(tracker).ollama, false);
  assert.throws(() => writeLocalModels(tracker, { ollama: "true", doubao: true }));
  writeLocalModels(tracker, { ollama: true, doubao: false });
  assert.equal(JSON.parse(fs.readFileSync(file)).future, "preserve");
  fs.writeFileSync(file, "{bad");
  assert.equal(readLocalModels(tracker).ollama, false);
  assert.throws(() => writeLocalModels(tracker, { ollama: false, doubao: false }));
  assert.equal(fs.readFileSync(file, "utf8"), "{bad");
});

test("WorkBuddy preserves complete indexed sessions on damaged WAL and rechecks settings changes", async t => {
  const { home, write, scan } = profile(t);
  const root = path.join(home, ".workbuddy");
  write(".workbuddy/settings.json", { model: "first" });
  write(".workbuddy/projects/one.jsonl", { timestamp: 1799000000000, sessionId: "one",
    providerData: { messageId: "a", rawUsage: { prompt_tokens: 18, completion_tokens: 10 } } });
  const { DatabaseSync } = require("node:sqlite");
  const dbFile = path.join(root, "workbuddy.db");
  const db = new DatabaseSync(dbFile);
  db.exec("CREATE TABLE sessions (id TEXT PRIMARY KEY, cwd TEXT, model TEXT);" +
    "CREATE TABLE session_usage (session_id TEXT PRIMARY KEY, used INTEGER, updated_at INTEGER, input_tokens INTEGER, output_tokens INTEGER);" +
    "INSERT INTO session_usage VALUES('two',1,1799000000010,100,9);");
  db.close();
  const first = await scan();
  assert.deepEqual(first.map(x => x.total_tokens).sort((a,b) => a-b), [28,109]);
  assert.equal(first.find(row => row.session_id === "one").model, "first");
  fs.mkdirSync(dbFile + "-wal");
  write(".workbuddy/settings.json", { model: "replacement" });
  const partial = await scan();
  assert.ok(partial.skippedFiles > 0);
  assert.deepEqual(partial.map(x => x.total_tokens).sort((a,b) => a-b), [28,109]);
  fs.rmdirSync(dbFile + "-wal");
  const refreshed = await scan();
  assert.equal(refreshed.find(row => row.session_id === "one").model, "replacement");
});
