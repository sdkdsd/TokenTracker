"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { cmdSync } = require("../src/commands/sync");
const { withHome } = require("./helpers/with-home");

test("Cline discovery failure preserves sync state and deleted files are pruned", async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "cline-sync-"));
  const restoreHome = withHome(home);
  const previousDir = process.env.TOKENTRACKER_CLINE_SESSIONS_DIR;
  const sessionsDir = path.join(home, "sessions");
  process.env.TOKENTRACKER_CLINE_SESSIONS_DIR = sessionsDir;
  try {
    const sessionDir = path.join(sessionsDir, "fixture");
    fs.mkdirSync(sessionDir, { recursive: true });
    const filePath = path.join(sessionDir, "fixture.messages.json");
    const transcript = JSON.stringify({ messages: [{
      id: "turn", role: "assistant", ts: Date.now(), metrics: { inputTokens: 100 },
    }] });
    fs.writeFileSync(filePath, transcript);
    const args = ["--auto", "--from-notify", "--source=cline"];
    await cmdSync(args);
    const trackerDir = path.join(home, ".tokentracker", "tracker");
    const cursorPath = path.join(trackerDir, "cursors.json");
    const readCursor = () => JSON.parse(fs.readFileSync(cursorPath, "utf8"));
    const before = readCursor();
    const queueBefore = fs.readFileSync(path.join(trackerDir, "queue.jsonl"), "utf8");
    for (const target of [sessionsDir, sessionDir]) {
      for (const code of ["ENOENT", "ENOTDIR", "EACCES", "EPERM", "EIO"]) {
        const readDir = fs.readdirSync;
        const stat = fs.statSync;
        const failure = Object.assign(new Error("synthetic read failure"), { code });
        t.mock.method(fs, "readdirSync", (dir, ...options) => {
          if (dir === target) throw failure;
          return readDir(dir, ...options);
        });
        t.mock.method(fs, "statSync", (file, ...options) => {
          if (file === filePath) throw failure;
          return stat(file, ...options);
        });
        await cmdSync(args);
        assert.deepEqual(readCursor().cline.messageTotalsByFile, before.cline.messageTotalsByFile);
        assert.deepEqual(readCursor().cline.fileOffsets, before.cline.fileOffsets);
        assert.deepEqual(readCursor().hourly.buckets, before.hourly.buckets);
        assert.deepEqual(readCursor().hourly.groupQueued, before.hourly.groupQueued);
        assert.equal(fs.readFileSync(path.join(trackerDir, "queue.jsonl"), "utf8"), queueBefore);
        t.mock.restoreAll();
        await cmdSync(args);
        assert.equal(fs.readFileSync(path.join(trackerDir, "queue.jsonl"), "utf8"), queueBefore);
      }
    }

    // A missing sessions root is an incomplete scan, so its ledger must survive
    // until the root is readable again.
    fs.rmSync(sessionsDir, { recursive: true, force: true });
    await cmdSync(args);
    assert.deepEqual(readCursor().cline.messageTotalsByFile, before.cline.messageTotalsByFile);
    assert.deepEqual(readCursor().cline.fileOffsets, before.cline.fileOffsets);
    assert.equal(fs.readFileSync(path.join(trackerDir, "queue.jsonl"), "utf8"), queueBefore);

    fs.mkdirSync(sessionDir, { recursive: true });
    fs.writeFileSync(filePath, transcript);
    await cmdSync(args);
    assert.equal(fs.readFileSync(path.join(trackerDir, "queue.jsonl"), "utf8"), queueBefore);

    fs.unlinkSync(filePath);
    await cmdSync(args);
    assert.deepEqual(readCursor().cline.fileOffsets, {});
    assert.deepEqual(readCursor().cline.messageTotalsByFile, {});
  } finally {
    t.mock.restoreAll();
    restoreHome();
    if (previousDir === undefined) delete process.env.TOKENTRACKER_CLINE_SESSIONS_DIR;
    else process.env.TOKENTRACKER_CLINE_SESSIONS_DIR = previousDir;
    fs.rmSync(home, { recursive: true, force: true });
  }
});
