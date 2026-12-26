"use strict";

// Run this same driver against two source directories. Every child gets a
// freshly generated home and an allowlisted environment, never the user's.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { performance } = require("node:perf_hooks");
const COUNT = Number(process.argv[3] || 1200);
const BIG = 3000;
const TURNS = 12;
const repo = path.resolve(process.argv[2] || path.join(__dirname, ".."));
function fixture(home, index, n, append = false) {
  const id = "00000000-1234-4000-8000-" + String(index).padStart(12, "0");
  const cwd = "C:/fixture/prj-" + (index % 20);
  const codex = index % 2 !== 0;
  const dir = path.join(home, codex ? ".codex/sessions/2026/10/01" : ".claude/projects/prj-" + index % 20);
  const file = path.join(dir, (codex ? "rollout-2026-10-01T00-00-00-" : "") + id + ".jsonl");
  fs.mkdirSync(dir, { recursive: true });
  const rows = [];
  const usage = (i) => ({ input_tokens: i * 600, cached_input_tokens: 0, output_tokens: i * 300, total_tokens: i * 900 });
  const text = "x".repeat(n === BIG ? 4096 : 512);
  const ts = (i, delta = 0) => new Date(Date.UTC(2026, 9, 1 + index % 10, 0, 0, 30 * i + delta)).toISOString();
  if (codex && !append) rows.push({ type: "session_meta", timestamp: ts(0), payload: { id, cwd } });
  for (let i = append ? TURNS : 0; i < n; i++) {
    if (codex) {
      rows.push(
        { type: "turn_context", timestamp: ts(i), payload: { model: "gpt-5.4", turn_id: "turn-" + i } },
        { type: "response_item", timestamp: ts(i, 4), payload: { role: "assistant", type: "message", content: [{ type: "output_text", text }] } },
        { type: "event_msg", timestamp: ts(i, 5), payload: { type: "token_count", info: { last_token_usage: usage(1), total_token_usage: usage(i + 1) } } },
      );
    } else {
      rows.push(
        { type: "user", uuid: "u" + i, sessionId: id, cwd, timestamp: ts(i), message: { content: "fake " + i } },
        { type: "assistant", parentUuid: "u" + i, uuid: "a" + i, sessionId: id, cwd, timestamp: ts(i, 5),
          message: { id: id + i, model: "claude-sonnet-4-5", usage: usage(1), content: [{ type: "text", text }], stop_reason: "end_turn" } },
      );
    }
  }
  const data = rows.map(JSON.stringify).join("\n") + "\n";
  fs.appendFileSync(file, data);
  return data.length;
}

function run() {
  assert(Number.isSafeInteger(COUNT) && COUNT >= 100);
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "tt-synthetic-benchmark-"));
  try {
    let bytes = fixture(home, 0, BIG);
    for (let i = 1; i <= COUNT; i++) bytes += fixture(home, i, TURNS);
    const results = { count: COUNT + 1, requests: BIG + COUNT * TURNS, bytes, node: process.version };
    for (const task of ["cold", "restart"]) {
      const child = spawnSync(process.execPath, ["--expose-gc", __filename, repo, String(COUNT), task], {
        encoding: "utf8",
        env: {
          HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home,
          PATH: process.env.PATH, SystemRoot: process.env.SystemRoot,
          TOKENTRACKER_WSL_MODE: "native-only", TEMP: home, TMPDIR: home, TMP: home,
        },
      });
      if (child.status !== 0) throw new Error(child.stderr || child.error || "child failed");
      results[task] = JSON.parse(child.stdout);
    }
    console.log(JSON.stringify(results));
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
}

async function child() {
  const home = os.homedir();
  assert(path.basename(home).startsWith("tt-synthetic-benchmark-"));
  const report = {};
  async function timed(key, work) {
    const cpu = process.cpuUsage();
    const start = performance.now();
    const value = await work();
    report[key + "_ms"] = +(performance.now() - start).toFixed(2);
    const elapsed = process.cpuUsage(cpu);
    report[key + "_cpu_ms"] = +((elapsed.user + elapsed.system) / 1000).toFixed(2);
    return value;
  }
  const { buildSessionAnalytics, listSessionsForBrowser, resolveSessionSidecarPath, summarizeGenerationSpeed } =
    require(path.join(repo, "src/lib/session-analytics"));
  const changed = Math.floor(COUNT / 100);
  let sessions = await timed("build", () => buildSessionAnalytics({ home }));
  const verify = (rows, edits) => {
    assert.equal(rows.length, COUNT + 1);
    assert.equal(rows.reduce((s, r) => s + r.total_tokens, 0), (COUNT * TURNS + BIG + edits) * 900);
  };
  verify(sessions, process.argv[4] === "cold" ? 0 : changed);
  if (process.argv[4] === "cold") {
    const opts = { includeBuckets: false, includeModelDetail: false, timeZone: "Asia/Shanghai" };
    const page = await timed("list", () => JSON.stringify(listSessionsForBrowser(sessions, opts)));
    assert.equal(JSON.parse(page).session_count, COUNT + 1);
    report.list_bytes = Buffer.byteLength(page);
    sessions = await timed("warm", () => buildSessionAnalytics({ home }));
    sessions = await timed("hot", () => buildSessionAnalytics({ home }));
    for (let i = 1; i <= changed; i++) fixture(home, i, TURNS + 1, true);
    sessions = await timed("incremental", () => buildSessionAnalytics({ home, recheck: true }));
    verify(sessions, changed);
    const scoped = { ...opts, from: "2026-10-02", to: "2026-10-08" };
    const filtered = await timed("filter", () => listSessionsForBrowser(sessions, scoped));
    assert(filtered.session_count > COUNT / 2 && filtered.session_count < COUNT);
    const paged = "sources" in filtered.facets;
    await timed("scroll_10_pages", () => {
      // Simulate scrolling through ten 50-row windows. The original has no
      // offset support, so compare its full-list client slice against the
      // server-side page path. Count bytes actually sent in each case.
      let bytes = 0;
      const seen = new Set();
      const serialized = paged ? "" : JSON.stringify(filtered);
      const full = paged ? null : JSON.parse(serialized);
      bytes += Buffer.byteLength(serialized);
      for (let offset = 0; offset < 500; offset += 50) {
        const packet = paged ? JSON.stringify(listSessionsForBrowser(sessions, { ...scoped, offset, limit: 50 })) : "";
        bytes += Buffer.byteLength(packet);
        const items = full ? full.sessions.slice(offset, offset + 50) : JSON.parse(packet).sessions;
        for (const item of items) seen.add(item.session_hash);
      }
      assert.equal(seen.size, Math.min(500, filtered.session_count));
      report.scroll_bytes = bytes;
    });
    report.sidecar_bytes = fs.statSync(resolveSessionSidecarPath(home)).size;
    // Run last: historical versions had no speed query. This is not included
    // in any of the shared browser/filter timings.
    if (summarizeGenerationSpeed) {
      const speed = await timed("speed", () => summarizeGenerationSpeed(sessions, opts));
      assert.equal(speed.rows.length, 2);
      const requests = speed.rows.reduce((n, row) => n + row.sample_count, 0);
      assert.equal(requests, COUNT * TURNS + BIG + changed);
      for (const row of speed.rows) {
        assert.equal(row.kind, "end_to_end");
        assert.equal(row.coverage, 1);
        assert.equal(row.tokens_per_second, 60);
      }
      report.timed_requests = requests;
    }
  }
  global.gc();
  report.heap_mib = +(process.memoryUsage().heapUsed / 1048576).toFixed(2);
  report.peak_rss_mib = +(process.resourceUsage().maxRSS / 1024).toFixed(2);
  console.log(JSON.stringify(report));
}

if (process.argv[4]) child().catch((error) => { console.error(error); process.exitCode = 1; });
else run();
