"use strict";

const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const test = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");

test("documented seventh adapter works at the CLI, survives restart and unloads without changing usage", t => {
  const root = path.resolve(__dirname, "..");
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "tt-extension-"));
  t.after(() => fs.rmSync(home, { recursive:true, force:true }));
  const env = { ...process.env, HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home,
    TOKENTRACKER_WSL_MODE: "native-only" };
  const docs = fs.readFileSync(path.join(root, "docs/SESSIONS.md"), "utf8");
  // Run the documented, reviewed example as a separate fixture module.
  const [moduleCode, example] = ["js", "json"].map(lang =>
    docs.split("\x60\x60\x60" + lang + "\n")[1].split("\x60\x60\x60")[0]);
  const fixture = JSON.parse(example);
  const sample = path.join(home, "sample.example");
  fs.writeFileSync(sample, JSON.stringify(fixture));
  const script = path.join(home, "example.cjs");
  fs.writeFileSync(script, moduleCode);
  // As in extensions.js, populate the array before constructing the registry.
  // --require keeps the checkout immutable and is used only in this child.
  const preload = path.join(home, "register.cjs");
  const ext = path.join(root, "src/lib/session-adapters/extensions.js");
  fs.writeFileSync(preload, "require(" + JSON.stringify(ext) + ").push(require('./example.cjs'));\n");
  const tracker = path.join(home, ".tokentracker", "tracker");
  const queue = path.join(tracker, "queue.jsonl");
  const original = JSON.stringify({ source:"pi", model:"x", total_tokens:99 }) + "\n";
  fs.mkdirSync(tracker, { recursive:true });
  fs.writeFileSync(queue, original);
  const run = active => JSON.parse(execFileSync(process.execPath,
    [...(active ? ["--require", preload] : []), path.join(root, "bin/tracker.js"), "sessions", "--format", "json"],
    { cwd:root, env, encoding:"utf8", timeout:30000, windowsHide:true }));
  assert.equal(run(false).session_count, 0);
  for (let i = 0; i < 2; i++) {
    const result = run(true);
    assert.equal(result.session_count, 1);
    assert.equal(result.sessions[0].source, "example");
  }
  assert.equal(run(false).session_count, 0);
  assert.equal(fs.readFileSync(queue, "utf8"), original);
  assert.deepEqual(JSON.parse(fs.readFileSync(sample)), fixture);
});
