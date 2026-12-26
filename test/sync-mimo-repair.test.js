"use strict";
// Earlier releases retracted every Mimo row before checking if the database
// was still available. Upgrading must preserve this machine's only history.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const os = require("node:os");
const path = require("node:path");
const fs = require("node:fs/promises");
const { spawnSync } = require("node:child_process");

async function fixture(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "tt-upgrade-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const tracker = path.join(dir, ".tokentracker", "tracker");
  await fs.mkdir(tracker, { recursive: true });
  const stamp = "2026-11-01T08:00:00.000Z";
  const entries = ["mimo", "codex", "every-code", "claude", "cursor", "workbuddy", "zcode"].map((source, i) => ({
    source, model: "sample", hour_start: stamp, output_tokens: i+5, total_tokens: i+5,
  }));
  const queue = entries.map(row => JSON.stringify(row) + "\n").join("");
  const cursors = { version: 1, files: {}, hourly: {
    buckets: Object.fromEntries(entries.map(r => [`${r.source}|${r.model}|${stamp}`, { totals: r }])),
    groupQueued: {},
  }};
  const config = { machineId: "sample-local-identity", scanRoots: { codex: [], claude: [] },
    deviceToken: "synthetic-token", legacy: { untouched: true } };
  const file = name => path.join(tracker, name);
  await fs.writeFile(file("config.json"), JSON.stringify(config));
  await fs.writeFile(file("cursors.json"), JSON.stringify(cursors));
  await fs.writeFile(file("queue.jsonl"), queue);
  await fs.writeFile(file("session.queue.jsonl"), "old-sidecar\n");
  const run = (...args) => spawnSync(process.execPath, [path.resolve(__dirname, "../bin/tracker.js"), "sync", ...args],
    { env: { ...process.env, HOME: dir, USERPROFILE: dir, APPDATA: path.join(dir, "roaming"),
      LOCALAPPDATA: path.join(dir, "local"), TOKENTRACKER_WSL_MODE: "native-only" },
      timeout: 30000, encoding: "utf8" });
  return { file, dir, run, queue, entries, config };
}

test("upgrade with missing Mimo, Codex, Claude, Cursor and other logs retains queue, settings and sidecar", async t => {
  const { file, run, entries, config, queue } = await fixture(t);
  for (const args of [[], ["--auto", "--background", "--all-local-sources"], []]) {
    const sync = run(...args);
    assert.equal(sync.status, 0, sync.stderr);
    const after = (await fs.readFile(file("queue.jsonl"), "utf8")).trim().split("\n").map(JSON.parse);
    assert.ok((await fs.readFile(file("queue.jsonl"), "utf8")).startsWith(queue));
    for (const row of entries) assert.partialDeepStrictEqual(after.findLast(r => r.source === row.source), row);
    assert.equal(await fs.readFile(file("session.queue.jsonl"), "utf8"), "old-sidecar\n");
    assert.deepEqual(JSON.parse(await fs.readFile(file("config.json"))), config);
    assert.doesNotMatch(sync.stdout + sync.stderr, /synthetic-token/);
  }
});

for (const target of ["config.json", "cursors.json", "cursor-store-v2/manifest.json"]) {
  test(`corrupt ${target} stops writes while the original ledger stays intact`, async t => {
    const { file, run, queue } = await fixture(t);
    await fs.mkdir(path.dirname(file(target)), { recursive: true });
    await fs.writeFile(file(target), "{");
    assert.equal(run().status, 1);
    assert.equal(await fs.readFile(file(target), "utf8"), "{");
    assert.equal(await fs.readFile(file("queue.jsonl"), "utf8"), queue);
  });
}

test("all-local background scans include Prime Agent with no duplicate on restart", async t => {
  const { file, run, dir } = await fixture(t);
  const folder = path.join(dir, ".prime", "agent", "sessions");
  await fs.mkdir(folder, { recursive: true });
  const timestamp = "2026-11-02T00:03:00.000Z";
  const events = [
    { type:"session", id:"session-1", timestamp },
    { type:"message", id:"synthetic", timestamp, message:{ role:"assistant", provider:"anthropic",
      model:"claude-sonnet-4-6", timestamp:Date.parse(timestamp), usage:{ input:12, output:8, totalTokens:20 } } }
  ];
  await fs.writeFile(path.join(folder, "session.jsonl"), events.map(r => JSON.stringify(r)+"\n").join(""));
  for (let i = 0; i < 2; i++) {
    const sync = run("--auto", "--background", "--all-local-sources");
    assert.equal(sync.status, 0, sync.stderr);
    const rows = (await fs.readFile(file("queue.jsonl"), "utf8")).trim().split("\n").map(JSON.parse);
    assert.deepEqual(rows.filter(r => r.source === "prime-agent-anthropic").map(r=>r.total_tokens), [20]);
  }
});

test("a partial Codex rescan with new files cannot drop older queue-only hours or project history", async t => {
  const { dir, file, run, entries } = await fixture(t);
  const folder = path.join(dir, ".codex/sessions/2026/11/02");
  await fs.mkdir(folder, { recursive:true });
  const id = "88888888-8888-4888-8888-888888888888";
  const timestamp = "2026-11-02T02:03:04.000Z";
  const usage = { input_tokens:120, output_tokens:50, total_tokens:170 };
  const logs = [
    {type:"session_meta", timestamp, payload:{ id, originator:"codex_desktop" }},
    {type:"turn_context", timestamp, payload:{model:"gpt-5"}},
    {type:"event_msg", timestamp, payload:{type:"token_count",info:{last_token_usage:usage,total_token_usage:usage}}}
  ].map(JSON.stringify).join("\n") + "\n";
  await fs.writeFile(path.join(folder, "rollout-2026-11-02T02-03-04-" + id + ".jsonl"), logs);
  const project = JSON.stringify({ ...entries.find(row => row.source === "claude"), project_key:"earlier-project" }) + "\n";
  await fs.writeFile(file("project.queue.jsonl"), project);
  for (let i = 0; i < 2; i++) {
    const scan = run();
    assert.equal(scan.status, 0, scan.stderr);
    const rows = (await fs.readFile(file("queue.jsonl"), "utf8")).trim().split("\n").map(JSON.parse);
    assert.partialDeepStrictEqual(rows.findLast(r => r.source === "codex" && r.hour_start.startsWith("2026-11-01")), entries[1]);
    assert.equal(rows.findLast(r => r.source === "codex" && r.hour_start.startsWith("2026-11-02")).total_tokens, 170);
    assert.ok((await fs.readFile(file("project.queue.jsonl"), "utf8")).startsWith(project));
  }
});
