"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { once } = require("node:events");
const { createServer } = require("../src/commands/serve");
const { run } = require("../src/cli");
const root = path.resolve(__dirname, "..");

test("removed pages, original APIs and former CLI commands do not resolve", async t => {
  const server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const origin = "http://127.0.0.1:" + server.address().port;
  async function status(url, expected, options) {
    const response = await fetch(origin + url, { redirect:"manual", ...options });
    await response.text();
    assert.equal(response.status, expected, url);
  }
  const { token } = await (await fetch(origin + "/api/local-auth")).json();
  const headers = { "X-Tokentracker-Local-Auth": token };
  const removed = [
    "/api/runtime-config.js", "/api/pets/import", "/api/auth-bridge/verifier", "/api/auth/refresh",
    "/api/auth/logout", "/api/auth/login", "/api/avatar-proxy", "/proxy/ipcheck", "/proxy/ipcheck/json",
    ...["cloud-session", "cloud-usage-reset", "wrapped", "user-status", "cursor-connection", "provider-key",
      "cloud-sync-pref", "proxy-config", "proxy-test", "telemetry-pref", "machine-id", "pets", "subscription-manager",
      "skills", "achievements", "usage-limits", "leaderboard", "ip-check", "status", "billing", "widget",
      "quota", "sync", "ingest", "update", "pro"].map(name => "/functions/tokentracker-" + name),
  ];
  for (const route of removed) {
    await status(route, 404);
    await status(route, 404, { method:"POST", headers, body:"{}" });
  }
  for (const name of ["login", "cloud", "account", "pets", "pet.html", "quota.html", "pricing", "auth/callback",
    "public", "leaderboard", "wrapped", "skills", "achievements", "widgets", "status", "ip", "subscription",
    "billing", "ranking", "install", "api-key", "about", "settings/account"]) await status("/" + name, 404);
  for (const command of ["init", "connect", "login", "logout", "status", "upload", "update", "notify",
    "doctor", "leaderboard", "proxy", "pet", "skills", "uninstall"]) await assert.rejects(run([command]), /Unknown command/);
  await status("/api/local-auth", 403, { headers:{ Origin: "https://example.invalid" } });
  await status("/functions/tokentracker-local-sync", 401, { method:"POST" });
  await status("/api/scan-roots", 401, { method:"POST" });
  await status("/api/local-usage", 401);
  await status("/api/scan-roots", 400, { method:"POST", headers, body:'{"codex":[null],"claude":[]}' });
});

test("production graph closes over the local CLI and contains only its required runtime dependency", () => {
  const visited = new Set();
  function visit(file) {
    if (visited.has(file) || !file.endsWith(".js")) return;
    visited.add(file);
    const source = fs.readFileSync(file, "utf8");
    for (const [, request] of source.matchAll(/require\(["'](\.[^"']+)["']\)/g)) {
      visit(require.resolve(path.resolve(path.dirname(file), request)));
    }
  }
  visit(path.join(root, "bin/tracker.js"));
  const src = path.join(root, "src");
  const orphan = fs.readdirSync(src, {recursive:true}).filter(file => file.endsWith(".js") && !visited.has(path.join(src, file)));
  assert.deepEqual(orphan, []);
  const manifest = require("../package.json");
  assert.equal(manifest.private, true);
  assert.deepEqual(Object.keys(manifest.dependencies), ["@journeyapps/wa-sqlite"]);
  assert.deepEqual(fs.readdirSync(path.join(src, "commands")).sort(),
    ["migrate-hooks.js", "serve.js", "sessions.js", "sync.js"]);
});
