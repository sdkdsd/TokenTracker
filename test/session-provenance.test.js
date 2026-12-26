"use strict";
const assert = require("node:assert/strict");
const test = require("node:test");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createBackendResolver, captureClaudeBackend } = require("../src/lib/claude-backend");

test("batched session provenance honors the first durable sync decision across a concurrent hook", (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "tt-provenance-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const file = path.join(home, "session.jsonl");
  fs.writeFileSync(file, "");
  const observe = (event) => captureClaudeBackend(home, {
    hook_event_name: event, session_id: "s", transcript_path: file,
  }, { ANTHROPIC_BASE_URL: "https://fixture.invalid/private-field" });
  observe("SessionStart");
  const user = JSON.stringify({ type: "user", message: { content: "fixture" } }) + "\n";
  const request = { type: "assistant", sessionId: "s", uuid: "a", message: { id: "a" } };
  fs.appendFileSync(file, user + JSON.stringify(request) + "\n");
  const end = fs.statSync(file).size;
  const reader = createBackendResolver(file, home);
  let observed;
  reader.stage(request, user.length, end, (identity) => { observed = identity; });
  assert.equal(observed, undefined);
  observe("Stop");
  const committed = createBackendResolver(file, home)(request, user.length, end);
  assert.equal(committed.backend, "custom");
  reader.flush();
  assert.deepEqual(observed, committed);
  assert.equal(observed.backend_origin, "https://fixture.invalid");
});
