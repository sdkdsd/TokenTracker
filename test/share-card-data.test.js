const test = require("node:test");
const assert = require("node:assert/strict");
const { loadDashboardModule } = require("./helpers/load-dashboard-module");

let mod;

test.before(async () => {
  // These fixtures assert English copy. Node's navigator follows the Windows
  // system language, so pin the simulated browser language during module init.
  const navigatorDescriptor = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: { language: "en-US", languages: ["en-US"] },
  });
  try {
    mod = await loadDashboardModule("dashboard/src/ui/share/build-share-card-data.ts");
  } finally {
    if (navigatorDescriptor) Object.defineProperty(globalThis, "navigator", navigatorDescriptor);
    else delete globalThis.navigator;
  }
});

test("Orbit shows the selected period, including cross-year weeks and the actual history range", () => {
  const range = (period, periodFrom, periodTo) => mod.orbitPeriod({ period, periodFrom, periodTo });
  assert.equal(range("day", "2026-12-13", "2026-12-13"), "2026.12.13");
  assert.equal(range("week", "2026-12-07", "2026-12-13"), "2026.12.07 → 12.13");
  assert.equal(range("week", "2025-12-29", "2026-01-04"), "2025.12.29 → 2026.01.04");
  assert.equal(range("month", "2026-11-01", "2026-11-30"), "2026.11");
  assert.equal(range("custom", "2026-10-31", "2026-11-02"), "2026.10.31 → 11.02");
  assert.equal(range("total", "2025-01-01", "2026-12-13"), "2025.01 → 2026.12");
});

test("a share caption uses the same cross-tool model and percentage as the poster", async () => {
  const { buildTopModels } = await loadDashboardModule("dashboard/src/lib/model-breakdown.ts");
  const topModels = buildTopModels({
    sources: [
      { source: "codex", models: [{ model: "gpt", totals: { total_tokens: 100 } }] },
      { source: "claude", models: [
        { model: "opus", totals: { total_tokens: 600 } },
        { model: "sonnet", totals: { total_tokens: 200 } },
      ] },
    ],
  });
  const data = mod.buildShareCardData({
    period: "day", periodTo: "2026-11-13", handle: "Alex",
    summary: { billable_total_tokens: 0, total_tokens: 900, total_cost_usd: 18.45 },
    topModels,
  });
  assert.equal(data.totalTokens, 900, "same positive-token fallback as the dashboard");
  assert.equal(mod.leadingModel(data).percent, "66.7");
  assert.equal(mod.shareCaption(data), "2026.11.13 · 900 tokens\nopus accounted for 66.7%.");
});

test("missing model information is omitted instead of inventing a leader", () => {
  for (const name of ["unknown", "--", "—", null]) {
    const data = mod.buildShareCardData({
      period: "day", periodTo: "2026-11-13", handle: "匿名用户",
      summary: { billable_total_tokens: 4_860_000 },
      topModels: name ? [{ name, percent: "70.0" }] : [],
      costLabel: "Unpriced",
    });
    assert.equal(mod.leadingModel(data), null);
    assert.equal(mod.shareCaption(data), "2026.11.13 · 4,860,000 tokens");
    assert.equal(data.costLabel, "Unpriced");
  }
});

test("Stats counts all named models, then combines everything outside the podium", () => {
  const rows = [
    ["unknown", 500], ["A", 200], ["B", 140], ["C", 100], ["D", 50], ["other", 10],
  ].map(([name, tokens]) => ({ name, tokens, percent: (tokens / 10).toFixed(1) }));
  const data = mod.buildShareCardData({
    handle: "Alex", period: "week", summary: { total_tokens: 1000, conversation_count: 19 },
    topModels: rows,
  });
  assert.equal(data.stats.conversations, 19);
  assert.equal(data.stats.modelCount, 4);
  assert.equal(data.stats.hasUnspecifiedModels, true);
  assert.deepEqual(data.stats.models.slice(0, 3).map((m) => m.name), ["A", "B", "C"]);
  assert.deepEqual(data.stats.models.map((m) => m.tokens), [200, 140, 100, 560]);
  assert.equal(data.stats.models[3].remainder, true);
  assert.equal(data.stats.models[3].percent, "56.0");
  assert.equal(data.stats.models.reduce((sum, row) => sum + row.tokens, 0), 1000);
  assert.equal(data.topModels.length, 3, "the original posters retain their own data");
});

test("Stats hourly chart merges half-hours, keeps idle hours and excludes other dates and forecasts", () => {
  const data = mod.buildShareCardData({
    period: "day", periodFrom: "2026-12-13", periodTo: "2026-12-13",
    trendRows: [
      { hour: "2026-12-12T23:30:00", total_tokens: 999 },
      { hour: "2026-12-13T10:00:00", total_tokens: 90 },
      { hour: "2026-12-13T08:00:00", billable_total_tokens: 24, total_tokens: 99 },
      { hour: "2026-12-13T08:30:00", total_tokens: 61 },
      { hour: "2026-12-13T15:00:00", total_tokens: 3400, future: true },
    ],
  });
  assert.equal(data.stats.grain, "hourly");
  assert.deepEqual(data.stats.trend, [
    { label: "08:00", tokens: 85 }, { label: "09:00", tokens: 0 }, { label: "10:00", tokens: 90 },
  ]);
});

test("Stats shows the selected daily range only up to today and preserves gaps", () => {
  const { stats } = mod.buildShareCardData({
    period: "month", periodFrom: "2026-11-01", periodTo: "2026-11-30", today: "2026-11-03",
    trendRows: [
      { day: "2026-10-31", total_tokens: 1000 }, { day: "2026-11-01", total_tokens: 10 },
      { day: "2026-11-02", missing: true }, { day: "2026-11-03", total_tokens: 23 },
      { day: "2026-11-12", total_tokens: 2000 },
    ],
  });
  assert.deepEqual(stats.trend.map(({ tokens }) => tokens), [10, 0, 23]);
  assert.equal(stats.trend[2].label, "11.03");
  assert.equal(stats.grain, "daily");
});

test("Stats keeps cumulative totals separate from the last 30 days of activity", () => {
  const data = mod.buildShareCardData({
    period: "total", periodFrom: "2025-01-01", periodTo: "2026-12-13", summary: { total_tokens: 48_000 },
    heatmap: { weeks: [[
      { day: "2026-11-13", total_tokens: 9900 },
      { day: "2026-11-14", billable_total_tokens: 0, total_tokens: 410 },
      { day: "2026-12-13", value: 1230 },
    ]] },
  });
  assert.equal(data.totalTokens, 48_000);
  assert.equal(data.stats.grain, "recent");
  assert.equal(data.stats.trend.length, 30);
  assert.deepEqual(data.stats.trend[0], { label: "11.14", tokens: 410 });
  assert.deepEqual(data.stats.trend.at(-1), { label: "12.13", tokens: 1230 });
});

test("Stats groups extended custom ranges by month, including a partial month and a quiet month", () => {
  const { stats } = mod.buildShareCardData({
    period: "custom", periodFrom: "2025-12-20", periodTo: "2026-02-10",
    trendRows: [
      { day: "2025-12-01", total_tokens: 500 }, { day: "2025-12-22", total_tokens: 32 },
      { day: "2025-12-27", total_tokens: 45 }, { day: "2026-02-01", total_tokens: 267 },
    ],
  });
  assert.equal(stats.grain, "monthly");
  assert.deepEqual(stats.trend, [
    { label: "2025.12", tokens: 77 }, { label: "2026.01", tokens: 0 }, { label: "2026.02", tokens: 267 },
  ]);
});

test("Stats retains token components for single-model reports and never invents trend data", () => {
  const { stats } = mod.buildShareCardData({
    period: "day", periodFrom: "2026-12-13", periodTo: "2026-12-13", trendRows: [],
    summary: { input_tokens: 111, output_tokens: 55, cached_input_tokens: 40 },
    topModels: [{ name: "GPT", tokens: 206, percent: "100.0" }],
  });
  assert.deepEqual(stats.parts, [111, 55, 40]);
  assert.equal(stats.models.length, 1);
  assert.equal(stats.modelCount, 1);
  assert.equal(stats.hasUnspecifiedModels, false);
  assert.deepEqual(stats.trend, []);
  assert.equal(stats.conversations, null);
});

test("narrow local time ranges match the dashboard and do not reveal the local identity", () => {
  const card = mod.buildShareCardData({
    period: "custom", periodFrom: "2026-12-31", periodTo: "2027-01-01",
    timeWindow: "2026-12-31T21:30/2027-01-01T00:30", summary: { total_tokens: 337 },
    handle: "not in copied text", costLabel: "≥$0.45",
  });
  assert.equal(mod.orbitPeriod(card), "2026.12.31 21:30 → 2027.01.01 00:30");
  assert.equal(mod.formatIssueLabel(card), mod.orbitPeriod(card));
  assert.equal(mod.shareCaption(card), "2026.12.31 21:30 → 2027.01.01 00:30 · 337 tokens");
  assert.equal(card.costLabel, "≥$0.45");
  assert.equal(mod.orbitPeriod({ ...card, periodTo: "2026-12-31",
    timeWindow: "2026-12-31T07:00/2026-12-31T10:30" }), "2026.12.31 07:00 → 10:30");
});
