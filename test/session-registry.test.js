"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const {
  buildSessionAnalytics, discoverSessionFiles, listSessionsForBrowser, registerSessionAdapter, sessionSources,
  summarizeGenerationSpeed, summarizeSessions, sessionsToCsv, resolveSessionSidecarPath,
} = require("../src/lib/session-analytics");

const EIGHT = ["codex", "dsh", "antigravity", "claude", "zcode", "opencode", "doubao", "workbuddy"];
const instant = "2026-09-14T16:01:02.000Z";
const forbidden = "must-not-survive-the-adapter";
const fixture = (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "tt-adapter-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  return home;
};
function write(home, name, data) {
  const file = path.join(home, name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, data);
  return file;
}
const jsonl = (records) => records.map(JSON.stringify).join("\n") + "\n";
const claude = (sessionId, output = 300) => jsonl([
  { type: "user", sessionId, uuid: "u", timestamp: "2026-09-14T16:00:59Z", message: { content: forbidden } },
  { type: "assistant", sessionId, uuid: "a", parentUuid: "u", timestamp: instant, cwd: "C:/fixture",
    message: { id: sessionId + "-a", model: "A", usage: { input_tokens: 10, output_tokens: output }, stop_reason: "end_turn" } },
]);

// Complete example of a ninth, metadata-only session adapter. No usage
// provider, API, UI, or scanner code is changed by registering it.
function example(overrides = {}) {
  return {
    source: "example", version: 1, resume: "example resume",
    discover: ({ home }) => fs.readdirSync(home).filter((name) => name.endsWith(".example")).map((name) => path.join(home, name)),
    dependencies: ([file]) => [file + ".info"],
    scan: ([file]) => [JSON.parse(fs.readFileSync(file, "utf8"))],
    ...overrides,
  };
}

test("default registry discovers exactly eight sources and ignores other agents' logs", async (t) => {
  const home = fixture(t);
  for (const other of ["grok", "kimi", "omp", "pi", "cursor"]) {
    write(home, "." + other + "/sessions/agent.jsonl", claude(other));
  }
  assert.deepEqual(sessionSources(), EIGHT);
  assert.deepEqual(Object.keys(await discoverSessionFiles(home)), [...EIGHT, "incomplete"]);
  const rows = await buildSessionAnalytics({ home });
  assert.equal(rows.length, 0);
  const result = listSessionsForBrowser(rows);
  assert.deepEqual(result.facets.sources, EIGHT);
  assert.equal(result.data_health.scope, "local_sessions");
  assert.equal(result.data_health.status, "observed");
  assert.equal(result.data_health.latest_event_at, null);
  assert.deepEqual(result.data_health.sources.map(row => row.source), EIGHT);
  assert.ok(result.data_health.sources.every(row => row.status === "not_observed"));
});

test("example registration validates identity, normalizes counters, keeps only metadata and invalidates the index", async (t) => {
  const home = fixture(t);
  const event = { id: "first", timestamp: instant, model: "A", completed: true, output_tokens: 300,
    reasoning_output_tokens: 100, cached_input_tokens: 100000, decode_duration_ms: 4000,
    request_duration_ms: 9000, content: forbidden };
  const file = write(home, "first.example", JSON.stringify({
    id: "first", title: "Title", project: "C:\\work\\demo", body: forbidden, turns: 1,
    events: [event, event, { ...event, id: "second", decode_duration_ms: undefined, request_duration_ms: 2000 },
      { ...event, id: "failed", completed: false }, { ...event, id: "undated", timestamp: null }],
  }));
  assert.equal((await buildSessionAnalytics({ home })).length, 0);
  let calls = 0;
  const unregister = registerSessionAdapter(example({ scan(files) { calls++; return example().scan(files); } }));
  t.after(unregister);
  assert.throws(() => registerSessionAdapter(example()), /Duplicate/);
  for (const source of ["../bad", undefined, "all", "incomplete"]) {
    assert.throws(() => registerSessionAdapter(example({ source })), /Invalid/);
  }
  assert.throws(() => registerSessionAdapter(example({ source: "bad", resume: "x && bad" })), /Invalid/);
  const rows = await buildSessionAnalytics({ home });
  const browser = listSessionsForBrowser(rows);
  assert.deepEqual(browser.facets.sources, [...EIGHT, "example"]);
  assert.equal(browser.sessions.length, 1);
  const row = browser.sessions[0];
  assert.equal(row.resume_command, "example resume first");
  assert.equal(row.project_key, "demo");
  assert.equal(row.total_tokens, 401600);
  assert.equal(row.started_at, instant);
  assert.equal(row.usage_buckets[0].usage_events, 3);
  const summary = summarizeGenerationSpeed(rows);
  assert.equal(summary.undated_requests, 1);
  const [speed, estimate] = summary.rows;
  assert.equal(summary.rows.length, 2);
  assert.equal(estimate.kind, "end_to_end");
  assert.equal(estimate.tokens_per_second, 200);
  assert.equal(estimate.output_tokens, 400);
  assert.equal(estimate.duration_ms, 2000);
  assert.equal(estimate.coverage, 0.25);
  assert.equal(speed.kind, "decode");
  assert.equal(speed.tokens_per_second, 100);
  assert.equal(speed.duration_ms, 4000);
  assert.equal(speed.output_tokens, 400);
  assert.equal(speed.coverage, 0.25, "a wall-clock observation must not dilute a decoder sample");
  const [scoped] = summarizeGenerationSpeed(rows, { from: "2026-09-15", timeZone: "Asia/Shanghai" }).rows;
  assert.equal(scoped.coverage, 1 / 3);
  const sidecar = fs.readFileSync(resolveSessionSidecarPath(home), "utf8");
  const combined = JSON.stringify(browser) + sidecar + sessionsToCsv(summarizeSessions(rows).sessions);
  assert(!combined.includes(forbidden));
  await buildSessionAnalytics({ home, recheck: true });
  assert.equal(calls, 1);
  fs.writeFileSync(file + ".info", "changed");
  await buildSessionAnalytics({ home, recheck: true });
  assert.equal(calls, 2);
  unregister();
  assert.deepEqual(sessionSources(), EIGHT);
  assert.equal((await buildSessionAnalytics({ home })).length, 0);
});

test("failed or malformed adapter reads preserve the last complete copy and retry without a stat change", async (t) => {
  const home = fixture(t);
  const event = { id: "1", timestamp: instant, output_tokens: 500, model: "A" };
  const file = write(home, "a.example", JSON.stringify({ id: "x", events: [event] }));
  let fail = false;
  let calls = 0;
  t.after(registerSessionAdapter(example({
    scan(paths) {
      calls++;
      if (fail) throw new Error("transient");
      return example().scan(paths);
    },
  })));
  await buildSessionAnalytics({ home });
  const sidecar = resolveSessionSidecarPath(home);
  const before = fs.readFileSync(sidecar);
  fail = true;
  const stale = await buildSessionAnalytics({ home, force: true });
  assert.equal(stale.skippedFiles, 1);
  assert.equal(stale[0].total_tokens, 500);
  const partial = listSessionsForBrowser(stale, { from: "2099-01-01" });
  assert.equal(partial.session_count, 0);
  assert.equal(partial.data_health.status, "partial");
  assert.equal(partial.data_health.skipped_units, 1);
  assert.equal(partial.data_health.latest_event_at, instant, "inventory timestamps are independent of the list filter");
  assert.deepEqual(partial.data_health.sources.at(-1), {
    source: "example", status: "partial", discovered_units: 1, failed_units: 1,
    discovery_failed_units: 0, latest_event_at: instant,
  });
  assert.equal(calls, 2, "reading health cannot rescan logs");
  assert.doesNotMatch(JSON.stringify(partial.data_health), /transient|a\.example|tt-adapter-/);
  assert.deepEqual(fs.readFileSync(sidecar), before);
  fail = false;
  assert.equal((await buildSessionAnalytics({ home })).skippedFiles, 0);
  assert.equal(calls, 3);
  for (const changes of [{ output_tokens: -1 }, { timestamp: "local time" }, { output_tokens: "not numeric" }]) {
    fs.writeFileSync(file, JSON.stringify({ id: "x", events: [{ ...event, ...changes }] }));
    const retained = await buildSessionAnalytics({ home, recheck: true });
    assert.equal(retained.skippedFiles, 1);
    assert.equal(retained[0].total_tokens, 500);
  }
});

test("bounded scans, stable pages, detail lookups, additions, changes, deletions and restart during TTL", async (t) => {
  const home = fixture(t);
  let active = 0;
  let max = 0;
  let reads = 0;
  t.after(registerSessionAdapter(example({
    async scan(paths) {
      reads++;
      max = Math.max(max, ++active);
      await new Promise((done) => setTimeout(done, 5));
      active--;
      return example().scan(paths);
    },
  })));
  const data = (id, n) => JSON.stringify({ id, events: [{ id: "r", model: "A", output_tokens: n, timestamp: instant }] });
  for (let i = 0; i < 20; i++) write(home, i + ".example", data("entry" + i, 300));
  const rows = await buildSessionAnalytics({ home });
  assert(max > 1 && max <= 4);
  assert.equal(reads, 20);
  const ids = new Set();
  for (let offset = 0; offset < 20; offset += 4) {
    const page = listSessionsForBrowser(rows, { offset, limit: 4, includeBuckets: false });
    assert.equal(page.session_count, 20);
    assert.equal(page.returned_count, 4);
    for (const row of page.sessions) {
      ids.add(row.session_hash);
      assert(!row.usage_buckets);
    }
  }
  assert.equal(ids.size, 20);
  const detail = listSessionsForBrowser(rows, { sessionHash: rows[5].session_hash });
  assert.equal(detail.returned_count, 1);
  assert.equal(detail.sessions[0].session_id, rows[5].session_id);
  assert.equal(detail.sessions[0].usage_buckets.length, 1);
  assert.equal(listSessionsForBrowser(rows, { sessionHash: "missing" }).returned_count, 0);
  write(home, "1.example", data("entry1", 400));
  fs.unlinkSync(path.join(home, "2.example"));
  write(home, "extra.example", data("new", 500));
  const changed = await buildSessionAnalytics({ home, recheck: true });
  assert.equal(reads, 22);
  assert.equal(changed.length, 20);
  assert.equal(changed.reduce((s, row) => s + row.total_tokens, 0), 6300);
  assert.equal(changed.find((row) => row.session_id === "entry2"), undefined);
});

test("restart sees offline mutations, rebuilds missing/truncated/damaged inventories and preserves the original index", async (t) => {
  const home = fixture(t);
  const legacy = write(home, ".tokentracker/tracker/session.queue.jsonl", "original");
  const oldMeta = write(home, ".tokentracker/tracker/session.queue.jsonl.meta.json", '{"files":{}}');
  const first = write(home, ".claude/projects/repo/a.jsonl", claude("a"));
  await buildSessionAnalytics({ home });
  const rebuilt = () => {
    const run = spawnSync(process.execPath, ["-e",
      'require("./src/lib/session-analytics").buildSessionAnalytics({ home: process.env.HOME }).then((r) => console.log(JSON.stringify(r.map((s) => s.total_tokens).sort())))'],
    { cwd: path.resolve(__dirname, ".."), encoding: "utf8", env: { HOME: home, USERPROFILE: home, APPDATA: home,
      SystemRoot: process.env.SystemRoot, PATH: process.env.PATH, TOKENTRACKER_WSL_MODE: "native-only" } });
    assert.equal(run.status, 0, run.stderr);
    return JSON.parse(run.stdout);
  };
  const sidecar = resolveSessionSidecarPath(home);
  write(home, ".claude/projects/repo/b.jsonl", claude("b", 500));
  assert.deepEqual(rebuilt(), [310, 510]);
  fs.writeFileSync(first, claude("a", 600));
  assert.deepEqual(rebuilt(), [510, 610]);
  for (const damaged of ["", "{", "{}\n", fs.readFileSync(sidecar, "utf8").split("\n")[0] + "\n"]) {
    fs.writeFileSync(sidecar, damaged);
    assert.equal((await buildSessionAnalytics({ home })).length, 2);
  }
  const inconsistent = fs.readFileSync(sidecar, "utf8").trimEnd().split("\n").map(JSON.parse);
  inconsistent[0].total_tokens = 7;
  fs.writeFileSync(sidecar, jsonl(inconsistent));
  assert.deepEqual((await buildSessionAnalytics({ home })).map((r) => r.total_tokens).sort(), [510, 610]);
  fs.writeFileSync(sidecar + ".meta.json", "{}");
  assert.equal((await buildSessionAnalytics({ home })).length, 2);
  fs.writeFileSync(sidecar + ".meta.json.publishing", "1");
  fs.unlinkSync(first);
  assert.deepEqual(rebuilt(), [510]);
  assert.equal(fs.readFileSync(legacy, "utf8"), "original");
  assert.equal(fs.readFileSync(oldMeta, "utf8"), '{"files":{}}');
});

test("the CLI exports local session metrics but no raw ID, path, prompt, or title", (t) => {
  const home = fixture(t);
  const id = "private-session";
  const privatePath = String.raw`C:\private-user\fixture`;
  const file = write(home, ".claude/projects/fixture/demo.jsonl", claude(id).replace('"C:/fixture"', JSON.stringify(privatePath)) +
    jsonl([{ type: "ai-title", aiTitle: "private-title" }]));
  const original = fs.readFileSync(file);
  for (const format of ["json", "csv"]) {
    const result = spawnSync(process.execPath,
      ["bin/tracker.js", "sessions", "--refresh", "--format", format, "--from", "2026-09-14", "--to", "2026-09-14"],
      { cwd: path.resolve(__dirname, ".."), encoding: "utf8",
        env: { HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home, TEMP: home, TMP: home, TMPDIR: home,
          PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, TOKENTRACKER_WSL_MODE: "native-only" } });
    assert.equal(result.status, 0, result.stderr);
    for (const secret of [id, "private-user", "private-title", forbidden]) assert(!result.stdout.includes(secret));
    if (format === "json") {
      const payload = JSON.parse(result.stdout);
      assert.equal(payload.session_count, 1);
      assert.equal(payload.summary.total_tokens, 310);
      assert.equal(payload.sessions[0].usage_buckets[0].cost_usd, 0);
    } else {
      assert.match(result.stdout, /^session_hash,source,/);
      assert.match(result.stdout, /"310"/);
      assert.equal(result.stdout.trimEnd().split("\n").length, 2);
    }
  }
  assert.deepEqual(fs.readFileSync(file), original);
});

test("an access-denied database is marked incomplete and a readable profile bypasses the old TTL", async (t) => {
  const home = fixture(t);
  write(home, ".claude/projects/p/one.jsonl", claude("one"));
  const db = path.join(home, ".local", "share", "opencode", "opencode.db");
  const before = await buildSessionAnalytics({ home });
  assert.equal(before.length, 1);
  write(home, ".claude/projects/p/two.jsonl", claude("two"));
  const stat = fs.statSync;
  fs.statSync = function (file, ...args) {
    if (file === db) throw Object.assign(new Error("synthetic access denied"), { code: "EACCES" });
    return stat(file, ...args);
  };
  try {
    // Ensure the simulated Windows resolver would also see the parent.
    fs.mkdirSync(path.dirname(db), { recursive: true });
    const stale = await buildSessionAnalytics({ home, recheck: true });
    assert.equal(stale.length, 1);
    assert.equal(stale.incompleteDirs[0].error, "EACCES");
    const result = listSessionsForBrowser(stale);
    assert.equal(result.skipped_files, 1);
    assert.equal(result.data_health.discovery_failed_units, 1);
    assert.equal(result.data_health.skipped_units, 0);
    const opencode = result.data_health.sources.find(row => row.source === "opencode");
    assert.equal(opencode.status, "partial");
    assert.equal(opencode.discovery_failed_units, 1);
    assert.equal(opencode.failed_units, 0);
    assert.doesNotMatch(JSON.stringify(result.data_health), /EACCES|tt-adapter-|opencode\.db|denied|cloud|account/);
    assert.equal(summarizeGenerationSpeed(stale).skipped_files, 1);
  } finally {
    fs.statSync = stat;
  }
  const recovered = await buildSessionAnalytics({ home });
  assert.equal(recovered.length, 2);
  assert.equal(listSessionsForBrowser(recovered).data_health.status, "observed");
});

test("a failed multi-install batch retains one copy of its previous complete source", async (t) => {
  const home = fixture(t);
  const files = ["left", "right"].map((id) => write(home, id + ".example",
    JSON.stringify({ id, events: [{ id: "turn", timestamp: instant, output_tokens: 300 }] })));
  const unregister = registerSessionAdapter(example({
    batch: true, discover: () => files,
    plan(paths) {
      return { groups: paths.map(file => [file]), options: ([file]) => ({ variant: path.basename(file) }) };
    },
    scan(paths, options) {
      assert.equal(options.variant, path.basename(paths[0]));
      return example().scan(paths);
    },
  }));
  t.after(unregister);
  const first = await buildSessionAnalytics({ home });
  assert.equal(first.length, 2);
  fs.writeFileSync(files[0], "corrupt");
  const second = await buildSessionAnalytics({ home, recheck: true });
  assert.equal(second.skippedFiles, 1);
  assert.deepEqual(second.map(row => row.session_id).sort(), ["left", "right"]);
});

test("adapters opt in to alternate usage sources and distinguish aggregate from per-request counts", async (t) => {
  const home = fixture(t);
  const record = { id: "agent", usage_precision: "mixed", profile_source: "example-pro", events: [
    { id: "input", timestamp: instant, model: "A", input_tokens: 5, usage_events: 0 },
    { id: "batch", timestamp: instant, model: "A", output_tokens: 800, usage_events: 3,
      completed: true, request_duration_ms: 8000 },
  ] };
  const file = write(home, "a.example", JSON.stringify(record));
  for (const usageSources of [true, "example-pro", ["unsafe/path"], ["all"]]) {
    assert.throws(() => registerSessionAdapter(example({ usageSources })), /Invalid usage/);
  }
  t.after(registerSessionAdapter(example({ usageSources: ["example-pro"] })));
  const rows = await buildSessionAnalytics({ home });
  assert.equal(rows[0].usage_precision, "mixed");
  assert.equal(rows[0].usage_buckets[0].profile_source, "example-pro");
  assert.equal(rows[0].usage_buckets[0].usage_events, 3);
  assert.equal(rows[0].total_tokens, 805);
  const [speed] = summarizeGenerationSpeed(rows).rows;
  assert.equal(speed.kind, "unknown");
  assert.equal(speed.total_requests, 3);
  fs.writeFileSync(file, JSON.stringify({ ...record, profile_source: "undeclared" }));
  const retry = await buildSessionAnalytics({ home, recheck: true });
  assert.equal(retry.skippedFiles, 1);
  assert.equal(retry[0].profile_source, "example-pro");
});

test("coverage allowlists registered sources, counts and timestamps even with a damaged index", () => {
  const sessions = [];
  sessions.scanHealth = {
    checked_at: forbidden, sources: {
      [forbidden]: { failed_units: 42 },
      codex: { failed_units: forbidden, discovered_units: -1, path: forbidden, debug: forbidden },
    },
  };
  const health = listSessionsForBrowser(sessions).data_health;
  assert.deepEqual(health.sources.map(row => row.source), EIGHT);
  assert.equal(health.checked_at, null);
  assert.equal(health.complete_through, null);
  assert.equal(health.sources[0].failed_units, 0);
  assert.ok(!JSON.stringify(health).includes(forbidden));
});
