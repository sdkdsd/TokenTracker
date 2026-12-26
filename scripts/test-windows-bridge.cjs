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
      const native = {
        launchAtLoginSupported: true, launchAtLogin: false, version: "1.5.70",
        launchSilentlySupported: true, launchSilently: false, quitOnCloseSupported: true, quitOnClose: false,
      };
      const dispatch = (name, detail) => queueMicrotask(() =>
        window.dispatchEvent(new CustomEvent(name, { detail: { ...detail } })));
      chrome.webview = { postMessage(json) {
        const m = JSON.parse(json);
        if (m.type === "saveLocalUsageExport") {
          if (!JSON.parse(m.content).machine || !m.requestId) throw Error("Invalid local export.");
          delete m.content;
          dispatch("tokentracker:local-export-result", { requestId: m.requestId, saved: true, filename: m.filename });
        }
        if (m.type === "setSetting" && ["launchAtLogin", "launchSilently", "quitOnClose"].includes(m.key))
          native[m.key] = m.value;
        if (["setSetting", "getSettings"].includes(m.type)) dispatch("native:settings", native);
        window.messages.push(m);
      }};
      (${source})(${JSON.stringify(origin)}, ["tokentracker-theme", "tokentracker-appearance", "tokentracker-locale", "tt.tokenUnitSystem", "tt.overviewPeriod", "tt:trend-view"],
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
    await page.getByRole("group", { name: "Opening range" }).getByRole("button", { name: "Week" }).click();
    await page.waitForFunction(() => window.messages.some(m => m.key === "tt.overviewPeriod" && m.value === "week"));
    await page.getByRole("button", { name: "Dark", exact: true }).click();
    await page.waitForFunction(() => document.documentElement.classList.contains("dark")
      && window.messages.some(m => m.type === "preference" && m.key === "tokentracker-theme" && m.value === "dark"));
    const glass = page.getByRole("switch", { name: "Liquid Glass" });
    assert.equal(await glass.isChecked(), false);
    await glass.click();
    await page.waitForFunction(() => document.documentElement.dataset.appearance === "glass"
      && window.messages.some(m => m.key === "tokentracker-appearance" && m.value === "glass"));
    assert.notEqual(await page.locator("[data-tt-segmented]").first().evaluate(
      node => getComputedStyle(node).backdropFilter), "none");
    await glass.click();
    await page.waitForFunction(() => document.documentElement.dataset.appearance === "classic"
      && window.messages.some(m => m.key === "tokentracker-appearance" && m.value === "classic"));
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
    for (const [name, key] of [["Start in the tray", "launchSilently"], ["Quit when closing the dashboard", "quitOnClose"]]) {
      const toggle = page.getByRole("switch", { name });
      assert.equal(await toggle.isChecked(), false);
      await toggle.click();
      await page.waitForFunction(k => window.messages.some(m => m.key === k && m.value === true), key);
      assert.equal(await toggle.isChecked(), true);
    }
    await page.locator("#settings-nav-paths").click();
    const split = page.getByRole("switch", { name: "Separate Claude Code profiles" });
    await split.click();
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await page.getByText("Saved. Refresh usage to scan.").waitFor();
    assert.equal(await split.isChecked(), true);
    await page.setViewportSize({ width: 560, height: 400 });
    await page.locator("#settings-nav-local-models").click();
    const doubao = page.getByRole("switch", { name: "Doubao sessions and usage" });
    const ollama = page.getByRole("switch", { name: "Record Ollama usage" });
    await page.locator('#settings-panel-local-models button[role="switch"]:enabled').first().waitFor();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true,
      "Optional source settings should fit a narrow Windows window.");
    assert.equal(await doubao.isChecked(), false);
    assert.equal(await ollama.isChecked(), false);
    await doubao.click();
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await page.getByText(/Saved. Refresh to scan Doubao/).waitFor();
    assert.equal(await doubao.isChecked(), true);
    assert.equal(await ollama.isChecked(), false);
    await page.setViewportSize({ width: 1366, height: 860 });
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
    console.log("Chromium WebView2 bridge simulation passed. Native refresh, theme, opening range, startup, quit on close, profile split, optional sources, local export, quit, no external page requests.");
  } finally {
    await browser.close();
  }
}
module.exports = { checkBridge };
