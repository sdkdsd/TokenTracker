"use strict";
const assert = require("node:assert/strict");
const test = require("node:test");
const { localSyncWarnings } = require("../src/lib/local-api");

test("sync notices keep only known codes, even before the last 4 KB of output", () => {
  const logs = [
    "Qoder (new) sync: 1 session path could not be read (EPERM); kept previously recorded usage instead of treating it as deleted.",
    "Qoder CN (new) sync: 4 session paths could not be read (EACCES); kept previously recorded usage instead of treating it as deleted.",
    "Cursor sync: failed to export usage at /private/path",
    "x".repeat(5000),
  ].join("\r\n");
  assert.deepEqual(localSyncWarnings(logs), ["qoder_unreadable", "cursor_export_failed"]);
  assert.deepEqual(localSyncWarnings(logs.split("\r\n")[1]), ["qoder_unreadable"]);
});

test("an empty scan or a different provider failure never blames the Cursor CSV or Qoder", () => {
  assert.deepEqual(localSyncWarnings(""), []);
  assert.deepEqual(localSyncWarnings("Cursor Grok Bot sync: billing unavailable"), []);
  assert.deepEqual(localSyncWarnings("Unrelated: Qoder (new) sync: token error"), []);
});

test("a tray scan can warn a later dashboard without exposing stderr. A skipped scan preserves the warning", async t => {
  const fs = require("node:fs");
  const path = require("node:path");
  const { EventEmitter } = require("node:events");
  const { Readable } = require("node:stream");
  const tmp = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "tt-warn-"));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const queuePath = path.join(tmp, "queue.jsonl");
  fs.writeFileSync(queuePath, "");
  const logs = [
    "Qoder (new) sync: 1 session path could not be read (EPERM)\nCursor sync: /fixture/private",
    "Sync skipped: lock_busy\n", "",
  ];
  const apiPath = require.resolve("../src/lib/local-api");
  const original = require.cache[apiPath];
  delete require.cache[apiPath];
  const fakeSpawn = t.mock.method(require("node:child_process"), "spawn", () => {
    const child = Object.assign(new EventEmitter(), { stderr: new EventEmitter() });
    queueMicrotask(() => {
      child.stderr.emit("data", Buffer.from(logs.shift()));
      child.emit("close", 0);
    });
    return child;
  });
  const handle = require(apiPath).createLocalApiHandler({ queuePath });
  fakeSpawn.mock.restore();
  require.cache[apiPath] = original;
  async function call(endpoint, auth) {
    const url = new URL("http://127.0.0.1" + endpoint);
    const req = Object.assign(Readable.from(auth ? [Buffer.from('{"auto":true,"background":true}')] : []),
      { method: auth ? "POST" : "GET", headers: auth ? { "x-tokentracker-local-auth": auth } : {} });
    let payload;
    const res = { writeHead(status) { assert.equal(status, 200); }, setHeader() {},
      end(body) { payload = JSON.parse(body.toString()); } };
    assert.equal(await handle(req, res, url), true);
    return payload;
  }
  const { token } = await call("/api/local-auth");
  const sync = () => call("/functions/tokentracker-local-sync", token);
  const summary = () => call("/functions/tokentracker-usage-summary?from=2026-12-01&to=2026-12-01&tz=UTC");
  const warnings = ["qoder_unreadable", "cursor_export_failed"];
  assert.deepEqual(await sync(), { ok: true, code: 0, sync_warnings: warnings });
  assert.deepEqual((await summary()).sync_warnings, warnings);
  assert.equal((await sync()).sync_skipped, true);
  assert.deepEqual((await summary()).sync_warnings, warnings);
  assert.deepEqual(await sync(), { ok: true, code: 0 });
  assert.equal((await summary()).sync_warnings, undefined);
});
