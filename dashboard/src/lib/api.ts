import { requestLocalApi } from "./local-api-auth";

type AnyRecord = Record<string, any>;
const inFlightJsonGets = new Map<string, Promise<any>>();
const sessionInsightsResponseCache = new Map<string, { fetchedAt: number; value: any }>();
const SESSION_INSIGHTS_RESPONSE_TTL_MS = 5 * 60_000;
const SESSION_INSIGHTS_RESPONSE_STALE_IF_ERROR_MS = 15 * 60_000;
function coalesceJsonGet(key: string, request: () => Promise<any>) {
  const existing = inFlightJsonGets.get(key);
  if (existing) return existing;

  const pending = request();
  inFlightJsonGets.set(key, pending);
  const cleanup = () => {
    if (inFlightJsonGets.get(key) === pending) inFlightJsonGets.delete(key);
  };
  pending.then(cleanup, cleanup);
  return pending;
}

export function invalidateSessionInsightsCache() {
  sessionInsightsResponseCache.clear();
}

const PATHS = {
  usageSummary: "tokentracker-usage-summary",
  usageDaily: "tokentracker-usage-daily",
  usageHourly: "tokentracker-usage-hourly",
  usageMonthly: "tokentracker-usage-monthly",
  usageHeatmap: "tokentracker-usage-heatmap",
  usageModelBreakdown: "tokentracker-usage-model-breakdown",
  usageCategoryBreakdown: "tokentracker-usage-category-breakdown",
  projectUsageSummary: "tokentracker-project-usage-summary",
  projectUsageDetail: "tokentracker-project-usage-detail",
  localSync: "tokentracker-local-sync",
  outcomes: "tokentracker-outcomes",
  sessionInsights: "tokentracker-session-insights",
  contextHealth: "tokentracker-context-health",
  generationSpeed: "tokentracker-generation-speed",
};

async function fetchLocalJson(slug: string, params: AnyRecord = {}) {
  const url = new URL(`/functions/${slug}`, window.location.origin);
  if (params) {
    for (const [key, value] of Object.entries(params)) {
      if (value != null && value !== "") url.searchParams.set(key, String(value));
    }
  }
  return coalesceJsonGet(url.toString(), async () => {
    const response = await fetch(url.toString(), {
      headers: { Accept: "application/json" },
      cache: "no-store",
    });
    if (!response.ok) {
      const err: any = new Error(`Request failed with HTTP ${response.status}`);
      err.status = response.status;
      throw err;
    }
    return response.json();
  });
}

function buildTimeZoneParams({ timeZone, tzOffsetMinutes, timeWindow }: AnyRecord = {}) {
  const params: AnyRecord = {};
  if (timeWindow) params.time_window = timeWindow;
  const tz = typeof timeZone === "string" ? timeZone.trim() : "";
  if (tz) params.tz = tz;
  if (Number.isFinite(tzOffsetMinutes)) {
    params.tz_offset_minutes = String(Math.trunc(tzOffsetMinutes));
  }
  return params;
}

function buildFilterParams({ source, model, device, profile }: AnyRecord = {}) {
  const params: AnyRecord = {};
  const normalizedProfile = typeof profile === "string" ? profile.trim().toLowerCase() : "";
  if (normalizedProfile) params.profile = normalizedProfile;
  const normalizedSource = typeof source === "string" ? source.trim().toLowerCase() : "";
  if (normalizedSource) params.source = normalizedSource;
  const normalizedModel = typeof model === "string" ? model.trim() : "";
  if (normalizedModel) params.model = normalizedModel;
  const normalizedDevice = typeof device === "string" ? device.trim() : "";
  if (normalizedDevice) params.device_id = normalizedDevice;
  return params;
}

export async function getUsageSummary({
  from,
  to,
  source,
  model,
  device,
  timeZone,
  tzOffsetMinutes,
  timeWindow,
  profile,
  rolling = false,
}: AnyRecord = {}) {
  const tzParams = buildTimeZoneParams({ timeZone, tzOffsetMinutes, timeWindow });
  const filterParams = buildFilterParams({ source, model, device, profile });
  const rollingParams = rolling ? { rolling: "1" } : {};
  return fetchLocalJson(PATHS.usageSummary, { from, to, ...filterParams, ...tzParams, ...rollingParams });
}

export async function getProjectUsageSummary({
  from,
  to,
  source,
  limit,
  timeZone,
  tzOffsetMinutes,
  timeWindow,
  profile,
}: AnyRecord = {}) {
  const tzParams = buildTimeZoneParams({ timeZone, tzOffsetMinutes, timeWindow });
  const filterParams = buildFilterParams({ source, profile });
  const params: AnyRecord = { ...filterParams, ...tzParams };
  if (from) params.from = from;
  if (to) params.to = to;
  if (limit != null) params.limit = String(limit);
  return fetchLocalJson(PATHS.projectUsageSummary, params);
}

export async function getProjectUsageDetail({
  projectKey,
  from,
  to,
  timeZone,
  tzOffsetMinutes,
  timeWindow,
  profile,
}: AnyRecord = {}) {
  const tzParams = buildTimeZoneParams({ timeZone, tzOffsetMinutes, timeWindow });
  const params: AnyRecord = { project_key: projectKey, ...buildFilterParams({ profile }), ...tzParams };
  if (from) params.from = from;
  if (to) params.to = to;
  return fetchLocalJson(PATHS.projectUsageDetail, params);
}
export async function triggerLocalSync({
  signal,
  auto = false,
  background = false,
  allLocalSources = false,
  drain = false,
}: AnyRecord = {}) {
  const body: AnyRecord = {};
  if (drain) {
    body.drain = true;
  } else if (auto) {
    body.auto = true;
    if (background) {
      body.background = true;
      if (allLocalSources) body.allLocalSources = true;
    }
  }
  const response = await requestLocalApi(`/functions/${PATHS.localSync}`, body, signal);
  const payload = await response.json().catch(() => ({
    ok: false,
    error: `Local sync request failed with HTTP ${response.status}`,
  }));
  if (!response.ok || payload?.ok === false) {
    const message = payload?.error || payload?.message || `Local sync request failed with HTTP ${response.status}`;
    const error: any = new Error(message);
    error.status = response.status;
    throw error;
  }
  return payload;
}

export async function getUsageModelBreakdown({
  from,
  to,
  source,
  device,
  timeZone,
  tzOffsetMinutes,
  timeWindow,
  profile,
}: AnyRecord = {}) {
  const tzParams = buildTimeZoneParams({ timeZone, tzOffsetMinutes, timeWindow });
  const filterParams = buildFilterParams({ source, device, profile });
  return fetchLocalJson(PATHS.usageModelBreakdown, { from, to, ...filterParams, ...tzParams });
}

// Opt-in quality-per-dollar / Effective-Tokens lens. Reads the optional
// outcomes.jsonl sidecar via the local server and joins it to the token/$
// rows at read time. Returns { available:false, … } when the user hasn't
// opted in, so callers render nothing new. See GitHub issue 229.
export async function getOutcomes({
  from,
  to,
  source,
  device,
}: AnyRecord = {}) {
  const filterParams = buildFilterParams({ source, device });
  return fetchLocalJson(PATHS.outcomes, { from, to, ...filterParams });
}

export async function getSessionInsights({ from, to, refresh = false, awaitInflight = false }: AnyRecord = {}) {
  const cacheKey = `${from || ""}\0${to || ""}`;
  const cached = sessionInsightsResponseCache.get(cacheKey);
  if (!refresh && !awaitInflight && cached && Date.now() - cached.fetchedAt < SESSION_INSIGHTS_RESPONSE_TTL_MS) {
    return cached.value;
  }

  const mode = refresh ? "refresh" : awaitInflight ? "await" : "normal";
  return coalesceJsonGet(`session-insights:${cacheKey}:${mode}`, async () => {
    try {
      const value = await fetchLocalJson(PATHS.sessionInsights, {
        from, to, refresh: refresh ? "1" : "", await_inflight: awaitInflight ? "1" : "",
      });
      // An intermediate snapshot must not displace a newer completed response.
      if (value?.refreshing) return value;
      sessionInsightsResponseCache.set(cacheKey, { fetchedAt: Date.now(), value });
      if (sessionInsightsResponseCache.size > 32) {
        const oldest = sessionInsightsResponseCache.keys().next().value;
        if (oldest) sessionInsightsResponseCache.delete(oldest);
      }
      return value;
    } catch (error) {
      const stale = sessionInsightsResponseCache.get(cacheKey);
      if (
        stale &&
        Date.now() - stale.fetchedAt < SESSION_INSIGHTS_RESPONSE_STALE_IF_ERROR_MS &&
        !refresh && !awaitInflight
      ) {
        return stale.value;
      }
      throw error;
    }
  });
}

export async function getContextHealth() {
  return fetchLocalJson(PATHS.contextHealth);
}

export async function getUsageCategoryBreakdown({
  from,
  to,
  source = "claude",
  device,
  timeZone,
  tzOffsetMinutes,
  timeWindow,
  profile,
}: AnyRecord = {}) {
  const tzParams = buildTimeZoneParams({ timeZone, tzOffsetMinutes, timeWindow });
  return fetchLocalJson(PATHS.usageCategoryBreakdown, { from, to, source, ...buildFilterParams({ device, profile }), ...tzParams });
}

export async function getUsageDaily({
  from,
  to,
  source,
  model,
  device,
  timeZone,
  tzOffsetMinutes,
  timeWindow,
  profile,
}: AnyRecord = {}) {
  const tzParams = buildTimeZoneParams({ timeZone, tzOffsetMinutes, timeWindow });
  const filterParams = buildFilterParams({ source, model, device, profile });
  return fetchLocalJson(PATHS.usageDaily, { from, to, ...filterParams, ...tzParams });
}

export async function getUsageHourly({
  day,
  source,
  model,
  device,
  timeZone,
  tzOffsetMinutes,
  timeWindow,
  profile,
}: AnyRecord = {}) {
  const tzParams = buildTimeZoneParams({ timeZone, tzOffsetMinutes, timeWindow });
  const filterParams = buildFilterParams({ source, model, device, profile });
  const params = day ? { day, ...filterParams, ...tzParams } : { ...filterParams, ...tzParams };
  return fetchLocalJson(PATHS.usageHourly, params);
}

export async function getUsageMonthly({
  months,
  to,
  source,
  model,
  device,
  timeZone,
  tzOffsetMinutes,
  timeWindow,
  profile,
}: AnyRecord = {}) {
  const tzParams = buildTimeZoneParams({ timeZone, tzOffsetMinutes, timeWindow });
  const filterParams = buildFilterParams({ source, model, device, profile });
  return fetchLocalJson(PATHS.usageMonthly, {
    ...(months ? { months: String(months) } : {}),
    ...(to ? { to } : {}),
    ...filterParams,
    ...tzParams,
  });
}
export async function getUsageHeatmap({
  weeks,
  to,
  weekStartsOn,
  source,
  model,
  device,
  timeZone,
  tzOffsetMinutes,
  timeWindow,
  profile,
}: AnyRecord = {}) {
  const tzParams = buildTimeZoneParams({ timeZone, tzOffsetMinutes, timeWindow });
  const filterParams = buildFilterParams({ source, model, device, profile });
  return fetchLocalJson(PATHS.usageHeatmap, {
    weeks: String(weeks),
    to,
    week_starts_on: weekStartsOn,
    ...filterParams,
    ...tzParams,
  });
}

export async function getGenerationSpeed(options: AnyRecord) {
  return fetchLocalJson(PATHS.generationSpeed, {
    from: options.from, to: options.to, ...buildTimeZoneParams(options), ...buildFilterParams(options),
  });
}
