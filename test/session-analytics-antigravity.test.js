"use strict";

const { summarizeGenerationSpeed } = require("../src/lib/session-analytics");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");

let DatabaseSync = null;
try {
  ({ DatabaseSync } = require("node:sqlite"));
} catch (_e) { /* Node < 22.5 skips SQLite fixture creation tests */ }
const sqliteTest = DatabaseSync ? test : test.skip;

const {
  scanAntigravitySession,
  scanAntigravitySessions,
  discoverSessionFiles,
  buildSessionAnalytics,
  listSessionsForBrowser,
  summarizeSessions,
  sessionsToCsv,
  resolveSessionSidecarPath,
  resumeCommandFor,
  analyticsEntryStatKey,
} = require("../src/lib/session-analytics");
const {
  antigravitySessionDependencies,
  discoverAntigravitySessionFiles,
} = require("../src/lib/antigravity-session");
const { parseAntigravityIncremental } = require("../src/lib/rollout");

const T0 = Date.UTC(2026, 9, 10, 12, 0, 0);
const iso = (ms) => new Date(ms).toISOString();
const SECRET = "SECRET-PROMPT-AND-TOOL-BODY-MUST-NEVER-PERSIST";

function fixture(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "tt-ag-sessions-"));
  t.after(() => {
    fs.rmSync(home, { recursive: true, force: true });
  });
  return home;
}

function encodeVarint(val) {
  const bytes = [];
  let n = val;
  while (n >= 0x80) {
    bytes.push((n & 0x7f) | 0x80);
    n = Math.floor(n / 128);
  }
  bytes.push(n & 0x7f);
  return Buffer.from(bytes);
}

function encodeLd(field, buf) {
  const payload = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
  return Buffer.concat([encodeVarint((field << 3) | 2), encodeVarint(payload.length), payload]);
}

function encodeVi(field, val) {
  return Buffer.concat([encodeVarint(field << 3), encodeVarint(val)]);
}

function buildGenProto({
  model,
  contextTokens,
  lastStepIndex,
  modelEnum,
  uncachedInput,
  cachedInput,
  outputTokens,
  textOutput,
  reasoningOutput,
}) {
  const parts = [];
  if (model) parts.push(encodeLd(19, model));
  if (Number.isFinite(contextTokens)) {
    parts.push(encodeLd(9, encodeLd(10, encodeVi(1, contextTokens))));
  }
  if (
    Number.isFinite(modelEnum) ||
    Number.isFinite(uncachedInput) ||
    Number.isFinite(cachedInput) ||
    Number.isFinite(outputTokens) ||
    Number.isFinite(textOutput) ||
    Number.isFinite(reasoningOutput)
  ) {
    const f4 = [];
    if (Number.isFinite(modelEnum)) f4.push(encodeVi(1, modelEnum));
    if (Number.isFinite(uncachedInput)) f4.push(encodeVi(2, uncachedInput));
    if (Number.isFinite(outputTokens)) f4.push(encodeVi(3, outputTokens));
    if (Number.isFinite(cachedInput)) f4.push(encodeVi(5, cachedInput));
    if (Number.isFinite(textOutput)) f4.push(encodeVi(10, textOutput));
    if (Number.isFinite(reasoningOutput)) f4.push(encodeVi(9, reasoningOutput));
    parts.push(encodeLd(4, Buffer.concat(f4)));
  }
  if (lastStepIndex != null) {
    parts.push(encodeLd(20, Buffer.concat([
      encodeLd(1, "last_step_index"),
      encodeLd(2, String(lastStepIndex)),
    ])));
  }
  return encodeLd(1, Buffer.concat(parts));
}

function writeTranscript(rootDir, convId, records) {
  const transcriptPath = path.join(rootDir, "brain", convId, ".system_generated", "logs", "transcript.jsonl");
  fs.mkdirSync(path.dirname(transcriptPath), { recursive: true });
  fs.writeFileSync(transcriptPath, `${records.map(JSON.stringify).join("\n")}\n`);
  return transcriptPath;
}

function writeConversationDb(rootDir, convId, protos) {
  const dbPath = path.join(rootDir, "conversations", `${convId}.db`);
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec("CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB);");
  const insert = db.prepare("INSERT INTO gen_metadata (idx, data) VALUES (?, ?);");
  protos.forEach((proto, idx) => insert.run(idx, proto));
  db.close();
  return dbPath;
}

function writeSummariesDb(rootDir, rows) {
  const dbPath = path.join(rootDir, "conversation_summaries.db");
  fs.mkdirSync(rootDir, { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec(`
    CREATE TABLE IF NOT EXISTS conversation_summaries (
      conversation_id TEXT PRIMARY KEY,
      title TEXT NOT NULL DEFAULT '',
      workspace_uris TEXT NOT NULL DEFAULT '',
      parent_conversation_id TEXT NOT NULL DEFAULT '',
      agent_name TEXT NOT NULL DEFAULT ''
    );
  `);
  const upsert = db.prepare(`
    INSERT INTO conversation_summaries (conversation_id, title, workspace_uris, parent_conversation_id, agent_name)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(conversation_id) DO UPDATE SET
      title = excluded.title,
      workspace_uris = excluded.workspace_uris,
      parent_conversation_id = excluded.parent_conversation_id,
      agent_name = excluded.agent_name;
  `);
  for (const row of rows) {
    upsert.run(
      row.conversation_id,
      row.title || "",
      row.workspace_uris || "",
      row.parent_conversation_id || "",
      row.agent_name || "",
    );
  }
  db.close();
  return dbPath;
}

sqliteTest("antigravity SQLite sessions match hourly rollout tokens, track models/edits/retries, and expose null resume", async (t) => {
  const home = fixture(t);
  const rootDir = path.join(home, ".gemini", "antigravity");
  const convId = "11111111-1111-4111-8111-111111111111";

  const transcriptPath = writeTranscript(rootDir, convId, [
    { step_index: 0, type: "USER_INPUT", status: "DONE", created_at: iso(T0), content: SECRET },
    {
      step_index: 1,
      type: "PLANNER_RESPONSE",
      status: "DONE",
      created_at: iso(T0 + 20_000),
      tool_calls: [{ name: "edit_file", arguments: { path: SECRET } }, { name: "grep_search" }],
    },
    { step_index: 2, type: "USER_INPUT", status: "DONE", created_at: iso(T0 + 70_000), content: SECRET },
    {
      step_index: 3,
      type: "PLANNER_RESPONSE",
      status: "ERROR",
      error: { message: SECRET },
      created_at: iso(T0 + 80_000),
      model: "gemini-4-neon-medium",
    },
  ]);

  writeConversationDb(rootDir, convId, [
    buildGenProto({
      model: "gemini-3.8-flash",
      contextTokens: 12_000,
      lastStepIndex: 0,
      modelEnum: 1000,
      uncachedInput: 500,
      cachedInput: 3000,
      outputTokens: 250,
      textOutput: 150,
      reasoningOutput: 100,
    }),
    buildGenProto({
      model: "claude-opus-4-6-thinking",
      contextTokens: 22_500,
      lastStepIndex: 2,
      modelEnum: 0,
      uncachedInput: 800,
      cachedInput: 9000,
      outputTokens: 120,
      textOutput: 80,
      reasoningOutput: 40,
    }),
  ]);

  const row = await scanAntigravitySession(transcriptPath);
  const speed = summarizeGenerationSpeed([row]);
  assert.ok(speed.rows.length);
  assert.ok(speed.rows.every((r) => r.kind === "unknown" && r.tokens_per_second === null));
  assert.equal(row.source, "antigravity");
  assert.equal(row.session_id, convId);
  assert.equal(row.project_key, "antigravity");
  assert.equal(row.model, "mixed");
  assert.equal(row.usage_precision, "reported");
  assert.equal(row.turns, 2);
  assert.equal(row.edit_turns, 1);
  assert.equal(row.retry_turns, 1);
  assert.equal(row.tool_calls, 2);
  assert.equal(row.error_count, 1);
  assert.equal(row.model_calls, 2);
  assert.equal(row.context_tokens_used, 22_500);
  assert.equal(row.active_ms, 80_000);
  assert.equal(resumeCommandFor("antigravity", convId), null);

  assert.deepEqual(row.tokens, {
    input_tokens: 1300,
    cached_input_tokens: 12000,
    cache_creation_input_tokens: 0,
    output_tokens: 230,
    reasoning_output_tokens: 140,
    total_tokens: 13670,
  });
  assert.equal(row.usage_buckets.length, 2);
  assert.equal(row.model_usage[0].model, "claude-opus-4-6");
  assert.equal(row.model_usage[1].model, "gemini-3.8-flash");
  assert.equal(row.model_usage[1].edit_turns, 1);

  // Verify exact parity with the hourly usage reader in rollout.js.
  const cursors = {};
  await parseAntigravityIncremental({
    sessionFiles: [transcriptPath],
    cursors,
    queuePath: path.join(home, "queue.jsonl"),
  });
  let ledgerTotal = 0;
  for (const bucket of Object.values(cursors.hourly.buckets)) {
    ledgerTotal += bucket.totals.total_tokens;
  }
  assert.equal(row.tokens.total_tokens, ledgerTotal);
});

test("antigravity inline transcript tokens treat input_tokens as uncached without subtracting cache_read", async (t) => {
  const home = fixture(t);
  const rootDir = path.join(home, ".gemini", "antigravity");
  const convId = "22222222-2222-4222-8222-222222222222";

  const transcriptPath = writeTranscript(rootDir, convId, [
    { step_index: 0, type: "USER_INPUT", status: "DONE", created_at: iso(T0), content: "first prompt" },
    {
      step_index: 1,
      type: "PLANNER_RESPONSE",
      status: "DONE",
      created_at: iso(T0 + 5_000),
      model: "gemini-4-neon-medium",
      input_tokens: 18356,
      cache_read_tokens: 0,
      output_tokens: 200,
      tool_calls: [{ name: "write_file" }],
    },
    {
      step_index: 2,
      type: "PLANNER_RESPONSE",
      status: "DONE",
      created_at: iso(T0 + 10_000),
      model: "gemini-4-neon-medium",
      input_tokens: 3995,
      cache_read_tokens: 18357,
      cache_creation_tokens: 100,
      reasoning_tokens: 50,
      output_tokens: 300,
    },
  ]);

  const row = await scanAntigravitySession(transcriptPath);
  assert.equal(row.usage_precision, "reported");
  assert.equal(row.model, "gemini-4-neon");
  assert.equal(row.edit_turns, 1);
  assert.equal(row.context_tokens_used, 22452);
  assert.deepEqual(row.tokens, {
    input_tokens: 22351,
    cached_input_tokens: 18357,
    cache_creation_input_tokens: 100,
    output_tokens: 450,
    reasoning_output_tokens: 50,
    total_tokens: 41308,
  });
});

test("antigravity estimation fallback uses settings.json and USER_SETTINGS_CHANGE switches cleanly", async (t) => {
  const home = fixture(t);
  const rootDir = path.join(home, ".gemini", "antigravity");
  const convId = "33333333-3333-4333-8333-333333333333";
  fs.mkdirSync(rootDir, { recursive: true });
  fs.writeFileSync(path.join(rootDir, "settings.json"), JSON.stringify({ model: "Gemini 3.8 Flash" }));

  const transcriptPath = writeTranscript(rootDir, convId, [
    { step_index: 0, type: "USER_INPUT", status: "DONE", created_at: iso(T0), content: "Hello Antigravity" },
    { step_index: 1, type: "PLANNER_RESPONSE", status: "DONE", created_at: iso(T0 + 5_000), content: "First reply", thinking: "Think" },
    {
      step_index: 2,
      type: "USER_SETTINGS_CHANGE",
      status: "DONE",
      created_at: iso(T0 + 6_000),
      content: "User changed setting `Model Selection` from `Gemini 3.8 Flash` to Claude Opus 4.6 (Thinking).",
    },
    { step_index: 3, type: "PLANNER_RESPONSE", status: "DONE", created_at: iso(T0 + 10_000), content: "Second reply" },
  ]);

  const row = await scanAntigravitySession(transcriptPath);
  assert.equal(row.usage_precision, "estimated");
  assert.equal(row.model, "mixed");
  assert.equal(row.turns, 1);
  assert.equal(row.model_calls, 2);
  assert.ok(row.tokens.total_tokens > 0);
  assert.deepEqual(row.model_usage.map((m) => m.model).sort(), ["claude-opus-4.6", "gemini-3.8-flash"]);
});

sqliteTest("conversation_summaries enriches titles, decodes workspace URIs, links subagents without double counting, and enforces privacy", async (t) => {
  const home = fixture(t);
  const rootDir = path.join(home, ".gemini", "antigravity");
  const parentId = "44444444-4444-4444-8444-444444444444";
  const childId = "55555555-5555-4555-8555-555555555555";
  const noWsId = "66666666-6666-4666-8666-666666666666";

  writeTranscript(rootDir, parentId, [
    { step_index: 0, type: "USER_INPUT", created_at: iso(T0), content: SECRET },
    {
      step_index: 1,
      type: "PLANNER_RESPONSE",
      created_at: iso(T0 + 10_000),
      model: "gemini-3.8-flash",
      input_tokens: 1000,
      output_tokens: 200,
      content: SECRET,
      thinking: SECRET,
      tool_calls: [{ name: "invoke_subagent", arguments: { prompt: SECRET } }],
    },
  ]);
  writeTranscript(rootDir, childId, [
    { step_index: 0, type: "USER_INPUT", created_at: iso(T0 + 12_000), content: SECRET },
    {
      step_index: 1,
      type: "PLANNER_RESPONSE",
      created_at: iso(T0 + 20_000),
      model: "gemini-3.8-flash",
      input_tokens: 400,
      output_tokens: 100,
      tool_calls: [{ name: "replace_file_content", arguments: { target: SECRET } }],
    },
  ]);
  writeTranscript(rootDir, noWsId, [
    { step_index: 0, type: "USER_INPUT", created_at: iso(T0 + 30_000), content: "hi" },
    {
      step_index: 1,
      type: "PLANNER_RESPONSE",
      created_at: iso(T0 + 35_000),
      model: "gemini-3.8-flash",
      input_tokens: 300,
      output_tokens: 50,
    },
  ]);

  writeSummariesDb(rootDir, [
    {
      conversation_id: parentId,
      title: "TITLE-MUST-STAY-LOCAL",
      workspace_uris: '["file:///d%3A/gemini%20work/sth"]',
    },
    {
      conversation_id: childId,
      title: "",
      workspace_uris: "",
      parent_conversation_id: parentId,
      agent_name: "research",
    },
    {
      conversation_id: noWsId,
      title: "No workspace conversation",
      workspace_uris: "",
    },
  ]);

  const built = await buildSessionAnalytics({ home, force: true });
  const browser = listSessionsForBrowser(built);
  assert.equal(browser.session_count, 3);

  const parentRow = browser.sessions.find((r) => r.session_id === parentId);
  const childRow = browser.sessions.find((r) => r.session_id === childId);
  const noWsRow = browser.sessions.find((r) => r.session_id === noWsId);

  assert.equal(parentRow.title, "TITLE-MUST-STAY-LOCAL");
  assert.equal(parentRow.project_key, "sth");
  assert.ok(parentRow.project_ref && parentRow.project_ref.endsWith("sth"));
  assert.equal(parentRow.direct_subagent_count, 1);
  assert.equal(parentRow.own_total_tokens, 1200);
  assert.equal(parentRow.subagent_total_tokens, 500);
  assert.equal(parentRow.combined_total_tokens, 1700);
  assert.equal(parentRow.resume_command, null);

  assert.equal(childRow.thread_kind, "subagent");
  assert.equal(childRow.parent_session_hash, parentRow.session_hash);
  assert.equal(childRow.agent_nickname, "research");
  assert.equal(childRow.project_key, "sth");
  assert.equal(childRow.edit_turns, 1);

  // Without a workspace, use the variant label, never the internal "logs" directory.
  assert.equal(noWsRow.project_key, "antigravity");
  assert.equal(noWsRow.project_ref, null);

  // Privacy contract: local-only identity fields never leak to summaries or CSV.
  const summary = summarizeSessions(built);
  assert.equal(summary.subagents.length, 1);
  assert.equal(summary.subagents[0].name, "subagent");
  assert.equal(summary.subagents[0].attribution, "observed-child-session");
  assert.equal(summary.subagents[0].total_tokens, 500);

  const sidecarText = fs.readFileSync(resolveSessionSidecarPath(home), "utf8");
  assert.equal(sidecarText.includes(SECRET), false);
  const cloudAndCsv = `${JSON.stringify(summary)}\n${sessionsToCsv(summary.sessions)}\n${JSON.stringify(browser)}`;
  assert.equal(cloudAndCsv.includes(SECRET), false);
  const exportOnly = `${JSON.stringify(summary)}\n${sessionsToCsv(summary.sessions)}`;
  assert.equal(exportOnly.includes("TITLE-MUST-STAY-LOCAL"), false);
  assert.equal(exportOnly.includes(parentId), false);
  assert.equal(exportOnly.includes("gemini work"), false);
});

sqliteTest("antigravity cache ignores -shm reads, invalidates per conversation on summary edit, and fails closed on corrupt db", async (t) => {
  const home = fixture(t);
  const rootDir = path.join(home, ".gemini", "antigravity");
  const convA = "77777777-7777-4777-8777-777777777777";
  const convB = "88888888-8888-4888-8888-888888888888";

  const fileA = writeTranscript(rootDir, convA, [
    { step_index: 0, type: "USER_INPUT", created_at: iso(T0), content: "a" },
    { step_index: 1, type: "PLANNER_RESPONSE", created_at: iso(T0 + 5_000), model: "gemini-3.8-flash", input_tokens: 100, output_tokens: 20 },
  ]);
  const fileB = writeTranscript(rootDir, convB, [
    { step_index: 0, type: "USER_INPUT", created_at: iso(T0 + 60_000), content: "b" },
    { step_index: 1, type: "PLANNER_RESPONSE", created_at: iso(T0 + 65_000), model: "gemini-3.8-flash", input_tokens: 200, output_tokens: 30 },
  ]);
  const dbPathA = writeConversationDb(rootDir, convA, [
    buildGenProto({ model: "gemini-3.8-flash", lastStepIndex: 0, uncachedInput: 100, textOutput: 20 }),
  ]);
  const summariesDb = writeSummariesDb(rootDir, [
    { conversation_id: convA, title: "Title A" },
    { conversation_id: convB, title: "Title B" },
  ]);

  // `-shm` sidecar files must never appear in dependencies or invalidate cache keys.
  const deps = antigravitySessionDependencies([fileA]);
  assert.equal(deps.some((d) => d.endsWith("-shm")), false);

  await buildSessionAnalytics({ home, force: true });
  const metaPath = `${resolveSessionSidecarPath(home)}.meta.json`;
  const firstMeta = JSON.parse(fs.readFileSync(metaPath, "utf8"));

  // Creating/mutating `-shm` on SQLite open must leave both stat keys and sidecar signature identical.
  fs.writeFileSync(`${dbPathA}-shm`, "shm-touch-1");
  fs.writeFileSync(`${summariesDb}-shm`, "shm-touch-2");
  await buildSessionAnalytics({ home, recheck: true });
  const secondMeta = JSON.parse(fs.readFileSync(metaPath, "utf8"));
  assert.equal(secondMeta.generated_at, firstMeta.generated_at);

  const keyABefore = analyticsEntryStatKey("antigravity", fileA);
  const keyBBefore = analyticsEntryStatKey("antigravity", fileB);

  // Rename only convB in conversation_summaries.db: convA's stat key stays identical!
  const later = new Date(Date.now() + 5000);
  writeSummariesDb(rootDir, [
    { conversation_id: convA, title: "Title A" },
    { conversation_id: convB, title: "Title B Updated" },
  ]);
  fs.utimesSync(summariesDb, later, later);

  const keyAAfter = analyticsEntryStatKey("antigravity", fileA);
  const keyBAfter = analyticsEntryStatKey("antigravity", fileB);
  assert.equal(keyAAfter, keyABefore);
  // Titles now invalidate only shared metadata, never the source transcript.
  assert.equal(keyBAfter, keyBBefore);

  const updated = await buildSessionAnalytics({ home, recheck: true });
  assert.equal(updated.find((r) => r.session_id === convA).title, "Title A");
  assert.equal(updated.find((r) => r.session_id === convB).title, "Title B Updated");

  // Replacing convA's SQLite DB with unreadable corrupt bytes must fail closed:
  // keep previous row from sidecar, set skippedFiles, write `.antigravity-incomplete`.
  fs.writeFileSync(dbPathA, "not-a-sqlite-database");
  fs.utimesSync(dbPathA, later, later);
  const incompleteMarker = `${metaPath}.antigravity-incomplete`;
  const duringLock = await buildSessionAnalytics({ home, recheck: true });
  assert.equal(duringLock.skippedFiles, 1);
  assert.equal(fs.existsSync(incompleteMarker), true);
  assert.equal(duringLock.find((r) => r.session_id === convA).tokens.total_tokens, 120);

  // Recover DB -> next recheck succeeds and clears incomplete marker.
  fs.rmSync(dbPathA, { force: true });
  writeConversationDb(rootDir, convA, [
    buildGenProto({ model: "gemini-3.8-flash", lastStepIndex: 0, uncachedInput: 150, textOutput: 25 }),
  ]);
  fs.utimesSync(dbPathA, new Date(later.getTime() + 5000), new Date(later.getTime() + 5000));
  const recovered = await buildSessionAnalytics({ home, recheck: true });
  assert.equal(recovered.skippedFiles, 0);
  assert.equal(fs.existsSync(incompleteMarker), false);
  assert.equal(recovered.find((r) => r.session_id === convA).tokens.total_tokens, 175);
});

test("isolated home ignores machine overrides and T3 Code antigravity-acp roots are discovered", async (t) => {
  const home = fixture(t);
  const external = fixture(t);
  const convExternal = "99999999-9999-4999-8999-999999999999";
  const convT3 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

  writeTranscript(path.join(external, "custom-agy"), convExternal, [
    { step_index: 0, type: "USER_INPUT", created_at: iso(T0), content: "ext" },
    { step_index: 1, type: "PLANNER_RESPONSE", created_at: iso(T0 + 5_000), model: "gemini-3.8-flash", input_tokens: 10, output_tokens: 5 },
  ]);

  const t3Transcript = writeTranscript(
    path.join(home, ".t3", "userdata", "providers", "antigravity", "profile-1", "antigravity-acp"),
    convT3,
    [
      { step_index: 0, type: "USER_INPUT", created_at: iso(T0), content: "t3" },
      { step_index: 1, type: "PLANNER_RESPONSE", created_at: iso(T0 + 5_000), model: "gemini-3.8-flash", input_tokens: 50, output_tokens: 10 },
    ],
  );

  // Fixture home must ignore env overrides targeting a different homedir.
  const isolated = await discoverAntigravitySessionFiles({
    home,
    env: {
      GEMINI_HOME: path.join(external, ".gemini"),
      TOKENTRACKER_ANTIGRAVITY_HOME: path.join(external, "custom-agy"),
      TOKENTRACKER_T3_HOME: path.join(external, ".t3"),
    },
    deps: { homedir: () => external, probeWsl: false, platform: "darwin" },
  });
  assert.deepEqual(isolated, [t3Transcript]);

  // Also works through discoverSessionFiles + scanAntigravitySessions.
  const allDiscovered = await discoverSessionFiles(home, {}, { homedir: () => home, probeWsl: false });
  assert.deepEqual(allDiscovered.antigravity, [t3Transcript]);
  const scanned = await scanAntigravitySessions(allDiscovered.antigravity);
  assert.equal(scanned.length, 1);
  assert.equal(scanned[0].session_id, convT3);
});
