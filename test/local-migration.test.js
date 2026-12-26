"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hook-bridge-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const base = path.join(dir, ".tokentracker");
  const notify = path.join(base, "bin", "notify.cjs");
  const file = path.join(base, "tracker", "app", "bin", "tracker.js");
  const legacy = 'const trackerBinPath = ' + JSON.stringify(file) + ';\n' +
    "// tokentracker --from-notify\nspawnDetached([process.execPath, trackerBinPath, ...syncArgs]);\n";
  fs.mkdirSync(path.dirname(notify), { recursive: true });
  const run = (script, ...args) => spawnSync(process.execPath, [script, ...args], {
    env: { ...process.env, HOME: dir, USERPROFILE: dir }, timeout: 30000, encoding: "utf8"
  });
  const migrate = (...args) => run(path.resolve(__dirname, "../bin/tracker.js"), "migrate-hooks", ...args);
  return { file, legacy, notify, run, migrate };
}

test("preview, apply, rerun and local sync through a legacy notification launcher", t => {
  const { file, legacy, notify, run, migrate } = fixture(t);
  assert.match(migrate("--apply").stdout, /No change/);
  fs.writeFileSync(notify, legacy);
  assert.match(migrate().stdout, /Preview only/);
  assert.ok(!fs.existsSync(file));
  assert.equal(migrate("--apply").status, 0);
  assert.equal(fs.readFileSync(notify, "utf8"), legacy);
  assert.doesNotMatch(fs.readFileSync(file, "utf8"), /npx|https?:/);
  assert.match(migrate("--apply").stdout, /already installed/);
  assert.equal(run(file, "login").status, 2);
  assert.equal(run(file, "sync", "--auto", "--from-notify", "--source", "codex").status, 0);
});

test("a foreign launcher or notifier is never overwritten", t => {
  const { file, notify, migrate } = fixture(t);
  fs.writeFileSync(notify, "// custom");
  assert.equal(migrate("--apply").status, 1);
  assert.ok(!fs.existsSync(file));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, "custom");
  assert.equal(migrate("--apply").status, 1);
  assert.equal(fs.readFileSync(file, "utf8"), "custom");
});

test("offline snapshot identities retain old IDs and use a random UUID for a fresh profile", t => {
  const { getOrCreateMachineId } = require("../src/lib/machine-id");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tt-id-"));
  t.after(() => fs.rmSync(dir, {recursive:true, force:true}));
  const queue = path.join(dir, ".tokentracker/tracker/queue.jsonl");
  const old = path.join(dir, ".config/tokentracker/machine-id");
  const config = path.join(path.dirname(queue), "config.json");
  const id = getOrCreateMachineId(queue);
  assert.match(id, /^[a-f0-9-]{36}$/);
  assert.equal(getOrCreateMachineId(queue), id);
  assert.ok(!fs.existsSync(old));
  fs.mkdirSync(path.dirname(old), {recursive:true});
  fs.writeFileSync(old, "old-machine\n");
  assert.equal(getOrCreateMachineId(queue), id);
  fs.writeFileSync(config, '{"keep":true}');
  assert.equal(getOrCreateMachineId(queue), "old-machine");
  assert.deepEqual(JSON.parse(fs.readFileSync(config)), { keep:true, machineId:"old-machine" });
  fs.writeFileSync(config, "{");
  assert.equal(getOrCreateMachineId(queue), null);
  assert.equal(fs.readFileSync(config, "utf8"), "{");
  assert.equal(fs.readFileSync(old, "utf8"), "old-machine\n");
});
