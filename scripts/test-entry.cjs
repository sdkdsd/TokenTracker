"use strict";

// Isolated smoke test through the same local HTTP server and SPA loaded by
// the Windows shell. All profiles and logs are generated for this test.
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { once } = require("node:events");
const { chromium } = require("playwright-core");
// Optional argument is the root of a previously verified, unpacked Windows ZIP.
const embedded = process.argv[2] ? path.resolve(process.argv[2], "EmbeddedServer") : null;
const root = embedded ? path.join(embedded, "tokentracker") : path.resolve(__dirname, "..");
const runtime = embedded && process.platform === "win32" ? path.join(embedded, "node.exe") : process.execPath;
const home = fs.mkdtempSync(path.join(os.tmpdir(), "tt-entry-"));
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
  /^(PATH|SystemRoot|ComSpec|PATHEXT|WINDIR|PROCESSOR_ARCHITECTURE|NUMBER_OF_PROCESSORS|OS|SystemDrive)$/i.test(key)));
Object.assign(env, {
  HOME: home, USERPROFILE: home, APPDATA: path.join(home, "AppData", "Roaming"),
  LOCALAPPDATA: path.join(home, "AppData", "Local"), TMPDIR: home, TMP: home, TEMP: home,
  NODE_ENV: "production", TZ: "UTC", GIT_CONFIG_NOSYSTEM: "1", TOKENTRACKER_WSL_MODE: "native-only",
  TOKENTRACKER_APP_SHELL: "windows", TOKENTRACKER_NATIVE_SYNC_OWNER: "windows-host"
});
const day = new Date().toISOString().slice(0, 10);
const time = n => new Date(Date.parse(day) + n * 1000).toISOString();
const yesterday = time(-3600).slice(0, 10);
const config = path.join(home, ".tokentracker/tracker/config.json");
const claude = "claude-sonnet-4-5";
const id = "33333333-3333-4333-a333-333333333333";
const canary = "synthetic-body-not-in-index";
const originals = new Map();
function write(file, lines) {
  const log = path.join(home, file);
  fs.mkdirSync(path.dirname(log), { recursive: true });
  const data = lines.map(x => JSON.stringify(x)).join("\n") + "\n";
  fs.writeFileSync(log, data);
  originals.set(log, data);
}
function fixture() {
  fs.mkdirSync(path.dirname(config), { recursive: true });
  fs.writeFileSync(config, JSON.stringify({ machineId:"local-machine-synthetic", legacy: { kept: true }, scanRoots: { other: ["preserve"] } }));
  const req = (i, start, end, output_tokens, model = claude) => [
    { type: "user", timestamp: time(start), uuid: "u" + i, sessionId: "desktop", message: { content: canary } },
    { type: "assistant", timestamp: time(end), sessionId: "desktop", uuid: "a" + i, parentUuid: "u" + i,
      message: { role: "assistant", model, id: "m" + i, stop_reason: "end_turn",
        usage: { input_tokens: 42000, cache_read_input_tokens: 99000, output_tokens } } }
  ];
  write(".claude/projects/C--desktop-project/desktop.jsonl", [
    ...req(0, -130, -120, 500), ...req(1, 10, 30, 400), ...req(2, 35, 40, 500),
    ...req(3, 52, 53, 10), req(4, 340, 440, 800, "untimed")[1]
  ]);
  const tokens = { input_tokens: 10000, cached_input_tokens: 9900, output_tokens: 400,
    reasoning_output_tokens: 200, total_tokens: 10400 };
  write(".codex/sessions/" + day.replaceAll("-", "/") + "/rollout-" + day + "T00-00-00-" + id + ".jsonl", [
    { type: "session_meta", timestamp: time(0), payload: { id, originator: "codex_desktop", cwd: "C:/fixture" } },
    { type: "turn_context", timestamp: time(7), payload: { model: "gpt-5.4", turn_id: "t" } },
    { type: "response_item", timestamp: time(12), payload: { type: "message", role: "assistant" } },
    { type: "event_msg", timestamp: time(12), payload: { type: "token_count", info: {
      last_token_usage: tokens, total_token_usage: tokens } } }
  ]);
  write(".prime/agent/sessions/session.jsonl", [
    { type: "session", id: "session-1", timestamp: time(40) },
    { type: "message", id: "synthetic", timestamp: time(40), message: { role: "assistant", provider: "anthropic",
      model: "claude-sonnet-4-6", timestamp: Date.parse(time(40)), usage: { input: 12, output: 8, totalTokens: 20 } } }
  ]);
}

function addRemainingSources() {
  const { DatabaseSync } = require("node:sqlite");
  const at = seconds => Date.parse(time(seconds));
  write(".workbuddy/projects/synthetic/session.jsonl", [
    { id: "wb1", type: "message", sessionId: "desktop-wb", timestamp: at(128),
      providerData: { messageId: "wb-msg", model: "auto", rawUsage: { prompt_tokens: 40, completion_tokens: 12 } },
      content: canary },
  ]);
  write("AppData/Local/Doubao/User Data/Default/.doubao/agent_mode/workspace/.sessions/db1/agents/main/system/trajectory.jsonl", [
    { role: "user", content: canary }, { role: "assistant", content: "synthetic reply" },
  ]);
  const dshId = "8f1c9d42-0000-4000-8000-000000000001";
  write(".dsh/sessions/--repo-harness-app--/" + dshId + "/session.v4.jsonl", [
    { type:"session", version:4, id:dshId, createdAt:at(1), cwd:"C:/repo/harness-app" },
    { type:"user/message", seq:2, time:at(2), data:{ role:"user", id:"ask", content:[{type:"text",text:canary}], source:{kind:"user"} } },
    { type:"step/start", time:at(3), data:{ turn:1,step:1 } },
    { type:"assistant/message", seq:3, time:at(13), data:{
      turn:1, step:1, stream:false, message:{ role:"assistant", id:"answer", content:[{type:"text",text:canary}],
        source:{ kind:"model", provider:"deepseek-official", model:"deepseek-v4-pro" } },
      usage:{ inputTokens:100, outputTokens:300, cacheReadTokens:0, cacheWriteTokens:0, reasoningTokens:0 } } }
  ]);
  write(".gemini/antigravity/brain/22222222-2222-4222-8222-222222222222/.system_generated/logs/transcript.jsonl", [
    { step_index:0, type:"USER_INPUT", status:"DONE", created_at:time(2), content:canary },
    { step_index:1, type:"PLANNER_RESPONSE", status:"DONE", created_at:time(7), model:"gemini-4-neon-medium",
      input_tokens:345, cache_read_tokens:0, output_tokens:240, tool_calls:[] }
  ]);
  function database(filename, insert) {
    const file = path.join(home, filename);
    fs.mkdirSync(path.dirname(file), { recursive:true });
    const db = new DatabaseSync(file);
    try {
      db.exec("CREATE TABLE session (id TEXT PRIMARY KEY, parent_id TEXT, title TEXT, directory TEXT, time_created INTEGER, time_updated INTEGER)");
      db.exec("CREATE TABLE message (id TEXT, session_id TEXT, time_created INTEGER, time_updated INTEGER, data TEXT)");
      db.prepare("INSERT INTO session VALUES (?,NULL,?,?,?,?)").run("ses_root", "Synthetic", "C:/demo", at(20), at(30));
      insert(db);
    } finally { db.close(); }
    originals.set(file, fs.readFileSync(file));
  }
  database(".local/share/opencode/opencode.db", db => {
    const insert = db.prepare("INSERT INTO message VALUES (?,?,?,?,?)");
    for (const role of ["user", "assistant"]) {
      const start = role === "user" ? at(19) : at(20);
      const end = role === "user" ? start : at(30);
      const data = { role, content:canary, time:{created:start, completed:end}, path:{cwd:"C:/demo"} };
      if (role === "assistant") Object.assign(data, { modelID:"opencode-test", providerID:"anthropic",
        tokens:{ input:100, output:350, reasoning:0, cache:{ read:30, write:5 } } });
      insert.run(role, "ses_root", start, end, JSON.stringify(data));
    }
  });
  database(".zcode/cli/db/db.sqlite", db => {
    db.exec("CREATE TABLE turn_usage (session_id TEXT, turn_id TEXT, model_retry_count INTEGER)");
    db.exec("CREATE TABLE tool_usage (id TEXT, session_id TEXT, turn_id TEXT, tool_name TEXT)");
    db.exec("CREATE TABLE model_usage (id TEXT, logical_request_id TEXT, attempt_index INTEGER, session_id TEXT," +
      "turn_id TEXT, query_source TEXT, provider_id TEXT, model_id TEXT, status TEXT, started_at INTEGER, completed_at INTEGER," +
      "duration_ms INTEGER, time_to_first_token_ms INTEGER, input_tokens INTEGER, output_tokens INTEGER, reasoning_tokens INTEGER," +
      "cache_creation_input_tokens INTEGER, cache_read_input_tokens INTEGER)");
    db.prepare("INSERT INTO model_usage VALUES (?,NULL,NULL,?,NULL,?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .run("test", "ses_root", "main_turn", "account:bigmodel-individual-coding-plan", "GLM-5.3", "completed",
        at(20), at(30), 10000, 400, 100, 450, 0, 0, 0);
  });
}

async function run() {
  fixture();
  const entry = path.join(root, "bin", "tracker.js");
  const child = spawn(runtime, [entry, "serve", "--port", "0", "--no-sync", "--no-open"],
    { env, cwd: root, windowsHide: true });
  let browser, page;
  child.stderr.on("data", bytes => process.stderr.write(bytes));
  try {
    const origin = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Startup timeout")), 30000);
      child.once("exit", () => { clearTimeout(timer); reject(new Error("Service exited")); });
      child.once("error", e => { clearTimeout(timer); reject(e); });
      child.stdout.on("data", b => {
        const url = String(b).match(/http:\/\/127\.0\.0\.1:\d+/);
        if (url) { clearTimeout(timer); resolve(url[0]); }
      });
    });
    async function get(route, status = 200, options) {
      const response = await fetch(origin + route, { signal: AbortSignal.timeout(60000), redirect: "error", ...options });
      const raw = await response.text();
      assert.equal(response.status, status, route + " HTTP " + response.status);
      assert.ok(!raw.includes(canary));
      return status === 200 ? JSON.parse(raw) : null;
    }
    const fn = "/functions/tokentracker-";
    const dayQuery = "?tz=UTC&from=" + day + "&to=" + day;
    const { token } = await get("/api/local-auth");
    const headers = { "X-Tokentracker-Local-Auth": token, "Content-Type": "application/json" };
    const sync = body => get(fn + "local-sync", 200, { method: "POST", body: JSON.stringify(body), headers });
    assert.ok((await sync({})).ok);
    const summary = await get(fn + "usage-summary" + dayQuery);
    assert.equal(summary.totals.output_tokens, 2118);
    assert.equal(summary.days, 1);
    for (const name of ["daily", "hourly", "monthly", "model-breakdown", "category-breakdown", "heatmap"]) {
      await get(fn + "usage-" + name + dayQuery + "&day=" + day);
    }
    await get(fn + "project-usage-summary" + dayQuery);
    const speed = async query => (await get(fn + "generation-speed" + query)).rows;
    const rows = await speed(dayQuery);
    assert.ok(rows.some(r => r.source === "prime-agent-anthropic" && r.kind === "unknown" && r.tokens_per_second === null));
    assert.ok(rows.some(r => r.model === "untimed" && r.kind === "unknown"));
    assert.ok(rows.some(r => r.source === "codex" && r.kind === "end_to_end" && r.tokens_per_second === 80));
    const filter = "&source=claude&model=" + claude;
    const selected = await speed(dayQuery + filter);
    assert.equal(selected.length, 1);
    assert.partialDeepStrictEqual(selected[0], { kind:"end_to_end", tokens_per_second:36, duration_ms:25000,
      sample_count:2, total_requests:3, coverage:2/3, output_tokens:900 });
    assert.equal((await speed("?tz=UTC&from=" + yesterday + "&to=" + yesterday + filter))[0].tokens_per_second, 50);
    const sessions = fn + "sessions" + dayQuery;
    const list = await get(sessions + "&include_buckets=0&include_model_detail=0");
    assert.deepEqual(list.sessions.map(r => r.source).sort(), ["claude", "codex"]);
    const first = (await get(sessions + "&limit=1&offset=0")).sessions[0];
    const last = (await get(sessions + "&limit=1&offset=1")).sessions[0];
    assert.notEqual(first.session_hash, last.session_hash);
    assert.equal((await get(sessions + "&session_hash=" + last.session_hash)).sessions[0].session_hash, last.session_hash);
    assert.ok((await sync({ auto:true, background:true, allLocalSources:true, nativeOnlyWsl:true })).ok);
    assert.deepEqual((await get(fn + "usage-summary" + dayQuery)).totals, summary.totals);
    console.log("Service passed. Usage, grouping, 36 and 80 tok/s, 2/3 coverage, unknown rows, dates, sessions, replay.");

    browser = await chromium.launch({ env, headless:true, ...(process.platform === "win32" ?
      { channel: "msedge" } : { executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" }) });
    page = await browser.newPage({ locale:"en-US", timezoneId:"UTC", viewport: { width: 1366, height: 850 } });
    page.setDefaultTimeout(45000);
    // Keep the synthetic day stable if the real clock crosses UTC midnight.
    await page.clock.setFixedTime(new Date(time(43200)));
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    page.on("response", r => { if (r.status() >= 400) errors.push(r.status() + " " + new URL(r.url()).pathname); });
    await page.route("**/*", route => {
      const url = route.request().url();
      if (new URL(url).origin === origin || url.startsWith("data:")) return route.continue();
      errors.push("External request " + new URL(url).origin);
      return route.abort();
    });
    await page.goto(origin + "/?app=1");
    const card = page.getByTestId("generation-speed");
    const table = card.getByRole("table");
    await table.getByText("gpt-5.4", { exact: true }).waitFor();
    const dayRequest = page.waitForResponse(r => {
      const url = new URL(r.url());
      return url.pathname.endsWith("generation-speed") && url.searchParams.get("from") === day &&
        url.searchParams.get("to") === day && r.ok();
    });
    await page.getByText("Day", { exact:true }).first().click();
    await dayRequest;
    await table.getByText("untimed", { exact:true }).waitFor();
    assert.match(await table.innerText(), /Unknown/);
    await card.getByRole("combobox", { name:"Source" }).click();
    await page.getByRole("option", { name:/^claude( code)?$/i }).click();
    await card.getByLabel("Model", { exact:true }).click();
    await page.getByRole("option", { name:claude, exact:true }).click();
    const filtered = await table.innerText();
    assert.match(filtered, /End-to-end estimate/);
    assert.match(filtered, /36(\.0+)?\s+2\s*\/\s*3/);
    assert.doesNotMatch(filtered, /gpt-5|untimed/);
    await page.getByRole("button", { name: "Open share card" }).click();
    const sheet = page.getByRole("dialog", { name: "Share your stats" });
    await sheet.locator("#share-handle").fill("Synthetic name");
    const caption = await sheet.getByRole("textbox", { name: "Copy caption" }).inputValue();
    assert.ok(caption.includes(day.replaceAll("-", ".")));
    assert.ok(caption.includes(Number(summary.totals.billable_total_tokens || summary.totals.total_tokens).toLocaleString("en-US")));
    assert.doesNotMatch(caption, /https?:|synthetic-body-not-in-index/);
    // Exercise clipboard intent without changing any real system clipboard.
    await page.evaluate(() => Object.defineProperty(navigator, "clipboard", {
      configurable: true, value: { writeText: async value => { window.copiedCaption = value; } },
    }));
    await sheet.getByRole("button", { name: "Copy caption" }).click();
    assert.equal(await page.evaluate(() => window.copiedCaption), caption);
    for (const [label, width, height] of [
      ["Neon", 2160, 3730], ["Broadsheet", 2400, 3260], ["Stats", 2160, 3120], ["Orbit", 2160, 2700],
    ]) {
      await sheet.getByRole("button", { name: label, exact: true }).click();
      if (["Stats", "Orbit"].includes(label)) {
        const canvas = sheet.locator("canvas[data-poster]");
        assert.equal(await canvas.count(), 1);
        const description = await canvas.getAttribute("aria-label");
        assert.ok(description.includes("Synthetic name") && description.includes(day.replaceAll("-", ".")));
      }
      const [download] = await Promise.all([
        page.waitForEvent("download", { timeout: 120000 }),
        sheet.getByRole("button", { name: /Download/ }).click(),
      ]);
      const bytes = fs.readFileSync(await download.path());
      assert.equal(bytes.subarray(0,8).toString("hex"), "89504e470d0a1a0a");
      assert.equal(bytes.readUInt32BE(16), width);
      assert.equal(bytes.readUInt32BE(20), height);
      assert.ok(bytes.length > 20000);
      console.log(label + " verified PNG", bytes.length);
    }
    await page.keyboard.press("Escape");
    await page.keyboard.press("Control+k");
    const command = page.getByRole("dialog", { name: "Command menu" });
    const input = command.getByRole("combobox");
    await input.fill("sess");
    assert.equal(await command.getByRole("option").count(), 1);
    await input.press("Enter");
    console.log("Ctrl K selected Sessions");

    const items = page.getByTestId("sessions-list");
    await items.getByText("gpt-5.4", { exact:true }).first().waitFor();
    await page.locator('input[type="search"]').fill("gpt-5.4");
    await page.waitForFunction(() => document.querySelectorAll('[data-testid="sessions-list"] > li.sessions-row').length === 1);
    const details = page.waitForResponse(r => new URL(r.url()).searchParams.has("session_hash") && r.ok());
    await items.getByRole("button", { name:/View statistics for/ }).first().click();
    await details;
    await page.getByRole("dialog").waitFor();
    await page.keyboard.press("Escape");
    await page.locator('header nav a[href="/settings"]').click();
    await page.locator("#settings-nav-paths").click();
    await page.getByLabel("Codex", { exact:true }).fill("~/other-code");
    await page.getByLabel("Claude Code", { exact:true }).fill("~/other-claude");
    await page.getByRole("button", { name:"Save", exact:true }).click();
    await page.getByText("Saved. Refresh usage to scan.").waitFor();
    assert.deepEqual(JSON.parse(fs.readFileSync(config)), { machineId:"local-machine-synthetic", legacy: { kept:true }, scanRoots: {
      codex:["~/other-code"], claude:["~/other-claude"], other:["preserve"] } });
    addRemainingSources();
    assert.deepEqual(await get("/api/local-models", 200, { headers }), { ollama: false, doubao: false });
    await get("/api/local-models", 200, { method: "POST", headers, body: JSON.stringify({ ollama: false, doubao: true }) });
    assert.ok((await sync({})).ok);
    const eight = ["antigravity", "claude", "codex", "doubao", "dsh", "opencode", "workbuddy", "zcode"];
    const after = await get(sessions + "&refresh=1");
    assert.deepEqual(after.sessions.map(r => r.source).sort(), eight);
    const breakdown = await get(fn + "usage-model-breakdown" + dayQuery);
    for (const source of ["doubao", "workbuddy"]) {
      const usage = breakdown.sources.find(item => item.source === source);
      assert.ok(usage.totals.total_tokens > 0);
      if (source === "doubao") assert.equal(usage.usage_precision, "estimated");
      assert.equal(after.sessions.find(row => row.source === source).total_tokens, usage.totals.total_tokens);
    }
    const allSpeed = await speed(dayQuery);
    for (const [source, expected] of Object.entries({ antigravity:null, dsh:30, opencode:35, zcode:45 })) {
      const row = allSpeed.find(r => r.source === source && (r.sample_count || source === "antigravity"));
      assert.ok(row, "Missing source " + source);
      assert.equal(row.tokens_per_second, expected, source);
    }
    await page.goto(origin + "/sessions");
    await page.waitForFunction(() => document.querySelectorAll('[data-testid="sessions-list"] > li.sessions-row').length === 8);
    const cli = format => require("node:child_process").execFileSync(runtime, [entry, "sessions", "--refresh",
      "--from", day, "--to", day, "--format", format], { env, cwd:root, windowsHide:true, encoding:"utf8", timeout:45000 });
    const summaryText = cli("json");
    const csv = cli("csv");
    assert.equal(JSON.parse(summaryText).session_count, 8);
    for (const source of eight) assert.ok(csv.includes('"' + source + '"'), "CSV missing " + source);
    assert.ok(![summaryText, csv].some(value => value.includes(canary)));
    for (const [file, content] of originals) assert.ok(fs.readFileSync(file).equals(Buffer.from(content)), "Source modified");
    console.log("All eight session readers verified together through HTTP, list UI, JSON and CSV. No synthetic body retained.");
    assert.deepEqual(errors, []);
    console.log("Chromium passed. Day, source, model, speed, search, detail, path settings, original logs and no external page requests.");
  } catch (error) {
    if (page) console.error((await page.locator("body").innerText()).slice(0, 2800));
    throw error;
  } finally {
    await browser?.close();
    if (child.exitCode === null && child.kill()) await once(child, "exit");
  }
}
run().catch(e => { console.error(e); process.exitCode = 1; })
  .finally(() => fs.rmSync(home, { recursive:true, force:true, maxRetries:3 }));
