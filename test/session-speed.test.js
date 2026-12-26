"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {
  buildSessionAnalytics, listSessionsForBrowser, resolveSessionSidecarPath, summarizeGenerationSpeed,
} = require("../src/lib/session-analytics");

const homeFor = (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "tt-timed-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  return home;
};
function write(home, file, lines) {
  const absolute = path.join(home, file);
  fs.mkdirSync(path.dirname(absolute), { recursive: true });
  fs.writeFileSync(absolute, lines.map(JSON.stringify).join("\n") + "\n");
  return absolute;
}
const time = (s) => new Date(Date.UTC(2026, 5, 30, 16, 0, s)).toISOString();
const req = (id, start, stop, output_tokens, model = "alpha") => [
  { type: "user", timestamp: time(start), uuid: "u" + id, sessionId: "s", message: { content: "sensitive" } },
  { type: "assistant", timestamp: time(stop), sessionId: "s", uuid: "a" + id, parentUuid: "u" + id,
    message: { model, id: "m" + id, stop_reason: "end_turn", usage: { input_tokens: 42000,
      cache_read_input_tokens: 99000, output_tokens } } },
];

test("Claude Code desktop project logs yield minute-scoped duration-weighted speed, explicit unknown and coverage", async (t) => {
  const home = homeFor(t);
  const broken = req("no-time", 350, 355, 500, "undated")[1];
  delete broken.timestamp;
  const missing = req("no-start", 375, 395, 800, "untimed")[1];
  write(home, ".claude/projects/C--desktop-project/desktop.jsonl", [
    ...req(1, -100, -80, 400), ...req(2, 30, 35, 500), ...req(3, 36, 37, 10), ...req(4, 215, 225, 600, "beta"),
    ...req(5, 230, 7900, 600), broken, missing,
  ]);
  const rows = await buildSessionAnalytics({ home });
  const all = summarizeGenerationSpeed(rows);
  assert.equal(all.undated_requests, 1);
  const alpha = all.rows.find((r) => r.model === "alpha");
  assert.equal(alpha.kind, "end_to_end");
  assert.equal(alpha.tokens_per_second, 900 / 25);
  assert.equal(alpha.output_tokens, 900);
  assert.equal(alpha.duration_ms, 25000);
  assert.equal(alpha.total_requests, 4);
  assert.equal(alpha.sample_count, 2);
  assert.equal(alpha.coverage, 0.5);
  for (const name of ["untimed", "undated"]) {
    const unknown = all.rows.find((r) => r.model === name);
    assert.equal(unknown.kind, "unknown");
    assert.equal(unknown.tokens_per_second, null);
    assert.equal(unknown.coverage, 0);
  }
  const scope = { from: "2026-07-01", to: "2026-07-01", timeZone: "Asia/Shanghai", source: "claude", model: "alpha" };
  const scoped = summarizeGenerationSpeed(rows, scope).rows;
  assert.equal(scoped.length, 1);
  assert.equal(scoped[0].tokens_per_second, 100);
  assert.equal(scoped[0].total_requests, 3);
  assert.equal(scoped[0].coverage, 1 / 3);
  assert.equal(summarizeGenerationSpeed(rows, { ...scope, timeZone: "UTC" }).rows.length, 0);
  assert.equal(summarizeGenerationSpeed(rows, { ...scope, source: "codex" }).rows.length, 0);
  const browser = listSessionsForBrowser(rows, scope);
  assert.equal(browser.sessions[0].performance.estimated_tokens_per_second, 1100 / 15);
  assert.equal(browser.sessions[0].model_usage.find((m) => m.model === "alpha").performance.estimated_tokens_per_second, 100);
  assert(!JSON.stringify(all).includes("sensitive"));
  assert(!fs.readFileSync(resolveSessionSidecarPath(home), "utf8").includes("sensitive"));
});

test("Codex desktop and CLI cover a shared thread once, including a renamed archive and divergent tail", async (t) => {
  const home = homeFor(t);
  const id = "33333333-3333-4333-8333-333333333333";
  const turn = (s, ms, usage, total) => [
    { type: "turn_context", timestamp: time(s), payload: { model: "alpha", turn_id: "t" + s } },
    { type: "response_item", timestamp: time(s + ms), payload: { type: "message", role: "assistant" } },
    { type: "event_msg", timestamp: time(s + ms), payload: { type: "token_count", info: {
      last_token_usage: usage, total_token_usage: total || usage,
    } } },
  ];
  const tokens = (n) => ({ input_tokens: 10000 * n, cached_input_tokens: 9900 * n,
    output_tokens: 400 * n, reasoning_output_tokens: 200 * n, total_tokens: 10400 * n });
  const prefix = [{ type: "session_meta", timestamp: time(-30), payload: { id, originator: "codex_desktop" } },
    ...turn(-20, 5, tokens(1))];
  write(home, ".codex/sessions/2026/06/30/rollout-2026-06-30T00-00-00-" + id + ".jsonl", prefix);
  write(home, ".codex/archived_sessions/rollout-imported.jsonl", [
    { ...prefix[0], payload: { id, originator: "codex_cli_rs" } }, ...prefix.slice(1), ...turn(360, 15, tokens(1), tokens(2)),
  ]);
  write(home, ".claude/projects/other/cli.jsonl", req(1, 20, 30, 400));
  const rows = await buildSessionAnalytics({ home });
  assert.equal(rows.filter((r) => r.source === "codex").length, 1);
  const speed = summarizeGenerationSpeed(rows, { model: "alpha" }).rows;
  assert.equal(speed.length, 2);
  const codex = speed.find((r) => r.source === "codex");
  assert.equal(codex.total_requests, 2);
  assert.equal(codex.coverage, 1);
  assert.equal(codex.output_tokens, 800, "Codex reasoning is already included");
  assert.equal(codex.tokens_per_second, 40);
  const [first] = summarizeGenerationSpeed(rows, { offsetMinutes: 480, to: "2026-06-30", source: "codex" }).rows;
  assert.equal(first.tokens_per_second, 80);
  const [last] = summarizeGenerationSpeed(rows, { offsetMinutes: 480, from: "2026-07-01", source: "codex" }).rows;
  assert.equal(last.tokens_per_second, 400 / 15);
  assert.deepEqual(summarizeGenerationSpeed(await buildSessionAnalytics({ home }), { model: "alpha" }).rows, speed);
});

test("aggregate usage-only providers and records without trusted timing are unknown, never approximated from lifetime or bucket length", () => {
  const usageRows = ["gemini", "pi", "cursor", "grok"].map((source) => ({
    hour_start: time(60), model: "beta", source, output_tokens: 8000, total_tokens: 9000000, conversation_count: 400,
  }));
  const sessions = [{ source: "antigravity", model: "beta", duration_ms: 600000, api_duration_ms: 60000,
    usage_buckets: [{ timestamp: time(60), output_tokens: 900, usage_events: 3 }] }];
  const rows = summarizeGenerationSpeed(sessions, { usageRows, excludedSources: ["cursor"] }).rows;
  assert.deepEqual(rows.map((r) => r.source).sort(), ["antigravity", "gemini", "grok", "pi"]);
  for (const row of rows) {
    assert.equal(row.kind, "unknown");
    assert.equal(row.tokens_per_second, null);
    assert.equal(row.duration_ms, 0);
    assert.equal(row.sample_count, 0);
    assert.equal(row.total_requests, row.source === "antigravity" ? 3 : null);
  }
});

test("all usage-only sources preserve their original reasoning-column convention", () => {
  const usageRows = ["codex", "acode", "every-code", "omo", "cline", "muse", "claude", "dsh", "opencode"]
    .map((source) => ({ source, hour_start: time(30), model: "one", output_tokens: 400, reasoning_output_tokens: 100 }));
  const rows = summarizeGenerationSpeed([], { usageRows }).rows;
  assert.equal(rows.length, usageRows.length);
  for (const row of rows) {
    assert.equal(row.observed_output_tokens, ["claude", "dsh", "opencode"].includes(row.source) ? 500 : 400);
    assert.equal(row.tokens_per_second, null);
  }
});

test("Claude mirrors preserve speed attribution per profile and invalidate when split toggles", async (t) => {
  const home = homeFor(t);
  const tracker = path.join(home, ".tokentracker/tracker");
  fs.mkdirSync(tracker, { recursive: true });
  const config = path.join(tracker, "config.json");
  const configure = split => fs.writeFileSync(config, JSON.stringify({
    scanRoots: { claude: [".claude-work"] }, splitScanRoots: { claude: split },
  }));
  configure(true);
  const id = "deadbeef-0000-4000-8000-121212121212";
  const prefix = req(1, 1, 6, 250);
  write(home, ".claude/projects/test/" + id + ".jsonl", prefix);
  write(home, ".claude-work/projects/test/" + id + ".jsonl", [...prefix, ...req(2, 21, 31, 420)]);
  const split = await buildSessionAnalytics({ home });
  assert.equal(split.length, 1);
  assert.equal(split[0].tokens.output_tokens, 670);
  const groups = summarizeGenerationSpeed(split).rows;
  assert.equal(groups.length, 2);
  assert.equal(groups.find(r => r.source === "claude").tokens_per_second, 50);
  assert.equal(groups.find(r => r.source === "claude@work").tokens_per_second, 42);
  configure(false);
  const combined = summarizeGenerationSpeed(await buildSessionAnalytics({ home, recheck: true })).rows;
  assert.equal(combined.length, 1);
  assert.equal(combined[0].source, "claude");
  assert.equal(combined[0].tokens_per_second, 670 / 15);
});

test("an SDK copy without usage cannot suppress Claude's later billable record", async (t) => {
  const home = homeFor(t);
  const [user, billed] = req(1, 0, 5, 250);
  const sdk = { ...billed, requestId: "sdk-only", message: { ...billed.message, usage: {} } };
  write(home, ".claude/projects/test/copies.jsonl", [user, sdk, billed, { ...billed, requestId: "same" }]);
  const rows = await buildSessionAnalytics({ home });
  assert.equal(rows[0].tokens.output_tokens, 250);
  const speed = summarizeGenerationSpeed(rows).rows[0];
  assert.equal(speed.tokens_per_second, 50);
  assert.equal(speed.total_requests, 1);
});
