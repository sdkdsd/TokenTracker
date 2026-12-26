const { filterRowsByProfile } = require("./profile-source");
const { normalizeCostCoverage } = require("./cost-provenance");
const { hasUnknownBackendCost } = require("./claude-backend");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const zlib = require("node:zlib");
const { promisify } = require("node:util");
const { spawn } = require("node:child_process");
const crypto = require("node:crypto");
const { setImmediate: yieldToRequests } = require("node:timers/promises");
const { createAsyncQueueReader } = require("./async-queue-reader");
const {
  filterRowsByUsageScope,
  getSourceScope,
  listExcludedSources,
  normalizeUsageScope,
} = require("./source-metadata");
const { getOrCreateMachineId } = require("./machine-id");
const { negotiateEncoding } = require("./accept-encoding");
const { createLocalUsageTransfer, MAX_BYTES: LOCAL_USAGE_MAX_BYTES } = require("./local-usage-transfer");

// How long a local-sync request waits for its sync child before answering.
const SYNC_RESPONSE_WAIT_MS = 120_000;
const TRACKER_BIN = path.resolve(__dirname, "../../bin/tracker.js");
const MAX_DEVICE_NAME_LENGTH = 128;

function getSystemDeviceName() {
  try {
    const hostname = os.hostname()
      .replace(/[\u0000-\u001f\u007f]/g, "")
      .trim()
      .slice(0, MAX_DEVICE_NAME_LENGTH);
    return hostname || null;
  } catch {
    return null;
  }
}

// The sessions endpoint serializes ~9MB of row data. Building it twice in a
// row is pure duplicate work when the sidecar and pricing revision have not
// changed; keep the exact JSON bytes keyed by both. A short TTL also covers
// new source session files without requiring a sidecar rebuild; sync's
// writeAtomic() replaces the sidecar and invalidates immediately. Force-refresh
// requests bypass reads but still refresh the cache.
// Keyed by sidecar signature + pricing revision + query, so one entry per
// (include_buckets, range) variant the dashboard has open. Keep a few variants
// but bound the total bytes: the bucket-less summary is ~2.9MB raw while the
// full legacy variant is ~9MB.
const SESSIONS_RESPONSE_CACHE_MAX = 8;
const SESSIONS_RESPONSE_CACHE_MAX_BYTES = 32 * 1024 * 1024;
const SESSIONS_RESPONSE_CACHE_TTL_MS = 60 * 1000;
const sessionsResponseCache = new Map();

function sessionsResponseCacheKey({ sidecarPath, from, to, limit, offset, sessionHash, includeBuckets, includeModelDetail, timeZone, offsetMinutes }) {
  try {
    const stat = fs.statSync(sidecarPath);
    return [
      sidecarPath,
      stat.dev,
      stat.ino,
      stat.size,
      stat.mtimeMs,
      stat.ctimeMs,
      getPricingRevision(),
      from,
      to,
      limit,
      offset,
      sessionHash,
      includeBuckets ? 1 : 0,
      includeModelDetail ? 1 : 0,
      timeZone || "",
      Number.isFinite(offsetMinutes) ? offsetMinutes : "",
    ].join("\0");
  } catch {
    return null;
  }
}

function sessionsResponseCacheBytes() {
  let total = 0;
  for (const entry of sessionsResponseCache.values()) {
    total += entry.raw.length + (entry.gzip?.length || 0) + (entry.br?.length || 0);
  }
  return total;
}

function rememberSessionsResponse(key, body) {
  const entry = { raw: body, gzip: null, br: null, expiresAt: Date.now() + SESSIONS_RESPONSE_CACHE_TTL_MS };
  if (!key) return entry;
  // Re-inserting moves the entry to the end, so eviction stays least-recently-used.
  sessionsResponseCache.delete(key);
  sessionsResponseCache.set(key, entry);
  while (sessionsResponseCache.size > SESSIONS_RESPONSE_CACHE_MAX
    || (sessionsResponseCache.size > 1 && sessionsResponseCacheBytes() > SESSIONS_RESPONSE_CACHE_MAX_BYTES)) {
    sessionsResponseCache.delete(sessionsResponseCache.keys().next().value);
  }
  return entry;
}

function getCachedSessionsResponse(key) {
  const entry = sessionsResponseCache.get(key);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    sessionsResponseCache.delete(key);
    return null;
  }
  return entry;
}

const gzipAsync = promisify(zlib.gzip);
const brotliCompressAsync = promisify(zlib.brotliCompress);

async function sendSessionsResponse(req, res, entry) {
  const { encoding: accepted, identityAllowed } = negotiateEncoding(req.headers["accept-encoding"]);
  const notAcceptable = () => {
    const message = "Not Acceptable";
    res.writeHead(406, {
      "Content-Type": "text/plain; charset=utf-8",
      "Content-Length": Buffer.byteLength(message),
      "Cache-Control": "no-store",
      "Vary": "Accept-Encoding",
    });
    res.end(message);
  };
  if (!accepted && !identityAllowed) {
    notAcceptable();
    return;
  }
  let body = entry.raw;
  let encoding = null;
  if (entry.raw.length > 32 * 1024 && accepted === "br") {
    try {
      entry.br ||= brotliCompressAsync(entry.raw, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 5 } });
      body = await entry.br;
      encoding = "br";
    } catch (error) {
      entry.br = null;
      console.warn("[local-api] sessions brotli failed, serving identity:", error?.message || error);
    }
  } else if (entry.raw.length > 32 * 1024 && accepted === "gzip") {
    try {
      entry.gzip ||= gzipAsync(entry.raw);
      body = await entry.gzip;
      encoding = "gzip";
    } catch (error) {
      entry.gzip = null;
      console.warn("[local-api] sessions gzip failed, serving identity:", error?.message || error);
    }
  }
  if (!encoding && !identityAllowed) {
    notAcceptable();
    return;
  }
  const headers = {
    "Content-Type": "application/json",
    "Content-Length": body.length,
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Vary": "Accept-Encoding",
  };
  if (encoding) headers["Content-Encoding"] = encoding;
  res.writeHead(200, headers);
  res.end(body);
}

// ---------------------------------------------------------------------------
// Per-model pricing — delegated to src/lib/pricing/
//   - CURATED overrides (kiro-*, hy3-*, composer-*, kimi-for-coding, etc.)
//   - LiteLLM live data (mainstream claude / gpt-5 / gemini), 24h disk-cached
//   - Bundled seed snapshot for first-install / offline fallback
// ---------------------------------------------------------------------------

const {
  MODEL_PRICING,
  getModelPricing,
  computeRowCost,
  computeRowTierCosts,
  ensurePricingLoaded,
  getPricingRevision,
  getModelPricingInfo,
} = require("./pricing");

const {
  computeClaudeCategoryBreakdown,
  unsupportedSourcePayload: unsupportedCategoryPayload,
} = require("./claude-categorizer");

const { computeCodexContextBreakdown } = require("./codex-context-breakdown");
const { computeGrokContextBreakdown } = require("./grok-context-breakdown");

const {
  deriveProjectKeyFromRef,
  CLAUDE_MEM_OBSERVER_PROJECT_REF,
} = require("./rollout");

// ---------------------------------------------------------------------------
// Queue data helpers
// ---------------------------------------------------------------------------

function resolveQueuePath() {
  const home = os.homedir();
  return path.join(home, ".tokentracker", "tracker", "queue.jsonl");
}

// Pseudo-project written by the pre-fix claude-mem observer attribution;
// mirrored Claude Code sessions, not a real repository. Excluded at read
// time so historical rows never surface on the Project Usage panel. Derived
// from rollout.js's ref so a rename there cannot silently desync the filter.
const CLAUDE_MEM_OBSERVER_PROJECT_KEY = deriveProjectKeyFromRef(
  CLAUDE_MEM_OBSERVER_PROJECT_REF,
);
const PROJECT_USAGE_MAX_ENTRIES = 10;

// Speed-tier subset columns surfaced by /usage-model-breakdown (issue 886):
// the Codex parser persists these on queue rows as annotations of the base
// columns ("how much of this row came from Fast/Ultrafast requests"), so the
// model breakdown can sum them per model without re-adding volume.
const SPEED_TIER_SUBSET_PREFIXES = ["priority_", "ultrafast_"];
const SPEED_TIER_SUBSET_TOKEN_FIELDS = [
  "input_tokens",
  "cached_input_tokens",
  "cache_creation_input_tokens",
  "output_tokens",
  "reasoning_output_tokens",
];
const MAX_TIME_ZONE_CACHE_ENTRIES = 16;
// Half-hour buckets: 65536 keys cover 3.7 years, so one full scan stays warm.
const MAX_ZONED_TIMESTAMP_CACHE_ENTRIES = 65536;
const AGGREGATION_BATCH_ROWS = 256;

// The native dashboard fans one refresh out across several local endpoints.
// Keep one immutable, deduped view of the current queue so those endpoints do
// not all read and JSON.parse the same append-only file. A file identity +
// nanosecond timestamp signature invalidates the cache immediately on append,
// in-place rewrite, or atomic replacement.
const dailyAggregationCache = new WeakMap();
const zonedPartsFormatters = new Map();
const zonedTimestampCache = new Map();

function compareCodeUnits(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function boundedCacheSet(cache, key, value, maxEntries) {
  if (cache.has(key)) cache.delete(key);
  cache.set(key, value);
  while (cache.size > maxEntries) {
    cache.delete(cache.keys().next().value);
  }
}

function timeZoneContextKey({ timeZone, offsetMinutes } = {}) {
  return `${timeZone || ""}|${Number.isFinite(offsetMinutes) ? offsetMinutes : ""}|p${getPricingRevision()}`;
}

// Shared by project-usage-summary and project-usage-detail: reads the
// deduped project bucket log, drops the claude-mem pseudo project, and
// builds the from/to day-range predicate. Callers compute each row's day
// key ONCE (rowDayKey constructs an Intl.DateTimeFormat per call — the
// dominant per-row cost) and reuse it for both the range check and any
// day bucketing.
async function readProjectUsageContext(qp, url) {
  const from = url.searchParams.get("from") || "";
  const to = url.searchParams.get("to") || "";
  const timeZoneContext = getTimeZoneContext(url);
  const hasRange = Boolean(from || to);
  const dayInRange = (day) => {
    if (!hasRange) return true;
    if (!day) return false;
    return (!from || day >= from) && (!to || day <= to);
  };
  const projectQueuePath = path.join(path.dirname(qp), "project.queue.jsonl");
  const projectRows = filterRowsByProfile(await readProjectQueueData(projectQueuePath), url.searchParams.get("profile")).filter(
    (row) => row.project_key !== CLAUDE_MEM_OBSERVER_PROJECT_KEY,
  );
  return { from, to, timeZoneContext, hasRange, dayInRange, projectRows };
}

// Same signature-based caching as readQueueData: the project-usage endpoints
// all fan out from one dashboard refresh, so without this every request
// re-read and re-parsed the whole append-only project queue.
const readProjectQueueData = createAsyncQueueReader({
  label: "readProjectQueueData",
  parseRow(row) {
    return {
      key: `${row.project_key || ""}|${row.source || ""}|${row.hour_start || ""}`,
      row: normalizeQueueRow(row),
    };
  },
});

function isLegacyInclusiveCodexRow(row) {
  if (!row || (row.source !== "codex" && row.source !== "every-code")) return false;
  const inputTokens = Number(row.input_tokens || 0);
  const cachedInputTokens = Number(row.cached_input_tokens || 0);
  const outputTokens = Number(row.output_tokens || 0);
  const totalTokens = Number(row.total_tokens || 0);
  if (!Number.isFinite(inputTokens) || !Number.isFinite(cachedInputTokens)) return false;
  if (cachedInputTokens <= 0 || inputTokens < cachedInputTokens) return false;
  // Legacy Codex queue rows stored input inclusive of cache reads, while
  // total_tokens remained input + output. Canonical rows keep input as pure
  // non-cached input, so cache-heavy legacy rows can be identified by this
  // exact invariant.
  return totalTokens === inputTokens + outputTokens;
}

function normalizeQueueRow(row) {
  let normalized = row;
  if (isLegacyInclusiveCodexRow(normalized)) {
    normalized = {
      ...normalized,
      input_tokens:
        Number(normalized.input_tokens || 0) - Number(normalized.cached_input_tokens || 0),
    };
  }
  // Legacy Cursor rows from versions ≤ 0.26.5 wrote billable_total_tokens = 0
  // for "Included in Pro" / "Enterprise" / "no charge" records (kind-based
  // gating in cursor-config.js#normalizeCursorUsage). The dashboard headline
  // sums billable_total_tokens across sources, so those rows silently
  // disappeared from the displayed total once any other source contributed
  // non-zero billable usage (GitHub issue #106). Treat billing and usage as
  // orthogonal: bump billable up to total_tokens at read time so historical
  // queue.jsonl entries render correctly without requiring a file rewrite.
  // Antigravity had the same symptom from e69e2746a (billable deleted during
  // the O(N) refactoring, leaving 167 local rows with billable=0 until the
  // parser fix). Apply the same read-time healing so upgraded installs show
  // correct heatmap / rolling numbers without a queue rewrite.
  const sourceName = String(normalized.source || "").toLowerCase();
  if (sourceName === "cursor" || sourceName === "antigravity") {
    const totalTokens = Number(normalized.total_tokens || 0);
    const billable = Number(normalized.billable_total_tokens || 0);
    if (totalTokens > 0 && billable < totalTokens) {
      normalized = { ...normalized, billable_total_tokens: totalTokens };
    }
  }
  return normalized;
}

const readQueueData = createAsyncQueueReader({
  label: "readQueueData",
  parseRow(row) {
    if (row?.kind === "account_sync_watermark" && row.superseded_hourly === true) {
      delete row.kind;
      delete row.superseded_hourly;
    } else if (row?.kind === "account_session_state" || row?.kind === "account_sync_watermark") return null;
    return {
      key: `${row.source || ""}|${row.model || ""}|${row.hour_start || ""}`,
      row: normalizeQueueRow(row),
    };
  },
});

function rowDayKey(row, timeZoneContext) {
  const hs = row.hour_start;
  if (!hs) return "";
  if (
    timeZoneContext &&
    (timeZoneContext.timeZone || Number.isFinite(timeZoneContext.offsetMinutes))
  ) {
    const key = getZonedDayKey(hs, timeZoneContext);
    if (key) return key;
  }
  return hs.slice(0, 10);
}

function aggregateByDay(rows, timeZoneContext = null) {
  const normalizedRows = Array.isArray(rows) ? rows : [];
  const cacheKey = timeZoneContextKey(timeZoneContext || {});
  let cachedByTimeZone = dailyAggregationCache.get(normalizedRows);
  if (cachedByTimeZone?.has(cacheKey)) {
    const cached = cachedByTimeZone.get(cacheKey);
    // Touch the entry so the small per-queue map behaves as an LRU.
    cachedByTimeZone.delete(cacheKey);
    cachedByTimeZone.set(cacheKey, cached);
    return cached;
  }

  if (!cachedByTimeZone) {
    cachedByTimeZone = new Map();
    dailyAggregationCache.set(normalizedRows, cachedByTimeZone);
  }
  const pending = buildDailyAggregates(normalizedRows, timeZoneContext).then((daily) => {
    // Pricing can refresh while a large aggregation yields. Rebuild consistently
    // with the current catalog instead of publishing a mix of two revisions.
    if (cacheKey !== timeZoneContextKey(timeZoneContext || {})) {
      cachedByTimeZone.delete(cacheKey);
      return aggregateByDay(normalizedRows, timeZoneContext);
    }
    return daily;
  }).catch((error) => {
    if (cachedByTimeZone.get(cacheKey) === pending) cachedByTimeZone.delete(cacheKey);
    throw error;
  });
  // Share both completed and in-flight aggregates across summary/daily/heatmap.
  boundedCacheSet(cachedByTimeZone, cacheKey, pending, MAX_TIME_ZONE_CACHE_ENTRIES);
  return pending;
}

async function buildDailyAggregates(normalizedRows, timeZoneContext) {
  const byDay = new Map();
  let processed = 0;
  for (const row of normalizedRows) {
    if (++processed % AGGREGATION_BATCH_ROWS === 0) await yieldToRequests();
    if (!row.hour_start) continue;
    const day = rowDayKey(row, timeZoneContext);
    if (!day) continue;
    if (!byDay.has(day)) {
      byDay.set(day, {
        day,
        total_tokens: 0,
        billable_total_tokens: 0,
        total_cost_usd: 0,
        input_tokens: 0,
        output_tokens: 0,
        cached_input_tokens: 0,
        cache_creation_input_tokens: 0,
        reasoning_output_tokens: 0,
        conversation_count: 0,
      });
    }
    const a = byDay.get(day);
    a.total_tokens += row.total_tokens || 0;
    a.billable_total_tokens += row.billable_total_tokens ?? row.total_tokens ?? 0;
    a.total_cost_usd += computeRowCost(row);
    a.input_tokens += row.input_tokens || 0;
    a.output_tokens += row.output_tokens || 0;
    a.cached_input_tokens += row.cached_input_tokens || 0;
    a.cache_creation_input_tokens += row.cache_creation_input_tokens || 0;
    a.reasoning_output_tokens += row.reasoning_output_tokens || 0;
    a.conversation_count += row.conversation_count || 0;

    if (!a.models) {
      a.models = {};
    }
    const model = row.model || "unknown";
    a.models[model] = (a.models[model] || 0) + (row.total_tokens || 0);
  }
  const daily = Array.from(byDay.values()).sort((a, b) => compareCodeUnits(a.day, b.day));
  return daily;
}

function buildCodexCategoryFallbackFromQueue(queueRows, { from, to, timeZoneContext }) {
  const totals = {
    input_tokens: 0,
    cached_input_tokens: 0,
    cache_creation_input_tokens: 0,
    output_tokens: 0,
    reasoning_output_tokens: 0,
    total_tokens: 0,
  };
  let conversationCount = 0;

  for (const row of queueRows || []) {
    if ((row?.source || "") !== "codex") continue;
    if (!row.hour_start) continue;
    const day = rowDayKey(row, timeZoneContext);
    if (from && day < from) continue;
    if (to && day > to) continue;
    totals.input_tokens += Number(row.input_tokens || 0);
    totals.cached_input_tokens += Number(row.cached_input_tokens || 0);
    totals.cache_creation_input_tokens += Number(row.cache_creation_input_tokens || 0);
    totals.output_tokens += Number(row.output_tokens || 0);
    totals.reasoning_output_tokens += Number(row.reasoning_output_tokens || 0);
    totals.total_tokens += Number(row.total_tokens || 0);
    conversationCount += Number(row.conversation_count || 0);
  }

  return {
    source: "codex",
    scope: "supported",
    breakdown_status: "queue_fallback",
    totals,
    session_count: 0,
    message_count: conversationCount,
    fallback: "queue_totals",
    message_breakdown: {
      categories: [
        {
          key: "user_input",
          name: "User input",
          totals: {
            input_tokens: totals.input_tokens,
            cached_input_tokens: 0,
            cache_creation_input_tokens: 0,
            output_tokens: 0,
            reasoning_output_tokens: 0,
            total_tokens: totals.input_tokens,
          },
        },
        {
          key: "conversation_history",
          name: "Conversation history",
          totals: {
            input_tokens: 0,
            cached_input_tokens: totals.cached_input_tokens,
            cache_creation_input_tokens: totals.cache_creation_input_tokens,
            output_tokens: 0,
            reasoning_output_tokens: 0,
            total_tokens: totals.cached_input_tokens + totals.cache_creation_input_tokens,
          },
        },
        {
          key: "assistant_response",
          name: "Assistant response",
          totals: {
            input_tokens: 0,
            cached_input_tokens: 0,
            cache_creation_input_tokens: 0,
            output_tokens: Math.max(0, totals.output_tokens - totals.reasoning_output_tokens),
            reasoning_output_tokens: 0,
            total_tokens: Math.max(0, totals.output_tokens - totals.reasoning_output_tokens),
          },
        },
      ].sort((a, b) => Number(b.totals.total_tokens || 0) - Number(a.totals.total_tokens || 0)),
      privacy: {
        includes_content: false,
        note: "Queue fallback includes aggregated token categories only; message text is never returned.",
      },
    },
    tool_calls_breakdown: {
      total_calls: 0,
      tools: [],
      categories: [],
      tools_total: 0,
      privacy: {
        includes_inputs: false,
        note: "Codex rollout sessions were unavailable; totals come from TokenTracker queue rows.",
      },
    },
    exec_command_breakdown: {
      by_type: [],
      by_exit: [],
    },
  };
}

function getRequestedUsageScope(url) {
  if (url.searchParams.get("include_account_level") === "1") return "all";
  return normalizeUsageScope(url.searchParams.get("scope"));
}

function getTimeZoneContext(url) {
  const tz = String(url.searchParams.get("tz") || "").trim();
  const rawOffset = Number(url.searchParams.get("tz_offset_minutes"));
  return {
    timeZone: tz || null,
    offsetMinutes: Number.isFinite(rawOffset) ? Math.trunc(rawOffset) : null,
  };
}

function resolveZonedEntry(date, { timeZone, offsetMinutes } = {}) {
  const isStringKey = typeof date === "string" && date.length > 0;
  const hasExplicitZone = Boolean(timeZone) || Number.isFinite(offsetMinutes);
  const zoneKey = isStringKey && hasExplicitZone
    ? `${timeZone || ""}|${Number.isFinite(offsetMinutes) ? Math.trunc(offsetMinutes) : ""}`
    : null;
  let zoneEntries = zoneKey ? zonedTimestampCache.get(zoneKey) : null;
  if (zoneEntries && zoneEntries.has(date)) {
    const hit = zoneEntries.get(date);
    zoneEntries.delete(date);
    zoneEntries.set(date, hit);
    return hit;
  }

  const dt = date instanceof Date ? date : new Date(date);
  if (!Number.isFinite(dt.getTime())) return null;

  let resolvedParts = null;
  let cacheable = false;
  if (timeZone && typeof Intl !== "undefined" && Intl.DateTimeFormat) {
    try {
      let formatter;
      if (zonedPartsFormatters.has(timeZone)) {
        formatter = zonedPartsFormatters.get(timeZone);
      } else {
        try {
          formatter = new Intl.DateTimeFormat("en-CA", {
            timeZone,
            year: "numeric",
            month: "2-digit",
            day: "2-digit",
            hour: "2-digit",
            minute: "2-digit",
            second: "2-digit",
            hourCycle: "h23",
          });
        } catch {
          // Cache invalid zone ids too; otherwise a bad local query would
          // throw once per queue row before falling back to its fixed offset.
          formatter = null;
        }
        boundedCacheSet(
          zonedPartsFormatters,
          timeZone,
          formatter,
          MAX_TIME_ZONE_CACHE_ENTRIES,
        );
      }
      if (formatter) {
        const parts = formatter.formatToParts(dt);
        let year = NaN;
        let month = NaN;
        let day = NaN;
        let hour = NaN;
        let minute = NaN;
        let second = NaN;
        for (let i = 0; i < parts.length; i += 1) {
          const part = parts[i];
          if (!part || !part.value) continue;
          if (part.type === "year") year = Number(part.value);
          else if (part.type === "month") month = Number(part.value);
          else if (part.type === "day") day = Number(part.value);
          else if (part.type === "hour") hour = Number(part.value);
          else if (part.type === "minute") minute = Number(part.value);
          else if (part.type === "second") second = Number(part.value);
        }
        if (
          Number.isFinite(year) &&
          Number.isFinite(month) &&
          Number.isFinite(day) &&
          Number.isFinite(hour) &&
          Number.isFinite(minute) &&
          Number.isFinite(second)
        ) {
          resolvedParts = { year, month, day, hour, minute, second };
          cacheable = true;
        }
      }
    } catch (_e) {
      // fall through
    }
  }

  if (!resolvedParts && Number.isFinite(offsetMinutes)) {
    const shifted = new Date(dt.getTime() + offsetMinutes * 60 * 1000);
    resolvedParts = {
      year: shifted.getUTCFullYear(),
      month: shifted.getUTCMonth() + 1,
      day: shifted.getUTCDate(),
      hour: shifted.getUTCHours(),
      minute: shifted.getUTCMinutes(),
      second: shifted.getUTCSeconds(),
    };
    cacheable = true;
  }

  if (!resolvedParts) {
    resolvedParts = {
      year: dt.getFullYear(),
      month: dt.getMonth() + 1,
      day: dt.getDate(),
      hour: dt.getHours(),
      minute: dt.getMinutes(),
      second: dt.getSeconds(),
    };
  }

  const entry = {
    parts: resolvedParts,
    dayKey: `${resolvedParts.year}-${String(resolvedParts.month).padStart(2, "0")}-${String(resolvedParts.day).padStart(2, "0")}`,
  };
  if (zoneKey && cacheable) {
    if (!zoneEntries) {
      zoneEntries = new Map();
      boundedCacheSet(zonedTimestampCache, zoneKey, zoneEntries, MAX_TIME_ZONE_CACHE_ENTRIES);
    }
    boundedCacheSet(zoneEntries, date, entry, MAX_ZONED_TIMESTAMP_CACHE_ENTRIES);
  }
  return entry;
}

function getZonedParts(date, timeZoneContext = {}) {
  const entry = resolveZonedEntry(date, timeZoneContext);
  return entry ? { ...entry.parts } : null;
}

function getZonedDayKey(date, timeZoneContext = {}) {
  const entry = resolveZonedEntry(date, timeZoneContext);
  return entry ? entry.dayKey : "";
}

function formatPartsDayKey(parts) {
  if (!parts) return "";
  return `${parts.year}-${String(parts.month).padStart(2, "0")}-${String(parts.day).padStart(2, "0")}`;
}

// Compare local wall-clock labels. This keeps both occurrences of a repeated
// DST hour and handles fractional offsets without inventing sub-bucket usage.
function localTimeFilter(url) {
  const raw = url.searchParams.get("time_window");
  if (!raw) return null;
  const [start, end, ...rest] = raw.split("/");
  const valid = (value, allowMidnight) => {
    if (!/^\d{4}-\d{2}-\d{2}T(?:(?:[01]\d|2[0-3]):(?:00|30)|24:00)$/.test(value)) return false;
    if (!allowMidnight && value.endsWith("T24:00")) return false;
    const date = value.slice(0, 10);
    const ms = Date.parse(date + "T00:00:00Z");
    return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === date;
  };
  if (rest.length || !valid(start, false) || !valid(end, true) || start >= end) return false;
  const zone = getTimeZoneContext(url);
  return row => {
    const entry = resolveZonedEntry(row.hour_start, zone);
    if (!entry) return false;
    const time = entry.dayKey + "T" + String(entry.parts.hour).padStart(2, "0") + ":" + String(entry.parts.minute).padStart(2, "0");
    return time >= start && time < end;
  };
}

async function aggregateHourlyByDay(rows, dayKey, timeZoneContext) {
  const byHour = new Map();
  let processed = 0;
  for (const row of rows) {
    if (++processed % AGGREGATION_BATCH_ROWS === 0) await yieldToRequests();
    if (!row.hour_start) continue;
    const entry = resolveZonedEntry(row.hour_start, timeZoneContext || {});
    if (!entry || entry.dayKey !== dayKey) continue;
    const hourKey = `${dayKey}T${String(entry.parts.hour).padStart(2, "0")}:00:00`;
    if (!byHour.has(hourKey)) {
      byHour.set(hourKey, {
        hour: hourKey,
        total_tokens: 0,
        billable_total_tokens: 0,
        input_tokens: 0,
        output_tokens: 0,
        cached_input_tokens: 0,
        cache_creation_input_tokens: 0,
        reasoning_output_tokens: 0,
        conversation_count: 0,
      });
    }
    const bucket = byHour.get(hourKey);
    bucket.total_tokens += row.total_tokens || 0;
    bucket.billable_total_tokens += row.billable_total_tokens ?? row.total_tokens ?? 0;
    bucket.input_tokens += row.input_tokens || 0;
    bucket.output_tokens += row.output_tokens || 0;
    bucket.cached_input_tokens += row.cached_input_tokens || 0;
    bucket.cache_creation_input_tokens += row.cache_creation_input_tokens || 0;
    bucket.reasoning_output_tokens += row.reasoning_output_tokens || 0;
    bucket.conversation_count += row.conversation_count || 0;

    if (!bucket.models) {
      bucket.models = {};
    }
    const model = row.model || "unknown";
    bucket.models[model] = (bucket.models[model] || 0) + (row.total_tokens || 0);
  }
  return Array.from(byHour.values()).sort((a, b) => compareCodeUnits(a.hour, b.hour));
}

// ---------------------------------------------------------------------------
// Usage payload builders
// ---------------------------------------------------------------------------
// One function per local usage endpoint, from queue rows to the response body
// (without scope fields).

function withUsageScope(payload, scope, excludedSources) {
  return { ...payload, scope, excluded_sources: excludedSources };
}

async function buildUsageSummaryPayload(rows, url, rollingRows = rows) {
  const from = url.searchParams.get("from") || "";
  const to = url.searchParams.get("to") || "";
  const timeZoneContext = getTimeZoneContext(url);
  const allDaily = await aggregateByDay(rollingRows, timeZoneContext);
  const selected = rollingRows === rows ? allDaily : await aggregateByDay(rows, timeZoneContext);
  const daily = selected.filter((d) => d.day >= from && d.day <= to);
  const totals = daily.reduce(
    (acc, r) => {
      acc.total_tokens += r.total_tokens;
      acc.billable_total_tokens += r.billable_total_tokens;
      acc.total_cost_usd += r.total_cost_usd || 0;
      acc.input_tokens += r.input_tokens;
      acc.output_tokens += r.output_tokens;
      acc.cached_input_tokens += r.cached_input_tokens;
      acc.cache_creation_input_tokens += r.cache_creation_input_tokens;
      acc.reasoning_output_tokens += r.reasoning_output_tokens;
      acc.conversation_count += r.conversation_count;
      return acc;
    },
    { total_tokens: 0, billable_total_tokens: 0, total_cost_usd: 0, input_tokens: 0, output_tokens: 0, cached_input_tokens: 0, cache_creation_input_tokens: 0, reasoning_output_tokens: 0, conversation_count: 0 },
  );
  const totalCost = totals.total_cost_usd;

  const todayParts = getZonedParts(new Date(), timeZoneContext);
  const todayStr = formatPartsDayKey(todayParts) || new Date().toISOString().slice(0, 10);

  const shiftDay = (dayStr, delta) => {
    const d = new Date(`${dayStr}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + delta);
    return d.toISOString().slice(0, 10);
  };
  const collectDays = (n) => {
    const out = [];
    for (let i = n - 1; i >= 0; i--) {
      const ds = shiftDay(todayStr, -i);
      const dd = allDaily.find((x) => x.day === ds);
      if (dd) out.push(dd);
    }
    return out;
  };
  const sumDays = (days) =>
    days.reduce((a, r) => {
      a.billable_total_tokens += r.billable_total_tokens;
      a.conversation_count += r.conversation_count;
      return a;
    }, { billable_total_tokens: 0, conversation_count: 0 });

  const l7 = collectDays(7);
  const l30 = collectDays(30);
  const l7t = sumDays(l7);
  const l30t = sumDays(l30);
  const l7fromStr = shiftDay(todayStr, -6);
  const l30fromStr = shiftDay(todayStr, -29);

  return {
    from, to, days: daily.length,
    totals: { ...totals, total_cost_usd: totalCost.toFixed(6) },
    rolling: {
      last_7d: { from: l7fromStr, to: todayStr, active_days: l7.length, totals: l7t },
      last_30d: { from: l30fromStr, to: todayStr, active_days: l30.length, totals: l30t, avg_per_active_day: l30.length > 0 ? Math.round(l30t.billable_total_tokens / l30.length) : 0 },
    },
  };
}

async function buildUsageDailyPayload(rows, url) {
  const from = url.searchParams.get("from") || "";
  const to = url.searchParams.get("to") || "";
  const timeZoneContext = getTimeZoneContext(url);
  const daily = (await aggregateByDay(rows, timeZoneContext)).filter((d) => d.day >= from && d.day <= to);
  return { from, to, data: daily };
}

async function buildUsageHeatmapPayload(rows, url) {
  const weeks = parseInt(url.searchParams.get("weeks") || "52", 10);
  const timeZoneContext = getTimeZoneContext(url);
  const daily = await aggregateByDay(rows, timeZoneContext);
  const todayParts = getZonedParts(new Date(), timeZoneContext);
  const todayStr = formatPartsDayKey(todayParts) || new Date().toISOString().slice(0, 10);
  const end = new Date(`${todayStr}T00:00:00Z`);
  const start = new Date(end);
  start.setUTCDate(start.getUTCDate() - weeks * 7 + 1);
  const from = start.toISOString().slice(0, 10);
  const to = end.toISOString().slice(0, 10);
  const byDay = new Map(daily.map((d) => [d.day, d]));

  const allValues = daily.map((d) => d.billable_total_tokens).filter((v) => v > 0);
  const maxValue = allValues.length > 0 ? Math.max(...allValues) : 0;
  const calcLevel = (v) => {
    if (v <= 0) return 0;
    if (maxValue === 0) return 1;
    const r = v / maxValue;
    if (r <= 0.25) return 1;
    if (r <= 0.5) return 2;
    if (r <= 0.75) return 3;
    return 4;
  };

  // Build cells and group into weeks (array of 7-cell arrays) for the dashboard
  const cells = [];
  const cursor = new Date(start);
  while (cursor <= end) {
    const day = cursor.toISOString().slice(0, 10);
    const data = byDay.get(day);
    const billable = data?.billable_total_tokens || 0;
    cells.push({ day, total_tokens: data?.total_tokens || 0, billable_total_tokens: billable, level: calcLevel(billable), models: data?.models || null });
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  const weeksArr = [];
  for (let i = 0; i < cells.length; i += 7) {
    weeksArr.push(cells.slice(i, i + 7));
  }

  let totalCostUsd = 0;
  for (const d of daily) {
    if (d.day >= from && d.day <= to) {
      totalCostUsd += d.total_cost_usd || 0;
    }
  }

  return {
    from,
    to,
    week_starts_on: "sun",
    active_days: cells.filter((c) => c.billable_total_tokens > 0).length,
    streak_days: 0,
    weeks: weeksArr,
    total_cost_usd: totalCostUsd
  };
}

async function buildUsageModelBreakdownPayload(rows, url) {
  const from = url.searchParams.get("from") || "";
  const to = url.searchParams.get("to") || "";
  const timeZoneContext = getTimeZoneContext(url);
  const pricingRevision = getPricingRevision();
  const bySource = new Map();
  let processed = 0;
  for (const row of rows) {
    if (++processed % AGGREGATION_BATCH_ROWS === 0) await yieldToRequests();
    if (!row.hour_start) continue;
    const day = rowDayKey(row, timeZoneContext);
    if (day < from || day > to) continue;
    const src = row.source || "unknown";
    const mdl = row.model || "unknown";
    if (!bySource.has(src))
      bySource.set(src, { source: src, source_scope: getSourceScope(src), totals: { total_tokens: 0, billable_total_tokens: 0, input_tokens: 0, output_tokens: 0, cached_input_tokens: 0, cache_creation_input_tokens: 0, reasoning_output_tokens: 0, conversation_count: 0, total_cost_usd: "0" }, models: new Map() });
    const sa = bySource.get(src);
    sa.totals.total_tokens += row.total_tokens || 0;
    sa.totals.billable_total_tokens += row.billable_total_tokens ?? row.total_tokens ?? 0;
    sa.totals.input_tokens += row.input_tokens || 0;
    sa.totals.output_tokens += row.output_tokens || 0;
    sa.totals.cached_input_tokens += row.cached_input_tokens || 0;
    sa.totals.cache_creation_input_tokens += row.cache_creation_input_tokens || 0;
    sa.totals.reasoning_output_tokens += row.reasoning_output_tokens || 0;
    // Request-only sources (#948: credit-billed transcripts that report no
    // tokens) carry their activity solely as conversation_count — thread it
    // through so the dashboard can surface "0 tokens / N requests".
    sa.totals.conversation_count += row.conversation_count || 0;
    if (!sa.models.has(mdl))
      sa.models.set(mdl, { model: mdl, model_id: mdl, pricing: getModelPricingInfo(mdl, { source: src }), totals: { total_tokens: 0, billable_total_tokens: 0, input_tokens: 0, output_tokens: 0, cached_input_tokens: 0, cache_creation_input_tokens: 0, reasoning_output_tokens: 0, conversation_count: 0, total_cost_usd: "0" } });
    const ma = sa.models.get(mdl);
    if (["estimated", "mixed", "reported"].includes(row.usage_precision)) {
      for (const item of [sa, ma]) {
        item.usage_precision = item.usage_precision && item.usage_precision !== row.usage_precision
          ? "mixed" : row.usage_precision;
      }
    }
    if (hasUnknownBackendCost(row)) ma.pricing = getModelPricingInfo(mdl, row);
    const coverage = normalizeCostCoverage(row.cost_coverage);
    const reportedCost = coverage ? coverage.reported_events > 0 : ["grok", "cline"].includes(src) && Number(row.total_cost_usd) > 0;
    const costSource = reportedCost && coverage?.missing_events > 0 ? "mixed"
      : coverage?.allocated_events > 0 ? "allocated" : reportedCost ? "provider_reported" : "model_pricing";
    if (coverage?.allocated_events > 0) ma.has_allocated_cost = true;
    ma.cost_source = ma.cost_source && ma.cost_source !== costSource ? "mixed" : costSource;
    ma.totals.total_tokens += row.total_tokens || 0;
    ma.totals.billable_total_tokens += row.billable_total_tokens ?? row.total_tokens ?? 0;
    ma.totals.input_tokens += row.input_tokens || 0;
    ma.totals.output_tokens += row.output_tokens || 0;
    ma.totals.cached_input_tokens += row.cached_input_tokens || 0;
    ma.totals.cache_creation_input_tokens += row.cache_creation_input_tokens || 0;
    ma.totals.reasoning_output_tokens += row.reasoning_output_tokens || 0;
    ma.totals.conversation_count += row.conversation_count || 0;
    // Price each row, exactly as aggregateByDay does for the hero (#653).
    // computeRowCost is not linear for models with a Fast tier or
    // long-context rates: priority_* / long_context_* mark a subset of the
    // base columns rather than adding volume, so they survive only while the
    // row is intact. Summing the base columns first and pricing once silently
    // dropped every premium — same tokens, fewer dollars than the hero.
    ma.totals.total_cost_usd = Number(ma.totals.total_cost_usd || 0) + computeRowCost(row);
    // Surface the Fast/Ultrafast split (issue 886): per-tier cost allocation
    // plus the observed subset token columns. Tier costs and the implicit
    // standard tier (total minus both) always add up to total_cost_usd.
    const tierCosts = computeRowTierCosts(row);
    ma.totals.priority_cost_usd = Number(ma.totals.priority_cost_usd || 0) + tierCosts.priority;
    ma.totals.ultrafast_cost_usd = Number(ma.totals.ultrafast_cost_usd || 0) + tierCosts.ultrafast;
    for (const prefix of SPEED_TIER_SUBSET_PREFIXES) {
      for (const field of SPEED_TIER_SUBSET_TOKEN_FIELDS) {
        const key = `${prefix}${field}`;
        ma.totals[key] = (ma.totals[key] || 0) + (Number(row[key]) || 0);
      }
    }
  }
  if (pricingRevision !== getPricingRevision()) return buildUsageModelBreakdownPayload(rows, url);

  const sources = Array.from(bySource.values()).map((s) => {
    s.models = Array.from(s.models.values())
      .map((m) => ({
        ...m,
        totals: {
          ...m.totals,
          total_cost_usd: Number(m.totals.total_cost_usd || 0).toFixed(6),
          priority_cost_usd: Number(m.totals.priority_cost_usd || 0).toFixed(6),
          ultrafast_cost_usd: Number(m.totals.ultrafast_cost_usd || 0).toFixed(6),
        },
      }))
      .sort((a, b) => b.totals.total_tokens - a.totals.total_tokens);
    const sourceCost = s.models.reduce((sum, m) => sum + Number(m.totals.total_cost_usd), 0);
    s.totals.total_cost_usd = sourceCost.toFixed(6);
    return s;
  });

  return {
    from, to, days: 0, sources,
    pricing: { model: "per-model", pricing_mode: "per_token_type", source: "litellm", effective_from: new Date().toISOString().slice(0, 10) },
  };
}

async function buildUsageHourlyPayload(rows, url) {
  const day = url.searchParams.get("day") || new Date().toISOString().slice(0, 10);
  const timeZoneContext = getTimeZoneContext(url);
  const data = await aggregateHourlyByDay(rows, day, timeZoneContext);
  return { day, data };
}

async function buildUsageMonthlyPayload(rows, url) {
  const from = url.searchParams.get("from") || "";
  const to = url.searchParams.get("to") || "";
  const timeZoneContext = getTimeZoneContext(url);
  const byMonth = new Map();
  let processed = 0;
  for (const row of rows) {
    if (++processed % AGGREGATION_BATCH_ROWS === 0) await yieldToRequests();
    if (!row.hour_start) continue;
    const day = rowDayKey(row, timeZoneContext);
    if (!day || day < from || day > to) continue;
    const month = day.slice(0, 7);
    if (!byMonth.has(month))
      byMonth.set(month, { month, total_tokens: 0, billable_total_tokens: 0, input_tokens: 0, output_tokens: 0, cached_input_tokens: 0, cache_creation_input_tokens: 0, reasoning_output_tokens: 0, conversation_count: 0 });
    const a = byMonth.get(month);
    a.total_tokens += row.total_tokens || 0;
    a.billable_total_tokens += row.billable_total_tokens ?? row.total_tokens ?? 0;
    a.input_tokens += row.input_tokens || 0;
    a.output_tokens += row.output_tokens || 0;
    a.cached_input_tokens += row.cached_input_tokens || 0;
    a.cache_creation_input_tokens += row.cache_creation_input_tokens || 0;
    a.reasoning_output_tokens += row.reasoning_output_tokens || 0;
    a.conversation_count += row.conversation_count || 0;

    if (!a.models) {
      a.models = {};
    }
    const model = row.model || "unknown";
    a.models[model] = (a.models[model] || 0) + (row.total_tokens || 0);
  }
  return { from, to, data: Array.from(byMonth.values()).sort((a, b) => compareCodeUnits(a.month, b.month)) };
}

// ---------------------------------------------------------------------------
// Sync helper
// ---------------------------------------------------------------------------

// Only send stable, allowlisted codes to native UI. Match before trimming
// stderr: a later provider warning can push the first one out of the tail.
function localSyncWarnings(stderr) {
  const text = String(stderr || "");
  const notices = [];
  if (/^Qoder(?: CN)? \(new\) sync: \d+ session paths? could not be read\b/m.test(text)) {
    notices.push("qoder_unreadable");
  }
  if (/^Cursor sync: /m.test(text)) notices.push("cursor_export_failed");
  return notices;
}

function trimOutput(value, max = 4000) {
  const t = String(value || "");
  return t.length <= max ? t : t.slice(t.length - max);
}

function isLoopbackHostname(hostname) {
  return hostname === "127.0.0.1" || hostname === "localhost" || hostname === "::1" || hostname === "[::1]";
}

function hasAllowedLoopbackOrigin(headers = {}, { localHosts = [] } = {}) {
  const h = headers && typeof headers === "object" ? headers : {};
  const candidates = [h.origin, h.Origin, h.referer, h.Referer];
  for (const raw of candidates) {
    if (raw === undefined || raw === null) continue;
    if (typeof raw !== "string" || !raw.trim() || /[\u0000-\u001f\u007f]/.test(raw)) return false;
    try {
      const url = new URL(raw);
      if (url.protocol !== "http:" || url.username || url.password) return false;
      if (!isLoopbackHostname(url.hostname, { localHosts })) return false;
    } catch (_e) {
      return false;
    }
  }
  return true;
}

function readBodyLimited(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let failed = false;
    req.on("data", (chunk) => {
      if (failed) return;
      total += chunk.length;
      if (total > maxBytes) {
        failed = true;
        reject(new Error(`Request body exceeds ${Math.ceil(maxBytes / 1024 / 1024)} MB`));
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => { if (!failed) resolve(Buffer.concat(chunks)); });
    req.on("error", (error) => { if (!failed) reject(error); });
  });
}

function runSyncCommand(extraEnv = {}, opts = {}) {
  return new Promise((resolve, reject) => {
    const args = opts.trackerDataDir
      ? ["-e", `require(${JSON.stringify(path.resolve(__dirname, "../commands/sync.js"))}).cmdSync(process.argv.slice(1), ${JSON.stringify({ trackerDataDir: opts.trackerDataDir, home: path.dirname(opts.trackerDataDir), ...(opts.syncContext || {}) })}).catch(e => { console.error(e.message); process.exitCode = 1; })`, "--"]
      : [TRACKER_BIN, "sync"];
    if (opts.auto === true) args.push("--auto");
    if (opts.background === true) args.push("--background");
    if (opts.allLocalSources === true) args.push("--all-local-sources");
    if (opts.drain === true) args.push("--drain");
    if (opts.waitForLock === true) args.push("--wait-for-lock");
    const child = spawn(process.execPath, args, {
      env: { ...process.env, ...extraEnv },
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    let settled = false;
    const finish = (fn, v) => {
      if (settled) return;
      settled = true;
      fn(v);
    };
    child.stdout?.on("data", (c) => {
      stdout += c;
    });
    child.stderr?.on("data", (c) => {
      stderr += c;
    });
    child.on("error", (e) => {
      finish(reject, Object.assign(e, { stdout: trimOutput(stdout), stderr: trimOutput(stderr) }));
    });
    child.on("close", (code) => {
      const r = { code: code ?? 1, stdout: trimOutput(stdout), stderr: trimOutput(stderr) };
      if (code === 0) {
        // Lock contention exits zero without inspecting any provider.
        // A skipped scan is not evidence that an earlier error has cleared.
        if (/^Sync skipped: (?:lock_busy|lock_debris)\b/m.test(stderr)) r.sync_skipped = true;
        const warnings = localSyncWarnings(stderr);
        if (warnings.length) r.sync_warnings = warnings;
        finish(resolve, r);
        return;
      }
      const error = Object.assign(
        new Error(r.stderr || r.stdout || `exit ${r.code}`),
        r,
      );
      if (/\bSYNC_BUSY\b/.test(`${r.stderr}\n${r.stdout}`)) {
        error.code = "SYNC_BUSY";
      }
      finish(reject, error);
    });
  });
}

// The sync child owns its own lifetime: it holds the sync lock and commits its
// cursors only after the whole scan finishes. Killing it when the HTTP caller
// stops waiting discarded that progress, so a backlog longer than one wait
// window was rescanned and killed on every attempt and never landed. The
// caller gets an answer after `waitMs` and the child keeps running to completion.
function waitForSyncResponse(syncPromise, waitMs = SYNC_RESPONSE_WAIT_MS) {
  let tid;
  const expired = new Promise((_, reject) => {
    tid = setTimeout(() => reject(Object.assign(
      new Error("Sync is still running in the background"),
      { code: "SYNC_RUNNING", status: 503 },
    )), waitMs);
  });
  return Promise.race([syncPromise, expired]).finally(() => clearTimeout(tid));
}

// ---------------------------------------------------------------------------
// JSON response helper
// ---------------------------------------------------------------------------

function json(res, data, status) {
  // Usage and cost payloads change on every sync, and cost is re-priced on
  // every read (pricing is applied per request, never stored in the queue) —
  // so a cached response can pin stale costs on screen indefinitely. WebView2
  // caches responses that carry no freshness directive, and the dashboard's
  // local fetch path omits `cache: "no-store"` (a refresh must always see the latest totals).
  // Endpoints that care already set this header by hand; do it once here so
  // every JSON response is covered.
  res.writeHead(status || 200, {
    "Content-Type": "application/json",
    "Cache-Control": "no-store",
  });
  res.end(JSON.stringify(data));
}
function createLocalApiHandler({ queuePath, serverVersion = null, trackerDataDir: isolatedTrackerDataDir = null, syncContext = null }) {
  const qp = queuePath || resolveQueuePath();
  const localUsage = createLocalUsageTransfer({ queuePath: qp, normalizeRow: normalizeQueueRow,
    identity: () => ({ id: getOrCreateMachineId(qp), name: getSystemDeviceName(), platform: process.platform }) });
  async function scopedQueueRows(queuePath, url, inWindow) {
    const scope = getRequestedUsageScope(url);
    const ownRows = await readQueueData(queuePath);
    const selected = url.searchParams.get("device_id") || "";
    // Only offline IDs select a snapshot; other IDs retain the local fallback.
    const device = selected.startsWith("local:") ? selected : "";
    const allRows = (url.pathname.startsWith("/functions/tokentracker-usage-") || url.pathname.endsWith("-generation-speed")) ? await localUsage.view(ownRows, device) : ownRows;
    const scoped = filterRowsByUsageScope(allRows, scope);
    // ?profile=claude@work (or ?profile=claude for the native ~/.claude)
    // narrows every usage endpoint to that one source.
    const rollingRows = filterRowsByProfile(scoped, url.searchParams.get("profile"));
    let rows = rollingRows;
    if (inWindow) {
      rows = [];
      for (let i = 0; i < rollingRows.length; i++) {
        if (i && i % AGGREGATION_BATCH_ROWS === 0) await yieldToRequests();
        if (inWindow(rollingRows[i])) rows.push(rollingRows[i]);
      }
    }
    return { scope, allRows, rows, rollingRows, excludedSources: listExcludedSources(allRows, scope) };
  }
  const normalizedServerVersion = typeof serverVersion === "string" ? serverVersion.trim() : "";

  const localAuthToken = crypto.randomBytes(24).toString("hex");
  const trackerDataDir = isolatedTrackerDataDir || path.dirname(qp);

  // Manual and tray scans share a process. Keep only warning codes in memory
  // so a view opened after a background scan can also show partial results.
  let scanWarnings = [];
  let sessionsDirty = false;
  function isAuthorizedLocalMutation(req) {
    return req.headers?.["x-tokentracker-local-auth"] === localAuthToken &&
      hasAllowedLoopbackOrigin(req.headers);
  }

  function invalidateSessionCache() {
    sessionsDirty = true;
    sessionsResponseCache.clear();
  }

  async function loadSessions(refresh, swr = false) {
    const { buildSessionAnalytics } = require("./session-analytics");
    const recheck = refresh || sessionsDirty;
    sessionsDirty = false;
    try {
      return await buildSessionAnalytics({ recheck, swr: swr && !recheck });
    } catch (error) {
      sessionsDirty = true;
      throw error;
    }
  }

  return async function handleLocalApi(req, res, url) {
    const p = url.pathname;
    if (!hasAllowedLoopbackOrigin(req.headers)) {
      json(res, { code: "forbidden" }, 403);
      return true;
    }
    if (p === "/api/local-auth") {
      if (String(req.method || "GET").toUpperCase() !== "GET") {
        json(res, { error: "Method Not Allowed" }, 405);
        return true;
      }
      res.writeHead(200, {
        "Content-Type": "application/json",
        "Cache-Control": "no-store",
      });
      res.end(JSON.stringify({
        token: localAuthToken,
        ...(normalizedServerVersion ? { serverVersion: normalizedServerVersion } : {}),
      }));
      return true;
    }

    const inWindow = localTimeFilter(url);
    if (inWindow === false) { json(res, { code: "invalid_time_window" }, 400); return true; }
    if (p === "/api/local-models") {
      if (!isAuthorizedLocalMutation(req)) { json(res, { code: "unauthorized" }, 401); return true; }
      const { readLocalModels, writeLocalModels } = require("./local-models");
      try {
        if (req.method === "GET") json(res, readLocalModels(trackerDataDir));
        else if (req.method === "POST") {
          const data = JSON.parse((await readBodyLimited(req, 1024)).toString("utf8"));
          const settings = writeLocalModels(trackerDataDir, data);
          invalidateSessionCache();
          json(res, settings);
        } else json(res, { code: "method_not_allowed" }, 405);
      } catch { json(res, { code: "invalid_local_models" }, 400); }
      return true;
    }
    if (p === "/api/local-usage") {
      if (!isAuthorizedLocalMutation(req)) { json(res, { code: "unauthorized" }, 401); return true; }
      try {
        if (req.method === "GET") {
          const from = url.searchParams.get("from") || "";
          const to = url.searchParams.get("to") || "";
          const context = getTimeZoneContext(url);
          const profile = url.searchParams.get("profile")?.trim().toLowerCase();
          const inRange = (row) => {
            if (profile && String(row.source).toLowerCase() !== profile) return false;
            if (inWindow && !inWindow(row)) return false;
            const day = rowDayKey(row, context);
            return day && (!from || day >= from) && (!to || day <= to);
          };
          json(res, await localUsage.devices(await readQueueData(qp), inRange));
        } else if (req.method === "POST") {
          const body = JSON.parse((await readBodyLimited(req, LOCAL_USAGE_MAX_BYTES + 4096)).toString("utf8"));
          if (body.action === "export") json(res, { snapshot: await localUsage.exportSnapshot() });
          else if (body.action === "preview") json(res, await localUsage.preview(body.snapshot));
          else if (body.action === "import") json(res, await localUsage.importSnapshot(body.snapshot, body.token));
          else if (body.action === "remove") { await localUsage.remove(body.machine_id); json(res, { ok: true }); }
          else json(res, { code: "invalid_snapshot" }, 400);
        } else json(res, { code: "method_not_allowed" }, 405);
      } catch (error) {
        json(res, { code: error.code && error.status ? error.code : "transfer_failed" }, error.status || 400);
      }
      return true;
    }
    if (p.startsWith("/functions/tokentracker-usage-") && url.searchParams.get("device_id")?.startsWith("local:")) {
      try { await localUsage.view([], url.searchParams.get("device_id")); }
      catch (error) { json(res, { code: error.code || "transfer_failed" }, error.status || 500); return true; }
    }

    if (p === "/api/scan-roots") {
      if (!isAuthorizedLocalMutation(req)) { json(res, { code: "unauthorized" }, 401); return true; }
      const { readJsonStrict, updateJsonLocked, ensureDir } = require("./fs");
      const { normalizeScanRootsConfig, normalizeSplitScanRoots, PROVIDER_NAMES } = require("./scan-roots");
      const configPath = path.join(trackerDataDir, "config.json");
      try {
        const readConfig = async () => {
          const result = await readJsonStrict(configPath);
          if (result.status === "missing") return {};
          if (result.status !== "ok" || !result.value || typeof result.value !== "object" || Array.isArray(result.value)) {
            throw Object.assign(new Error(), { status: 409 });
          }
          return result.value;
        };
        if (req.method === "GET") {
          const config = await readConfig();
          json(res, { ...normalizeScanRootsConfig(config.scanRoots),
            ...(config.splitScanRoots !== undefined ? { splitScanRoots: normalizeSplitScanRoots(config.splitScanRoots) } : {}) });
        } else if (req.method === "POST") {
          const data = JSON.parse((await readBodyLimited(req, 65536)).toString("utf8"));
          if (!data || !PROVIDER_NAMES.every(key => Array.isArray(data[key]) && data[key].every(
            root => typeof root === "string" && root.trim() && !/[\u0000-\u001f]/.test(root)
          ))) {
            json(res, { code: "invalid_roots" }, 400);
            return true;
          }
          const roots = normalizeScanRootsConfig(data);
          if (data.splitScanRoots !== undefined && typeof data.splitScanRoots?.claude !== "boolean") {
            json(res, { code: "invalid_split" }, 400);
            return true;
          }
          await ensureDir(trackerDataDir);
          await updateJsonLocked(configPath, async () => {
            const config = await readConfig();
            if (data.splitScanRoots !== undefined) {
              config.splitScanRoots = { ...normalizeSplitScanRoots(config.splitScanRoots), claude: data.splitScanRoots.claude };
            }
            return { ...config, scanRoots: { ...config.scanRoots, ...roots } };
          });
          invalidateSessionCache();
          json(res, { ...roots, ...(data.splitScanRoots ? { splitScanRoots: { claude: data.splitScanRoots.claude } } : {}) });
        } else json(res, { code: "method_not_allowed" }, 405);
      } catch (error) {
        json(res, { code: "scan_roots_failed" }, error.status || 400);
      }
      return true;
    }

    if (p === "/functions/tokentracker-local-sync") {
      if (String(req.method || "GET").toUpperCase() !== "POST") {
        json(res, { ok: false, error: "Method Not Allowed" }, 405);
        return true;
      }
      if (!isAuthorizedLocalMutation(req)) {
        json(res, { ok: false, error: "Unauthorized" }, 401);
        return true;
      }
      try {

        const raw = (await readBodyLimited(req, 16384)).toString("utf8");
        const body = raw ? JSON.parse(raw) : {};
        const auto = body.auto === true;
        const background = auto && (body.background === true || body.lightweight === true);
        const extraEnv = background && body.nativeOnlyWsl === true ? { TOKENTRACKER_WSL_MODE: "native-only" } : {};
        const operation = runSyncCommand(extraEnv, {
          trackerDataDir: isolatedTrackerDataDir,
          syncContext, auto, background,
          allLocalSources: background && body.allLocalSources === true,
          waitForLock: !background,
        }).then(result => {
          if (!result.sync_skipped) scanWarnings = result.sync_warnings || [];
          return result;
        }).finally(invalidateSessionCache);
        const result = await waitForSyncResponse(operation);
        json(res, { ok: true, code: result.code,
          ...(result.sync_skipped ? { sync_skipped: true } : {}),
          ...(scanWarnings.length ? { sync_warnings: scanWarnings } : {}) });
      } catch (error) {
        const status = error.status || (error instanceof SyntaxError ? 400 : error.code === "SYNC_BUSY" ? 409 : 500);
        json(res, { ok: false, code: error.code || "sync_failed", error: "Local scan failed" }, status);
      }
      return true;
    }

    if (p === "/functions/tokentracker-generation-speed") {
      const selected = url.searchParams.get("device_id") || "";
      const foreign = selected.startsWith("local:") && selected !== `local:${getOrCreateMachineId(qp)}`;
      const combined = !selected && await localUsage.hasImports();
      const { summarizeGenerationSpeed } = require("./session-analytics");
      const { rows, excludedSources } = await scopedQueueRows(qp, url, inWindow);
      const refresh = ["1", "true"].includes(url.searchParams.get("refresh"));
      // Imported snapshots contain aggregated usage only. A local request
      // cannot be attributed to a different machine's aggregate.
      const sessions = foreign ? [] : await loadSessions(refresh);
      const result = summarizeGenerationSpeed(sessions, {
        ...getTimeZoneContext(url), usageRows: rows, inWindow, profile: url.searchParams.get("profile"), excludedSources: excludedSources.map(entry => entry.source),
        from: url.searchParams.get("from") || "", to: url.searchParams.get("to") || "",
        source: url.searchParams.get("source") || "", model: url.searchParams.get("model") || "",
      });
      json(res, { ...result, local_samples_only: foreign || combined });
      return true;
    }

    // --- usage-summary ---
    if (p === "/functions/tokentracker-usage-summary") {
      const { rows, rollingRows, scope, excludedSources } = await scopedQueueRows(qp, url, inWindow);
      const payload = withUsageScope(await buildUsageSummaryPayload(rows, url, rollingRows), scope, excludedSources);
      if (scanWarnings.length) payload.sync_warnings = scanWarnings;
      json(res, payload);
      return true;
    }

    // --- usage-daily ---
    if (p === "/functions/tokentracker-usage-daily") {
      const { rows, scope, excludedSources } = await scopedQueueRows(qp, url, inWindow);
      json(res, withUsageScope(await buildUsageDailyPayload(rows, url), scope, excludedSources));
      return true;
    }

    // --- outcomes (opt-in quality-per-dollar / Effective Tokens; sidecar) ---
    // Reads the optional ~/.tokentracker/tracker/outcomes.jsonl sidecar and
    // joins it to the existing token/$ rows at READ time. Returns
    // available:false with empty arrays when the user hasn't opted in, so the
    // dashboard renders exactly as before. This path NEVER reads or writes
    // queue.jsonl's schema or the sync path (see GitHub #229).
    if (p === "/functions/tokentracker-outcomes") {
      const from = url.searchParams.get("from") || "";
      const to = url.searchParams.get("to") || "";
      const {
        readAllOutcomesData,
        computeQualityPerDollar,
      } = require("./outcomes-engine");
      // Refresh the independent metadata-only sidecars before joining. Any
      // scanner failure degrades to the existing manual outcomes file.
      try {
        const { buildGitOutcomes } = require("./git-outcomes");
        const sessions = await loadSessions(false);
        await buildGitOutcomes(sessions);
      } catch (error) {
        console.error("[outcomes] automatic Git attribution failed:", error?.message || error);
      }
      const outcomes = readAllOutcomesData();
      if (!outcomes.length) {
        json(res, { available: false, from, to, by_model: [], by_tool: [], totals: null });
        return true;
      }
      const { rows, scope, excludedSources } = await scopedQueueRows(qp, url);
      const result = computeQualityPerDollar(rows, outcomes, { from, to });
      json(res, { from, to, scope, excluded_sources: excludedSources, ...result });
      return true;
    }

    // --- metadata-only session efficiency ---
    if (p === "/functions/tokentracker-session-insights") {
      const from = url.searchParams.get("from") || "";
      const to = url.searchParams.get("to") || "";
      const refresh = ["1", "true"].includes(url.searchParams.get("refresh"));
      const awaitInflight = ["1", "true"].includes(url.searchParams.get("await_inflight"));
      const wantsCsv = url.searchParams.get("format") === "csv";
      try {
        const { summarizeSessions, sessionsToCsv } = require("./session-analytics");
        // Refresh means "re-walk the session files", not "re-parse everything":
        // recheck skips the TTL but keeps per-file stat reuse.
        const sessions = await loadSessions(refresh, !wantsCsv && !awaitInflight);
        const swrFlags = sessions.refreshing ? { stale: true, refreshing: true } : {};
        const includeSessions = wantsCsv || ["1", "true"].includes(url.searchParams.get("include_sessions"));
        const result = summarizeSessions(sessions, { from, to, includeSessions, ...getTimeZoneContext(url) });
        if (wantsCsv) {
          const content = sessionsToCsv(result.sessions);
          res.statusCode = 200;
          res.setHeader("Content-Type", "text/csv; charset=utf-8");
          res.setHeader("Content-Disposition", "attachment; filename=tokentracker-sessions.csv");
          res.end(content);
          return true;
        }
        json(res, { from, to, ...result, ...(swrFlags || {}) });
      } catch (error) {
        json(res, { available: false, error: error?.message || "Session analytics failed" }, 500);
      }
      return true;
    }

    // --- metadata-only session browser (LOCAL ONLY) ---
    // Unlike session-insights this returns per-session rows that retain the
    // raw session_id and project path for the local resume command.
    if (p === "/functions/tokentracker-sessions") {
      const from = url.searchParams.get("from") || "";
      const to = url.searchParams.get("to") || "";
      const refresh = ["1", "true"].includes(url.searchParams.get("refresh"));
      const offset = Math.max(0, parseInt(url.searchParams.get("offset"), 10) || 0);
      const sessionHash = url.searchParams.get("session_hash") || "";
      const limitParam = parseInt(url.searchParams.get("limit") || "0", 10);
      const limit = Number.isFinite(limitParam) && limitParam > 0 ? Math.min(limitParam, 2000) : 0;
      const includeBuckets = !["0", "false"].includes(String(url.searchParams.get("include_buckets") || "").toLowerCase());
      // The list page renders one model name plus a token/cost/performance
      // triple per model; the remaining per-model counters (~39 of 44 fields)
      // are not read by the dashboard, so the browser can opt out of them.
      const includeModelDetail = !["0", "false"].includes(String(url.searchParams.get("include_model_detail") || "").toLowerCase());
      // This payload contains local paths and resumable session identifiers.
      // The server is loopback-only; additionally prevent browser/proxy caches
      // from retaining the response after the page is closed.
      res.setHeader("Cache-Control", "no-store");
      res.setHeader("X-Content-Type-Options", "nosniff");
      try {
        const { listSessionsForBrowser, resolveSessionSidecarPath } = require("./session-analytics");
        const timeZoneContext = getTimeZoneContext(url);
        const cacheParams = {
          sidecarPath: resolveSessionSidecarPath(os.homedir()),
          from,
          to,
          limit, offset, sessionHash,
          includeBuckets,
          includeModelDetail,
          ...timeZoneContext,
        };
        const awaitInflight = ["1", "true"].includes(url.searchParams.get("await_inflight"));
        const beforeCacheKey = sessionsResponseCacheKey(cacheParams);
        const cached = (!refresh && !sessionsDirty && !awaitInflight && beforeCacheKey)
          ? getCachedSessionsResponse(beforeCacheKey) : null;
        if (cached) {
          await sendSessionsResponse(req, res, cached);
          return true;
        }
        const sessions = await loadSessions(refresh, !awaitInflight && !sessionHash);
        const result = listSessionsForBrowser(sessions, { from, to, limit, offset, sessionHash, includeBuckets, includeModelDetail, ...timeZoneContext });
        const afterBuildCacheKey = sessionsResponseCacheKey(cacheParams);
        const body = JSON.stringify({ from, to, ...result, ...(sessions.refreshing ? { stale: true, refreshing: true } : {}) });
        const afterSerializeCacheKey = sessionsResponseCacheKey(cacheParams);
        const cacheable = !sessions.refreshing && Boolean(afterBuildCacheKey) &&
          afterBuildCacheKey === afterSerializeCacheKey &&
          !result.skipped_files;
        const entry = rememberSessionsResponse(cacheable ? afterBuildCacheKey : null, Buffer.from(body));
        await sendSessionsResponse(req, res, entry);
      } catch (error) {
        // Node fs errors embed the absolute path ("EACCES ... open '/Users/…'").
        // Keep that out of the HTTP body and log it locally instead.
        console.warn("[local-api] session browser failed:", error?.message || error);
        json(res, { available: false, error: "Session browser failed" }, 500);
      }
      return true;
    }

    // --- fixed context overhead audit (counts and estimates only) ---
    if (p === "/functions/tokentracker-context-health") {
      const { computeContextHealth } = require("./context-health");
      json(res, computeContextHealth({ home: os.homedir(), cwd: process.cwd(), env: process.env }));
      return true;
    }

    // --- usage-heatmap ---
    if (p === "/functions/tokentracker-usage-heatmap") {
      const { rows, scope, excludedSources } = await scopedQueueRows(qp, url);
      json(res, withUsageScope(await buildUsageHeatmapPayload(rows, url), scope, excludedSources));
      return true;
    }

    // --- usage-model-breakdown ---
    if (p === "/functions/tokentracker-usage-model-breakdown") {
      const { rows, scope, excludedSources } = await scopedQueueRows(qp, url, inWindow);
      json(res, withUsageScope(await buildUsageModelBreakdownPayload(rows, url), scope, excludedSources));
      return true;
    }

    // --- usage-category-breakdown (Claude + Codex + Grok) ---
    // Claude: splits historical Claude usage into seven semantic categories
    // mirroring Claude Code's /context view (approx).
    // Codex/Grok: tool-oriented breakdown, attributing per-turn token
    // totals to observed tool calls (heuristic).
    if (p === "/functions/tokentracker-usage-category-breakdown") {
      const from = url.searchParams.get("from") || "";
      const to = url.searchParams.get("to") || "";
      const requestedSource = (url.searchParams.get("source") || "claude").trim().toLowerCase();
      const profile = url.searchParams.get("profile")?.trim().toLowerCase();
      const timeZoneContext = { ...getTimeZoneContext(url), inWindow, windowKey: url.searchParams.get("time_window") };
      if (profile && profile.split("@")[0] !== requestedSource) {
        json(res, { from, to, ...unsupportedCategoryPayload(requestedSource), reason: "profile_mismatch" });
        return true;
      }
      const selected = url.searchParams.get("device_id") || "";
      if (selected.startsWith("local:") ? selected !== `local:${getOrCreateMachineId(qp)}` : !selected && await localUsage.hasImports()) {
        json(res, { from, to, ...unsupportedCategoryPayload(requestedSource), reason: "local_history_only" });
        return true;
      }
      if (requestedSource === "claude") {
        try {
          const { resolveScanRoots, loadProfileNames, dedupeDirsByRealpath } = require("./scan-roots");
          const wsl = require("./wsl-probe");
          const home = os.homedir();
          const native = path.join(home, ".claude");
          const config = await require("./fs").readJson(path.join(trackerDataDir, "config.json"));
          const { claude } = resolveScanRoots({
            home, config, base: { claude: [native] }, profileNames: await loadProfileNames(trackerDataDir),
          });
          const dirs = claude.filter(entry => (!profile || entry.source === profile) &&
            (entry.origin !== "native" || process.platform !== "win32" || wsl.shouldProbeNative(process.env)))
            .map(entry => path.join(entry.path, "projects"));
          if ((!profile || profile === "claude") && process.platform === "win32" && wsl.shouldProbeWsl(process.env)) {
            const sibling = wsl.discoverWslHome(".claude");
            if (sibling) dirs.push(path.join(sibling, "projects"));
          }
          const result = await computeClaudeCategoryBreakdown({
            from, to, projectDir: process.cwd(), rootDirs: dedupeDirsByRealpath(dirs),
            windowKey: JSON.stringify(timeZoneContext),
            includeTimestamp: timestamp => {
              const row = { hour_start: timestamp };
              const day = rowDayKey(row, timeZoneContext);
              return day && (!from || day >= from) && (!to || day <= to) && (!inWindow || inWindow(row));
            },
          });
          json(res, { from, to, ...result });
        } catch (e) {
          console.error("[LocalAPI] usage-category-breakdown:", e?.message || e);
          json(res, { from, to, ...unsupportedCategoryPayload("claude"), error: "compute_failed" }, 500);
        }
        return true;
      }

      if (requestedSource === "codex") {
        try {
          const result = await computeCodexContextBreakdown({
            from,
            to,
            top: 50,
            timeZoneContext,
          });
          if (!Number(result?.totals?.total_tokens || 0)) {
            const fallback = buildCodexCategoryFallbackFromQueue((await scopedQueueRows(qp, url, inWindow)).rows, {
              from,
              to,
              timeZoneContext,
            });
            json(res, { from, to, ...fallback });
            return true;
          }
          json(res, { from, to, ...result });
        } catch (e) {
          console.error("[LocalAPI] usage-category-breakdown(codex):", e?.message || e);
          json(res, { from, to, ...unsupportedCategoryPayload("codex"), error: "compute_failed" }, 500);
        }
        return true;
      }

      if (requestedSource === "grok") {
        try {
          const result = await computeGrokContextBreakdown({
            from,
            to,
            top: 50,
            timeZoneContext,
          });
          json(res, { from, to, ...result });
        } catch (e) {
          console.error("[LocalAPI] usage-category-breakdown(grok):", e?.message || e);
          json(res, { from, to, ...unsupportedCategoryPayload("grok"), error: "compute_failed" }, 500);
        }
        return true;
      }

      json(res, { from, to, ...unsupportedCategoryPayload(requestedSource) });
      return true;
    }

    // --- project-usage-summary ---
    if (p === "/functions/tokentracker-project-usage-summary") {
      // Use the per-project bucket log that rollout.js emits — it already
      // carries the actual tokens attributed to each (project_key, source,
      // hour_start). Falling back to "session-file count × total tokens"
      // (the old behavior) produced pure fiction: every short-and-hot
      // project got the same weight as every long-and-cold one.
      const limitParam = Number(url.searchParams.get("limit"));
      const limit = Number.isFinite(limitParam) && limitParam > 0
        ? Math.min(Math.floor(limitParam), PROJECT_USAGE_MAX_ENTRIES)
        : PROJECT_USAGE_MAX_ENTRIES;
      const { timeZoneContext, hasRange, dayInRange, projectRows } =
        await readProjectUsageContext(qp, url);

      const aggregateEntries = async (rows, keyOf, refOf) => {
        const byKey = new Map();
        let processed = 0;
        for (const row of rows) {
          if (++processed % AGGREGATION_BATCH_ROWS === 0) await yieldToRequests();
          if (inWindow && !inWindow(row)) continue;
          if (hasRange && !dayInRange(rowDayKey(row, timeZoneContext))) continue;
          const key = keyOf(row);
          if (!byKey.has(key)) {
            byKey.set(key, {
              project_key: key,
              project_ref: refOf(row),
              total_tokens: 0,
              billable_total_tokens: 0,
              input_tokens: 0,
              output_tokens: 0,
              cached_input_tokens: 0,
              cache_creation_input_tokens: 0,
              reasoning_output_tokens: 0,
              conversation_count: 0,
              sourceTotals: new Map(),
            });
          }
          const agg = byKey.get(key);
          agg.total_tokens += Number(row.total_tokens || 0);
          agg.billable_total_tokens += Number(
            row.billable_total_tokens ?? row.total_tokens ?? 0,
          );
          agg.input_tokens += Number(row.input_tokens || 0);
          agg.output_tokens += Number(row.output_tokens || 0);
          agg.cached_input_tokens += Number(row.cached_input_tokens || 0);
          agg.cache_creation_input_tokens += Number(row.cache_creation_input_tokens || 0);
          agg.reasoning_output_tokens += Number(row.reasoning_output_tokens || 0);
          agg.conversation_count += Number(row.conversation_count || 0);
          if (!agg.project_ref) agg.project_ref = refOf(row);
          const src = row.source || "unknown";
          agg.sourceTotals.set(
            src,
            (agg.sourceTotals.get(src) || 0) + Number(row.total_tokens || 0),
          );
        }
        return Array.from(byKey.values())
          .sort((a, b) => b.billable_total_tokens - a.billable_total_tokens)
          .slice(0, limit)
          .map(({ sourceTotals, ...entry }) => ({
            ...entry,
            total_tokens: String(entry.total_tokens),
            billable_total_tokens: String(entry.billable_total_tokens),
            sources: Array.from(sourceTotals.entries())
              .sort((a, b) => b[1] - a[1])
              .map(([source, totalTokens]) => ({ source, total_tokens: totalTokens })),
          }));
      };

      let entries = await aggregateEntries(
        projectRows,
        (row) => row.project_key || "unknown",
        (row) => row.project_ref || "",
      );

      // If no project-attributed rows exist yet (user hasn't synced project
      // attribution, or never used a project-capable CLI), fall back to
      // per-source aggregation over the main queue so the panel isn't
      // totally empty. This path used to also exist for the non-empty case
      // and produce wrong numbers; keep it only as the empty fallback.
      if (entries.length === 0 && projectRows.length === 0) {
        entries = await aggregateEntries(
          await readQueueData(qp),
          (row) => row.source || "unknown",
          // Synthetic source-only row: leave project_ref empty rather than
          // fabricating `https://${src}.ai`, which resolves to unrelated
          // domains (e.g. codex.ai, cursor.ai) and was sent to the
          // dashboard as a clickable href before v0.11.1 / this commit.
          () => "",
        );
      }

      json(res, { generated_at: new Date().toISOString(), entries });
      return true;
    }

    // --- project-usage-detail ---
    // Per-project drill-down for the Project Usage modal: daily series,
    // per-source breakdown, and aggregate stats. Everything comes from the
    // local project bucket log — no external requests, no git access.
    if (p === "/functions/tokentracker-project-usage-detail") {
      const projectKey = url.searchParams.get("project_key") || "";
      if (!projectKey) {
        json(res, { error: "missing_project_key" }, 400);
        return true;
      }
      const { from, to, timeZoneContext, dayInRange, projectRows } =
        await readProjectUsageContext(qp, url);

      const emptyMeasures = () => ({
        total_tokens: 0,
        billable_total_tokens: 0,
        input_tokens: 0,
        output_tokens: 0,
        cached_input_tokens: 0,
        cache_creation_input_tokens: 0,
        reasoning_output_tokens: 0,
        conversation_count: 0,
      });
      const addMeasures = (acc, row) => {
        acc.total_tokens += Number(row.total_tokens || 0);
        acc.billable_total_tokens += Number(
          row.billable_total_tokens ?? row.total_tokens ?? 0,
        );
        acc.input_tokens += Number(row.input_tokens || 0);
        acc.output_tokens += Number(row.output_tokens || 0);
        acc.cached_input_tokens += Number(row.cached_input_tokens || 0);
        acc.cache_creation_input_tokens += Number(row.cache_creation_input_tokens || 0);
        acc.reasoning_output_tokens += Number(row.reasoning_output_tokens || 0);
        acc.conversation_count += Number(row.conversation_count || 0);
      };

      let projectRef = "";
      const totals = emptyMeasures();
      const byDay = new Map();
      const bySource = new Map();
      let rangeTotalTokens = 0;
      let processed = 0;
      for (const row of projectRows) {
        if (++processed % AGGREGATION_BATCH_ROWS === 0) await yieldToRequests();
        const day = rowDayKey(row, timeZoneContext);
        if (!dayInRange(day) || (inWindow && !inWindow(row))) continue;
        rangeTotalTokens += Number(row.total_tokens || 0);
        if (row.project_key !== projectKey) continue;
        if (!projectRef && row.project_ref) projectRef = row.project_ref;
        addMeasures(totals, row);

        const src = row.source || "unknown";
        if (day) {
          // `models` keyed by source (project rows carry no model column) —
          // it feeds TrendMonitor's stacked-segment slot so the modal chart
          // colors by provider exactly like the dashboard's Usage Trend.
          if (!byDay.has(day)) byDay.set(day, { day, ...emptyMeasures(), models: {} });
          const dayAgg = byDay.get(day);
          addMeasures(dayAgg, row);
          dayAgg.models[src] = (dayAgg.models[src] || 0) + Number(row.total_tokens || 0);
        }

        if (!bySource.has(src)) {
          bySource.set(src, {
            source: src,
            total_tokens: 0,
            conversation_count: 0,
            dayKeys: new Set(),
          });
        }
        const srcAgg = bySource.get(src);
        srcAgg.total_tokens += Number(row.total_tokens || 0);
        srcAgg.conversation_count += Number(row.conversation_count || 0);
        if (day) srcAgg.dayKeys.add(day);
      }

      json(res, {
        generated_at: new Date().toISOString(),
        from,
        to,
        project_key: projectKey,
        project_ref: projectRef,
        totals,
        days_active: byDay.size,
        // All-project total over the same range so the client can render
        // "share of everything you tracked" without a second request.
        range_total_tokens: rangeTotalTokens,
        daily: Array.from(byDay.values()).sort((a, b) => compareCodeUnits(a.day, b.day)),
        sources: Array.from(bySource.values())
          .sort((a, b) => b.total_tokens - a.total_tokens)
          .map(({ dayKeys, ...src }) => ({ ...src, days_active: dayKeys.size })),
      });
      return true;
    }

    // --- usage-hourly (stub for day-view) ---
    if (p === "/functions/tokentracker-usage-hourly") {
      const { rows, scope, excludedSources } = await scopedQueueRows(qp, url, inWindow);
      json(res, withUsageScope(await buildUsageHourlyPayload(rows, url), scope, excludedSources));
      return true;
    }

    // --- usage-monthly (stub for trend view) ---
    if (p === "/functions/tokentracker-usage-monthly") {
      const { rows, scope, excludedSources } = await scopedQueueRows(qp, url, inWindow);
      json(res, withUsageScope(await buildUsageMonthlyPayload(rows, url), scope, excludedSources));
      return true;
    }

    return false;
  };
}

module.exports = {
  createLocalApiHandler,
  localSyncWarnings,
  resolveQueuePath,
  // Exported for cross-consumer tests (pricing + native contract lock).
  MODEL_PRICING,
  getModelPricing,
  computeRowCost,
  ensurePricingLoaded,
  normalizeQueueRow,
  getOrCreateMachineId,
  getSystemDeviceName,
};
