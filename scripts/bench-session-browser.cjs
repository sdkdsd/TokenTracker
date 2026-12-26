"use strict";

// Browser-only workload. Do not run a historical server, read machine logs
// or issue any network requests. Both compiled dashboards receive exactly the
// same 1,200-row synthetic API response inside a pristine Playwright context.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require("playwright-core");

const count = 1200;
const target = 500;
const origin = "http://127.0.0.1:7680";
function fixture(i) {
  const session_hash = String(i).padStart(24, "0");
  const source = i % 2 ? "claude" : "codex";
  const model = i % 2 ? "claude-sonnet-4-5" : "gpt-5.4";
  const end = Date.UTC(2026, 9, 1, 18) - i * 30000;
  const project = "project-" + (i % 20);
  const performance = { estimated_request_count: 12, estimated_output_tokens: 3600,
    estimated_duration_ms: 60000, estimated_tokens_per_second: 60,
    first_response_ms: null, first_response_sample_count: 0, first_response_total_ms: 0 };
  return {
    source, model, session_id: "id" + i, session_hash, root_session_hash: session_hash, parent_session_hash: null,
    title: i === 998 ? "Needle session" : "Session " + i, project_key: project, project_ref: "C:/fixture/" + project,
    started_at: new Date(end - 60000).toISOString(), ended_at: new Date(end).toISOString(),
    duration_ms: 60000, turns: 12, subagent_calls: 0, retry_turns: 0, edit_turns: 2,
    total_tokens: 10800, input_tokens: 7200, output_tokens: 3600, cost_usd: 0.15, performance,
    model_usage: [{ model, total_tokens: 10800, cost_usd: 0.15, performance }],
  };
}
const sessions = Array.from({ length: count }, (_, i) => fixture(i));
const payload = {
  available: true, sessions, session_count: count, returned_count: count, lifetime_session_count: count, skipped_files: 0,
  facets: { projects: [...new Set(sessions.map((s) => s.project_key))], models: ["claude-sonnet-4-5", "gpt-5.4"],
    sources: ["codex", "dsh", "antigravity", "claude", "zcode", "opencode"] },
};

async function run(browser, repo) {
  const root = path.resolve(repo, "dashboard/dist");
  assert(fs.existsSync(path.join(root, "index.html")), "Build the dashboard first: " + root);
  const context = await browser.newContext({
    viewport: { width: 1360, height: 860 }, serviceWorkers: "block", locale: "en-US", timezoneId: "UTC",
  });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const input = page.locator('input[type="search"]').first();
  let details = 0;
  await context.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === "/functions/tokentracker-sessions") {
      const hash = url.searchParams.get("session_hash");
      if (hash) details++;
      return route.fulfill({ json: hash ? { ...payload, sessions: sessions.filter((row) => row.session_hash === hash), returned_count: 1 } : payload });
    }
    if (url.pathname.startsWith("/functions/") || url.pathname.startsWith("/api/")) {
      return route.fulfill({ json: {} });
    }
    const file = path.resolve(root, url.pathname === "/sessions" ? "index.html" : "." + url.pathname);
    if (!file.startsWith(root + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
      return route.fulfill({ status: 404, body: "" });
    }
    return route.fulfill({ path: file });
  });
  try {
    await page.goto(origin + "/sessions", { waitUntil: "domcontentloaded", timeout: 90000 });
    const ready = await (await page.waitForFunction(() => {
      const first = document.querySelector(".sessions-row-title");
      return first?.getBoundingClientRect().height > 0 && performance.now();
    }, undefined, { timeout: 60000 })).jsonValue();
    const rows = page.locator(".sessions-row-title");
    const initial = await rows.count();
    const paged = (await page.locator('[data-testid="sessions-list"]').count()) === 1;
    assert(paged ? [50, 100].includes(initial) : initial === 100);
    const text = await rows.first().textContent();
    assert.equal(text, "Session 0");
    // Measure renderer elapsed time between the actual input event and the
    // first frame containing only the previously off-screen matching session.
    await page.evaluate(() => document.querySelector('input[type="search"]').addEventListener("input",
      () => performance.mark("query"), { once: true }));
    await input.fill("Needle session");
    const filter = await (await page.waitForFunction(() => {
      const rows = document.querySelectorAll(".sessions-row-title");
      if (rows.length === 1 && rows[0].textContent === "Needle session") {
        return performance.measure("filter", "query").duration;
      }
      return false;
    })).jsonValue();
    await input.fill("");
    await page.waitForFunction((n) => document.querySelectorAll(".sessions-row-title").length === n, initial);
    const navigation = await page.evaluate(async ({ paged, target }) => {
      const titles = () => [...document.querySelectorAll(".sessions-row-title")];
      const frame = () => new Promise((done) => requestAnimationFrame(done));
      let maxNodes = 0;
      const seen = new Set();
      const start = performance.now();
      let interactions = 0;
      for (;;) {
        const items = titles();
        maxNodes = Math.max(maxNodes, document.getElementsByTagName("*").length);
        for (const item of items) seen.add(item.textContent);
        // Move near the bottom without intersecting the old automatic
        // sentinel. Explicitly activate exactly one native control per step
        // so the old observer cannot race the button and append 200 at once.
        items.at(-10).scrollIntoView({ behavior: "instant", block: "end" });
        await frame();
        if (seen.size >= target) break;
        const last = items.at(-1).textContent;
        const initial = performance.now();
        const button = paged
          ? document.querySelector('[data-testid="sessions-list"] + div button:last-child')
          : items.at(-1).closest("ul")?.nextElementSibling?.querySelector("button");
        if (!button || button.disabled) throw new Error("Cannot navigate session window at " + seen.size);
        button.click();
        interactions++;
        while (titles().at(-1)?.textContent === last) {
          if (performance.now() - initial > 30000) throw new Error("Scroll failed to reach next session window");
          await frame();
        }
      }
      return { scroll_ms: performance.now() - start, interactions, maxNodes, seen: seen.size, rendered: titles().length };
    }, { paged, target });
    assert.equal(navigation.seen, target);
    assert.equal(navigation.interactions, target / initial - 1);
    assert.equal(navigation.rendered, paged ? initial : target);
    const cdp = await context.newCDPSession(page);
    await cdp.send("HeapProfiler.collectGarbage");
    const { usedSize } = await cdp.send("Runtime.getHeapUsage");
    const detail = paged ? page.waitForResponse((r) => r.url().includes("session_hash=")) : null;
    await rows.first().click();
    if (detail) await detail;
    await page.locator('[role="dialog"]').first().waitFor({ timeout: 15000 });
    if (paged) assert.equal(details, 1);
    assert.deepEqual(errors, []);
    return { repo, browser: browser.version(), count, ready_ms: ready, initial,
      filter_ms: filter, ...navigation, heap_mib: +(usedSize / 1048576).toFixed(2), detail_requests: details };
  } catch (error) {
    console.error({ errors, page: (await page.locator("body").innerText()).slice(0, 240) });
    throw error;
  } finally {
    await context.close();
  }
}

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium", headless: true,
    args: ["--disable-background-networking", "--disable-component-update", "--disable-sync"] });
  try {
    for (const repo of process.argv.length > 2 ? process.argv.slice(2) : ["."]) {
      console.log(JSON.stringify(await run(browser, repo)));
    }
  } finally { await browser.close(); }
})().catch((error) => { console.error(error); process.exitCode = 1; });
