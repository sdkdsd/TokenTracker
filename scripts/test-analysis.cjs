"use strict";

// Exercise the release SPA, real loopback server and on-demand session reads.
// Seed only synthetic data and simulate a Windows host that already scanned.
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { once } = require("node:events");
const { chromium } = require("playwright-core");

const home = fs.mkdtempSync(path.join(os.tmpdir(), "tt-analysis-"));
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
  /^(PATH|SystemRoot|ComSpec|PATHEXT|WINDIR|PROCESSOR_ARCHITECTURE|NUMBER_OF_PROCESSORS|OS|SystemDrive)$/i.test(key)));
Object.assign(env, {
  HOME: home, USERPROFILE: home, APPDATA: path.join(home, "AppData", "Roaming"),
  LOCALAPPDATA: path.join(home, "AppData", "Local"), TMPDIR: home, TMP: home, TEMP: home,
  NODE_ENV: "production", TZ: "UTC", GIT_CONFIG_NOSYSTEM: "1", TOKENTRACKER_WSL_MODE: "native-only",
  TOKENTRACKER_APP_SHELL: "windows", TOKENTRACKER_NATIVE_SYNC_OWNER: "windows-host",
});
const day = "2026-08-11";
const model = "claude-sonnet-4-5";
const iso = time => day + "T" + time + "Z";
function write(file, rows) {
  const log = path.join(home, file);
  fs.mkdirSync(path.dirname(log), { recursive: true });
  fs.writeFileSync(log, rows.map(row => JSON.stringify(row)).join("\n") + "\n");
}

function fixture() {
  const row = (time, source, name, output) => ({
    source, model: name, hour_start: iso(time), conversation_count: 1,
    total_tokens: output + 30, input_tokens: 20, cached_input_tokens: 10, output_tokens: output,
  });
  write(".tokentracker/tracker/queue.jsonl", [
    row("08:30:00", "claude", "before-window", 100),
    row("09:00:00", "claude", model, 400),
    row("09:00:00", "claude@work", "profile-only", 300),
    { ...row("09:00:00", "doubao", "doubao-seed", 120), usage_precision: "estimated" },
    row("09:00:00", "workbuddy-ai", "workbuddy-test", 200),
    row("09:30:00", "claude", "after-window", 1000),
  ]);
  write(".claude/projects/sample/desktop.jsonl", [
    { type: "user", timestamp: iso("09:01:00"), uuid: "u", sessionId: "desktop", message: { content: "synthetic" } },
    { type: "assistant", timestamp: iso("09:01:10"), sessionId: "desktop", uuid: "a", parentUuid: "u",
      message: { role: "assistant", model, id: "m", stop_reason: "end_turn",
        usage: { input_tokens: 20, cache_read_input_tokens: 10, output_tokens: 400 } } },
  ]);
}

async function run() {
  fixture();
  const embedded = process.argv[2] ? path.resolve(process.argv[2], "EmbeddedServer") : null;
  const root = embedded ? path.join(embedded, "tokentracker") : path.resolve(__dirname, "..");
  const runtime = embedded && process.platform === "win32" ? path.join(embedded, "node.exe") : process.execPath;
  const child = spawn(runtime, ["bin/tracker.js", "serve", "--port", "0", "--no-sync", "--no-open"],
    { env, cwd: root, windowsHide: true });
  let browser, page;
  try {
    const origin = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Service startup timeout")), 45000);
      child.once("exit", () => { clearTimeout(timer); reject(new Error("Service exited")); });
      child.once("error", reject);
      child.stdout.on("data", data => {
        const url = String(data).match(/http:\/\/127\.0\.0\.1:\d+/);
        if (url) { clearTimeout(timer); resolve(url[0]); }
      });
    });
    browser = await chromium.launch({ env, headless: true, ...(process.platform === "win32"
      ? { channel: "msedge" } : { executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" }) });
    page = await browser.newPage({ locale: "en-US", timezoneId: "UTC", viewport: { width: 1280, height: 840 } });
    page.setDefaultTimeout(30000);
    await page.clock.setFixedTime(new Date(iso("12:00:00")));
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin });
    await page.addInitScript(() => {
      window.chrome ||= {};
      window.chrome.webview = { postMessage() {} };
      localStorage.setItem("tt.overviewPeriod", "week");
    });
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    page.on("response", response => {
      if (response.status() >= 400) errors.push(response.status() + " " + new URL(response.url()).pathname);
    });
    await page.route("**/*", route => {
      const url = new URL(route.request().url());
      if (url.origin === origin || url.protocol === "data:") return route.continue();
      errors.push("Unexpected external request");
      return route.abort();
    });
    const item = (role, name) => page.getByRole(role, { name, exact: true });
    const choose = async (label, name) => {
      await item("combobox", label).click();
      await item("option", name).click();
    };
    await page.goto(origin + "/?app=1");
    await page.getByRole("tab", { name: "Week", selected: true }).waitFor();
    await item("tab", "Custom").click();
    await page.locator(`.tt-cal [data-day="${day}"] button`).first().click();
    await choose("Start time", "09:00");
    await choose("End time", "09:30");
    const summary = page.waitForResponse(response => {
      const url = new URL(response.url());
      return url.pathname === "/functions/tokentracker-usage-summary" && response.request().method() === "GET" && url.searchParams.get("time_window") === day + "T09:00/" + day + "T09:30";
    });
    await item("button", "Apply").click();
    const rangeResponse = await summary;
    assert.equal(rangeResponse.status(), 200);
    assert.equal((await rangeResponse.json()).totals.total_tokens, 1140);
    const params = new URL(page.url()).searchParams;
    assert.equal(params.get("app"), "1");
    assert.equal(params.get("start_time"), "09:00");
    assert.equal(params.get("end_time"), "09:30");
    await page.reload();
    await page.getByRole("tab", { name: /09:00.*09:30/, selected: true }).waitFor();
    const speed = page.getByTestId("generation-speed");
    await speed.getByText(model, { exact: true }).waitFor();
    assert.match(await speed.innerText(), /40\s+1\s*\/\s*1/);
    assert.doesNotMatch(await speed.innerText(), /before-window|after-window/);
    await item("tab", "Analysis").click();
    await page.getByText("WorkBuddy AI", { exact: true }).first().waitFor();
    await item("button", "By model").click();
    await page.getByText("40.0 tok/s", { exact: true }).waitFor();
    await page.getByRole("button", { name: /^Output/ }).click();
    await item("checkbox", "Show cache hit rate").uncheck();
    await item("button", "View CSV").click();
    const csv = item("textbox", "View CSV");
    const preview = await csv.inputValue();
    assert.match(preview, /profile-only/);
    assert.match(preview, /doubao-seed,150,120,.*Estimated tokens/);
    assert.match(preview, /workbuddy-test,230,200/);
    assert.match(preview, /,40,/);
    assert.doesNotMatch(preview, /before-window|after-window|Cache hit rate/);
    await item("button", "Copy").click();
    const normalize = text => text.replace(/^\uFEFF/, "").replaceAll("\r\n", "\n");
    assert.equal(normalize(await page.evaluate(() => navigator.clipboard.readText())), normalize(preview));
    const [download] = await Promise.all([
      page.waitForEvent("download"), item("button", "Download").click(),
    ]);
    assert.equal(download.suggestedFilename(), `tokentracker-${day}-${day}.csv`);
    assert.equal(normalize(fs.readFileSync(await download.path(), "utf8")), normalize(preview));
    await choose("Filter by profile", "Claude · work");
    await page.waitForFunction(() => {
      const value = document.querySelector("textarea")?.value;
      return value?.includes("profile-only") && !value.includes("claude-sonnet");
    });
    await choose("Filter by profile", "All profiles");
    await page.waitForFunction(() => document.querySelector("textarea")?.value.includes("doubao-seed"));
    await item("tab", "Year").click();
    await page.getByRole("slider", { name: "Daily usage over the last 12 months" }).waitFor();
    await page.setViewportSize({ width: 420, height: 700 });
    await item("tab", "Day").click();
    await page.getByRole("tab", { name: "Day", selected: true }).waitFor();
    assert.equal(new URL(page.url()).searchParams.has("start_time"), false);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    assert.ok(overflow <= 1, "Page overflow on a narrow screen: " + overflow);
    assert.deepEqual(errors, []);
    console.log("Passed dashboard date/time filters, reload, Doubao precision, estimates, profiles, CSV download, copy, year curve and small-screen layout.");
  } catch (error) {
    if (page) console.error((await page.locator("body").innerText()).slice(0, 2000));
    throw error;
  } finally {
    await browser?.close();
    if (child.exitCode === null && child.kill()) await once(child, "exit");
  }
}

run().catch(error => { console.error(error); process.exitCode = 1; })
  .finally(() => fs.rmSync(home, { recursive: true, force: true, maxRetries: 3 }));
