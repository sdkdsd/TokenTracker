#!/usr/bin/env node
"use strict";

// Exercise the exact published service entry point. Only the generated profile
// is exposed to the child. Never invoke the desktop shell or the real profile.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { once } = require("node:events");
const { spawn, execFileSync } = require("node:child_process");
const { nodeVersion } = require("./verify-windows-package.cjs");

async function smoke(publish) {
  const windows = process.platform === "win32";
  const embedded = path.join(publish, "EmbeddedServer");
  const node = windows ? path.join(embedded, "node.exe") : process.execPath;
  const service = path.join(embedded, "tokentracker");
  const entry = path.join(service, "bin", "tracker.js");
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "tt-package-synthetic-"));
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    /^(PATH|SystemRoot|ComSpec|PATHEXT|WINDIR|PROCESSOR_ARCHITECTURE|NUMBER_OF_PROCESSORS|OS|SystemDrive)$/i.test(key)));
  Object.assign(env, {
    HOME: home, USERPROFILE: home, APPDATA: path.join(home, "AppData", "Roaming"),
    LOCALAPPDATA: path.join(home, "AppData", "Local"), TMPDIR: home, TMP: home, TEMP: home,
    NODE_ENV: "production", TZ: "UTC", GIT_CONFIG_NOSYSTEM: "1", TOKENTRACKER_WSL_MODE: "native-only",
    TOKENTRACKER_APP_SHELL: "windows", TOKENTRACKER_NATIVE_SYNC_OWNER: "windows-host"
  });
  const options = { cwd: path.dirname(entry), env, windowsHide: true };
  const day = new Date().toISOString().slice(0, 10);
  const dir = path.join(home, ".codex", "sessions", ...day.split("-"));
  let child;
  try {
    // Separate hours ensure that both active and archived buckets must survive.
    function writeSession(folder, hour, suffix, input, output) {
      fs.mkdirSync(folder, { recursive: true });
      const id = "00000000-0000-4000-b000-00000000000" + suffix;
      const timestamp = day + "T" + hour + ":00:00.000Z";
      const usage = { input_tokens: input, output_tokens: output, total_tokens: input + output };
      const text = [
        { type: "session_meta", payload: { id, originator: "codex_cli_rs" } },
        { type: "turn_context", payload: { model: "gpt-5" } },
        { type: "event_msg", payload: { type: "token_count",
          info: { last_token_usage: usage, total_token_usage: usage } } }
      ].map(row => JSON.stringify({ timestamp, ...row })).join("\n") + "\n";
      const log = path.join(folder, "rollout-" + day + "T" + hour + "-00-00-" + id + ".jsonl");
      fs.writeFileSync(log, text);
      return { log, text };
    }
    const fixtures = [
      writeSession(dir, "00", 1, 120, 30),
      writeSession(path.join(home, ".codex", "archived_sessions"), "01", 2, 60, 15)
    ];
    if (windows) assert.equal(execFileSync(node, ["-v"], options).toString().trim(), "v" + nodeVersion);

    const preview = execFileSync(node, [entry, "migrate-hooks"], { ...options, timeout: 15000 });
    assert.match(preview.toString(), /No change/);
    assert.ok(!fs.existsSync(path.join(home, ".tokentracker", "tracker", "app", "bin", "tracker.js")));

    // A direct synthetic query catches accidentally pruned JS/WASM files.
    execFileSync(node, ["-e", `
      const assert = require("node:assert/strict");
      const fs = require("node:fs");
      const path = require("node:path");
      const { DatabaseSync } = require("node:sqlite");
      const { withTraeSqlite } = require("./src/lib/trae-sqlite.js");
      const dbPath = path.join(process.env.HOME, "synthetic.db");
      const db = new DatabaseSync(dbPath);
      db.exec("CREATE TABLE sample(amount INTEGER); INSERT INTO sample VALUES(42)");
      db.close();
      const bytes = fs.readFileSync(dbPath);
      const snapshot = { byteLength: bytes.length,
        read: (out, offset) => bytes.copy(out, 0, offset, offset + out.length) };
      withTraeSqlite(snapshot, query => query("SELECT amount FROM sample"))
        .then(rows => assert.equal(rows[0].amount, 42))
        .catch(err => { console.error(err); process.exitCode = 1; });
    `], { ...options, cwd: service, timeout: 20000 });

    child = spawn(node, [entry, "serve", "--port", "0", "--no-sync", "--no-open"], options);
    let stderr = "";
    child.stderr.on("data", bytes => { stderr = (stderr + bytes).slice(-2048); });
    const origin = await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error("Service startup timed out.")), 30000);
      let output = "";
      child.once("error", error => { clearTimeout(timeout); reject(error); });
      child.once("exit", () => { clearTimeout(timeout); reject(new Error("Service exited. " + stderr)); });
      child.stdout.on("data", bytes => {
        output += bytes;
        const match = output.match(/http:\/\/127\.0\.0\.1:\d+(?=\s)/);
        if (match) { clearTimeout(timeout); resolve(match[0]); }
      });
    });
    const get = async (route, status = 200, init = {}) => {
      const response = await fetch(origin + route, { redirect: "error", signal: AbortSignal.timeout(45000), ...init });
      assert.equal(response.status, status, route);
      return response;
    };
    for (const route of ["/", "/?app=1", "/settings", "/sessions"]) {
      const page = await (await get(route)).text();
      assert.match(page, /<div[^>]+id="root"/);
    }
    for (const route of ["/login", "/cloud", "/pet.html", "/quota.html", "/functions/tokentracker-skills"]) {
      await (await get(route, 404)).text();
    }
    const { token } = await (await get("/api/local-auth")).json();
    assert.ok(token);
    const light = { auto: true, background: true, allLocalSources: true, nativeOnlyWsl: true };
    // Simulate the fresh-install path, then a timer tick and a manual rescan.
    for (const [index, body] of [{}, light, light, {}].entries()) {
      if (index === 1) fixtures.push(writeSession(path.join(home, ".codex", "archived_sessions"), "02", 3, 40, 10));
      const result = await (await get("/functions/tokentracker-local-sync", 200, {
        method: "POST", headers: { "content-type": "application/json", "x-tokentracker-local-auth": token },
        body: JSON.stringify(body)
      })).json();
      assert.equal(result.ok, true);
      const route = "/functions/tokentracker-usage-summary?from=" + day + "&to=" + day + "&tz=UTC&tz_offset_minutes=0";
      const { totals } = await (await get(route)).json();
      assert.equal(totals.total_tokens, index === 0 ? 225 : 275);
      assert.equal(totals.output_tokens, index === 0 ? 45 : 55);
    }
    if (process.argv.includes("--bridge")) {
      await require("./test-windows-bridge.cjs").checkBridge(origin, env);
    }
    for (const { log, text } of fixtures) assert.equal(fs.readFileSync(log, "utf8"), text);
    console.log("Package service passed. " + (windows ? "Bundled node.exe" : "Host Node " + process.version)
      + ", local pages, removed routes, SQLite WASM, fresh, timed and manual scans, incremental and stable active + archived usage and unchanged source.");
  } finally {
    if (child && child.exitCode === null && child.signalCode === null) {
      const exited = once(child, "exit");
      if (child.kill()) await exited;
    }
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 3 });
  }
}

if (require.main === module) {
  if (!process.argv[2]) throw new Error("Pass the path to the extracted Windows package.");
  smoke(path.resolve(process.argv[2])).catch(error => { console.error(error); process.exitCode = 1; });
}
