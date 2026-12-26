"use strict";

// Headless integration for the published dashboard and the JS embedded into
// the WinForms host. The operating system, registry and Downloads remain untouched.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require("playwright-core");

async function checkBridge(origin, env) {
  const browser = await chromium.launch({
    headless: true, env,
    ...(process.platform === "win32" ? { channel: "msedge" } :
      { executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" })
  });
  try {
    const page = await browser.newPage({ locale: "en-US", viewport: { width: 1366, height: 860 } });
    page.setDefaultTimeout(45000);
    const offOrigin = [];
    const errors = [];
    let browserScans = 0;
    page.on("pageerror", error => errors.push(error.message));
    await page.route("**/*", route => {
      const url = route.request().url();
      if (new URL(url).pathname === "/functions/tokentracker-local-sync") browserScans++;
      if (new URL(url).origin === origin || url.startsWith("data:")) return route.continue();
      offOrigin.push(new URL(url).origin);
      return route.abort();
    });
    const source = fs.readFileSync(path.resolve(__dirname, "../TokenTrackerWin/LocalPreferences.js"), "utf8");
    await page.addInitScript({ content: `
      window.chrome ??= {};
      window.messages = [];
      const native = { launchAtLoginSupported: true, launchAtLogin: false, version: "1.5.24" };
      const dispatch = (name, detail) => queueMicrotask(() =>
        window.dispatchEvent(new CustomEvent(name, { detail: { ...detail } })));
      chrome.webview = { postMessage(json) {
        const m = JSON.parse(json);
        if (m.type === "saveLocalUsageExport") {
          if (!JSON.parse(m.content).machine || !m.requestId) throw Error("Invalid local export.");
          delete m.content;
          dispatch("tokentracker:local-export-result", { requestId: m.requestId, saved: true, filename: m.filename });
        }
        if (m.type === "setSetting" && m.key === "launchAtLogin") native.launchAtLogin = m.value;
        if (["setSetting", "getSettings"].includes(m.type)) dispatch("native:settings", native);
        window.messages.push(m);
      }};
      (${source})(${JSON.stringify(origin)}, ["tokentracker-theme", "tokentracker-locale", "tt.tokenUnitSystem"],
        {"tokentracker-theme":"light","tokentracker-locale":"en"});
    ` });
    const summary = () => page.waitForResponse(r =>
      new URL(r.url()).pathname === "/functions/tokentracker-usage-summary" && r.ok());
    const firstLoad = summary();
    await page.goto(origin + "/?app=1");
    await firstLoad;
    await page.waitForLoadState("networkidle");
    const afterScan = summary();
    await page.evaluate(() => window.dispatchEvent(new CustomEvent("native:syncCompleted")));
    await afterScan;
    assert.equal(browserScans, 0, "The dashboard must not compete with the native startup scan.");
    await page.locator('header nav a[href="/settings"]').click();
    await page.getByRole("button", { name: "Dark", exact: true }).click();
    await page.waitForFunction(() => document.documentElement.classList.contains("dark")
      && window.messages.some(m => m.type === "preference" && m.key === "tokentracker-theme" && m.value === "dark"));
    const appearance = isDark => page.evaluate(dark => window.dispatchEvent(
      new CustomEvent("native:systemAppearanceChanged", { detail: { isDark: dark } })), isDark);
    // A pinned theme survives a system change. System mode tracks it in both directions.
    await appearance(false);
    assert.ok(await page.evaluate(() => document.documentElement.classList.contains("dark")));
    await page.getByRole("button", { name: "System", exact: true }).click();
    await page.waitForFunction(() => localStorage.getItem("tokentracker-theme") === "system"
      && !document.documentElement.classList.contains("dark"));
    await appearance(true);
    await page.waitForFunction(() => document.documentElement.classList.contains("dark"));
    await appearance(false);
    await page.waitForFunction(() => !document.documentElement.classList.contains("dark"));
    await page.evaluate(() => localStorage.setItem("unrelated", "synthetic"));
    await page.locator("#settings-nav-native-app").click();
    await page.getByRole("switch", { name: /launch at/i }).click();
    await page.waitForFunction(() => window.messages.some(m => m.key === "launchAtLogin" && m.value === true));
    await page.locator("#settings-nav-local-data").click();
    await page.getByRole("button", { name: /export this device/i }).click();
    await page.waitForFunction(() => window.messages.some(m =>
      m.type === "saveLocalUsageExport" && /^tokentracker-local-.*\.json$/.test(m.filename)));
    await page.locator("#settings-nav-native-app").click();
    await page.getByRole("button", { name: /quit token tracker/i }).click();
    await page.waitForFunction(() => window.messages.some(m => m.type === "action" && m.name === "quit"));
    assert.equal(await page.evaluate(() => window.messages.some(m => m.key === "unrelated")), false);
    assert.deepEqual(errors, []);
    assert.deepEqual(offOrigin, []);
    console.log("Chromium WebView2 bridge simulation passed. Native refresh, theme, startup, local export, quit, no external page requests.");
  } finally {
    await browser.close();
  }
}
module.exports = { checkBridge };
