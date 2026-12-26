import { useCallback, useEffect, useState } from "react";
import { formatDateUTC } from "../lib/date-range";
import { getLocalDayKey, getTimeZoneCacheKey } from "../lib/timezone";
import {
  getUsageDaily,
  getUsageSummary,
} from "../lib/api";
import { useLatestRequestGuard } from "./use-latest-request-guard";
import { touchLocalStorageCacheKey } from "../lib/local-storage-lru";

// Bounds the per-range response cache keys (they embed from/to/tz/device, so
// every period/device switch mints one) — see lib/local-storage-lru.ts.
const USAGE_CACHE_INDEX_KEY = "tokentracker.usage-cache-index";
const USAGE_CACHE_MAX_ENTRIES = 24;

export function useUsageData({
  baseUrl,
  from,
  to,
  includeDaily = true,
  includeSummary = true,
  cacheKey,
  timeZone,
  tzOffsetMinutes,
  now,
  localRevision = 0,
  deviceId = null,
  timeWindow,
  profile,
}: any = {}) {
  const [daily, setDaily] = useState<any[]>([]);
  const [summary, setSummary] = useState<any | null>(null);
  const [syncWarnings, setSyncWarnings] = useState<string[]>([]);
  const [rolling, setRolling] = useState<any | null>(null);
  const [source, setSource] = useState<string>("edge");
  const [fetchedAt, setFetchedAt] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const cacheAllowed = Boolean(cacheKey);

  const deviceScope = `${deviceId || "all"}${timeWindow ? `.timeWindow.${timeWindow}` : ""}${profile ? `.profile.${profile}` : ""}`;
  const storageKey = (() => {
    if (!cacheKey) return null;
    const host = safeHost(baseUrl) || "default";
    const dataKey = includeDaily
      ? includeSummary ? "daily-summary" : "daily-only"
      : "summary";
    const tzKey = getTimeZoneCacheKey({ timeZone, offsetMinutes: tzOffsetMinutes });
    return `tokentracker.usage.${cacheKey}.local.${host}.${from}.${to}.${dataKey}.${tzKey}.${deviceScope}${!localRevision ? "" : `.r${localRevision}`}`;
  })();

  const readCache = useCallback(() => {
    if (!storageKey || typeof window === "undefined") return null;
    try {
      const raw = window.localStorage.getItem(storageKey);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      const hasRequestedData = includeSummary
        ? Boolean(parsed?.summary)
        : Array.isArray(parsed?.daily);
      if (!parsed || !hasRequestedData) return null;
      touchLocalStorageCacheKey(USAGE_CACHE_INDEX_KEY, storageKey, USAGE_CACHE_MAX_ENTRIES);
      return parsed;
    } catch (_e) {
      return null;
    }
  }, [includeSummary, storageKey]);

  const writeCache = useCallback(
    (payload: any) => {
      if (!storageKey || typeof window === "undefined") return;
      try {
        window.localStorage.setItem(storageKey, JSON.stringify(payload));
        touchLocalStorageCacheKey(USAGE_CACHE_INDEX_KEY, storageKey, USAGE_CACHE_MAX_ENTRIES);
      } catch (_e) {
        // ignore write errors (quota/private mode)
      }
    },
    [storageKey],
  );

  const clearCache = useCallback(() => {
    if (!storageKey || typeof window === "undefined") return;
    try {
      window.localStorage.removeItem(storageKey);
    } catch (_e) {
      // ignore remove errors (quota/private mode)
    }
  }, [storageKey]);

  const beginRequest = useLatestRequestGuard([
    baseUrl,
    from,
    to,
    includeDaily,
    includeSummary,
    localRevision,
    deviceId,
    timeWindow,
    profile,
    timeZone,
    tzOffsetMinutes,
    cacheAllowed,
  ]);

  const refresh = useCallback(async () => {
    const isCurrent = beginRequest();
    if (!isCurrent()) return;
    const dailyFetcher = getUsageDaily;
    const summaryFetcher = getUsageSummary;
    setLoading(true);
    setError(null);
    try {
      let dailyRes = null;
      let summaryRes = null;
      if (includeDaily) {
        if (includeSummary) {
          const [dailyResult, summaryResult] = await Promise.allSettled([
            dailyFetcher({
              baseUrl,
              from,
              to,
              device: deviceId,
              timeWindow,
              profile,
              timeZone,
              tzOffsetMinutes,
            }),
            summaryFetcher({
              baseUrl,
              from,
              to,
              device: deviceId,
              timeWindow,
              profile,
              timeZone,
              tzOffsetMinutes,
              rolling: true,
            }),
          ]);
          if (dailyResult.status === "rejected") throw dailyResult.reason;
          dailyRes = dailyResult.value;
          summaryRes = summaryResult.status === "fulfilled" ? summaryResult.value : null;
        } else {
          dailyRes = await dailyFetcher({
            baseUrl,
            from,
            to,
            device: deviceId,
            timeWindow,
            profile,
            timeZone,
            tzOffsetMinutes,
          });
        }
      } else if (includeSummary) {
        summaryRes = await summaryFetcher({
          baseUrl,
          from,
          to,
          device: deviceId,
          timeWindow,
          profile,
          timeZone,
          tzOffsetMinutes,
          rolling: true,
        });
      }

      let nextDaily = includeDaily && Array.isArray(dailyRes?.data) ? dailyRes.data : [];
      if (includeDaily) {
        nextDaily = fillDailyGaps(nextDaily, from, to, {
          timeZone,
          offsetMinutes: tzOffsetMinutes,
          now,
        });
      }
      let nextSummary = includeSummary
        ? summaryRes?.totals || dailyRes?.summary?.totals || null
        : null;
      let nextRolling = includeSummary
        ? summaryRes?.rolling || dailyRes?.summary?.rolling || null
        : null;
      if (includeSummary && includeDaily && !nextSummary && !summaryRes) {
        try {
          const fallback = await summaryFetcher({
            baseUrl,
            from,
            to,
            device: deviceId,
            timeWindow,
            profile,
            timeZone,
            tzOffsetMinutes,
            rolling: true,
          });
          summaryRes = fallback;
          nextSummary = fallback?.totals || null;
          nextRolling = fallback?.rolling || nextRolling;
        } catch (_e) {
          // Ignore summary fallback errors when daily data is available.
        }
      }
      const nowIso = new Date().toISOString();

      if (!isCurrent()) return;

      setDaily(nextDaily);
      setSummary(nextSummary);
      // Warnings describe the most recent completed local scan. Never cache
      // them with a date range or display a path from a diagnostic message.
      if (includeSummary && summaryRes) {
        const codes = summaryRes.sync_warnings;
        setSyncWarnings(Array.isArray(codes)
          ? ["qoder_unreadable", "cursor_export_failed"].filter(code => codes.includes(code))
          : []);
      }
      setRolling(nextRolling);
      setSource("edge");
      setFetchedAt(nowIso);

      if ((nextSummary || (!includeSummary && includeDaily)) && cacheAllowed) {
        writeCache({
          summary: nextSummary,
          rolling: nextRolling,
          daily: nextDaily,
          from,
          to,
          includeDaily,
          includeSummary,
          fetchedAt: nowIso,
        });
      } else if (!cacheAllowed) {
        clearCache();
      }
    } catch (e) {
      if (!isCurrent()) return;
      if (cacheAllowed) {
        const cached = readCache();
        if (cached?.summary || (!includeSummary && Array.isArray(cached?.daily))) {
          setSummary(cached.summary);
          setRolling(cached.rolling || null);
          const cachedDaily = Array.isArray(cached.daily) ? cached.daily : [];
          const filledDaily = includeDaily
            ? fillDailyGaps(cachedDaily, cached.from || from, cached.to || to, {
                timeZone,
                offsetMinutes: tzOffsetMinutes,
                now,
              })
            : cachedDaily;
          setDaily(filledDaily);
          setSource("cache");
          setFetchedAt(cached.fetchedAt || null);
          setError(null);
        } else {
          const err = e as any;
          setError(err?.message || String(err));
          setDaily([]);
          setSummary(null);
          setRolling(null);
          setSource("edge");
          setFetchedAt(null);
        }
      } else {
        const err = e as any;
        setError(err?.message || String(err));
        setDaily([]);
        setSummary(null);
        setRolling(null);
        setSource("edge");
        setFetchedAt(null);
      }
    } finally {
      if (isCurrent()) setLoading(false);
    }
  }, [
    baseUrl,
    from,
    includeDaily,
    includeSummary,
    cacheAllowed,
    now,
    readCache,
    timeZone,
    to,
    tzOffsetMinutes,
    clearCache,
    writeCache,
    localRevision,
    deviceId,
    timeWindow,
    profile,
    beginRequest,
  ]);

  useEffect(() => {
    if (!cacheAllowed) {
      clearCache();
      setDaily([]);
      setSummary(null);
      setRolling(null);
      setError(null);
      setSource("edge");
      setFetchedAt(null);
    } else {
      const cached = readCache();
      if (cached?.summary || (!includeSummary && Array.isArray(cached?.daily))) {
        setSummary(cached.summary);
        setRolling(cached.rolling || null);
        const cachedDaily = Array.isArray(cached.daily) ? cached.daily : [];
        const filledDaily = includeDaily
          ? fillDailyGaps(cachedDaily, cached.from || from, cached.to || to, {
              timeZone,
              offsetMinutes: tzOffsetMinutes,
              now,
            })
          : cachedDaily;
        setDaily(filledDaily);
        setSource("cache");
        setFetchedAt(cached.fetchedAt || null);
        setError(null);
      } else {
        // The selected range has no matching cache. Remove the previous
        // range immediately so its numbers never render under the new tab.
        setDaily([]);
        setSummary(null);
        setRolling(null);
        setSource("edge");
        setFetchedAt(null);
        setError(null);
      }
    }
    setLoading(true);
    refresh();
  }, [
    readCache,
    refresh,
    cacheAllowed,
    clearCache,
    includeSummary,
  ]);

  // Auto-refresh when the dashboard regains focus / becomes visible again.
  // Usage data otherwise only re-fetches on param changes, so a left-open
  // dashboard never picks up usage that synced after page load — the user had
  // to manually reload (the "open dashboard shows stale numbers" report).
  // Upload itself is already near-real-time (the notify hook runs `sync` at
  // most every ~20s); this closes the *display* refresh gap. Throttled so
  // rapid window switches don't hammer the edge.
  useEffect(() => {
    if (typeof window === "undefined" || typeof document === "undefined") return;
    const MIN_GAP_MS = 15_000;
    let lastAt = Date.now(); // mount already fired the initial fetch above
    const maybeRefresh = () => {
      if (document.visibilityState !== "visible") return;
      const nowMs = Date.now();
      if (nowMs - lastAt < MIN_GAP_MS) return;
      lastAt = nowMs;
      void refresh();
    };
    window.addEventListener("focus", maybeRefresh);
    document.addEventListener("visibilitychange", maybeRefresh);
    return () => {
      window.removeEventListener("focus", maybeRefresh);
      document.removeEventListener("visibilitychange", maybeRefresh);
    };
  }, [refresh]);

  return {
    daily,
    summary,
    syncWarnings,
    rolling,
    source,
    fetchedAt,
    loading,
    error,
    refresh,
  };
}

function safeHost(baseUrl: any) {
  try {
    const u = new URL(baseUrl);
    return u.host;
  } catch (_e) {
    return null;
  }
}

function parseUtcDate(yyyyMmDd: any) {
  if (!yyyyMmDd) return null;
  const raw = String(yyyyMmDd).trim();
  const parts = raw.split("-");
  if (parts.length !== 3) return null;
  const y = Number(parts[0]);
  const m = Number(parts[1]) - 1;
  const d = Number(parts[2]);
  if (!Number.isFinite(y) || !Number.isFinite(m) || !Number.isFinite(d)) {
    return null;
  }
  const dt = new Date(Date.UTC(y, m, d));
  if (!Number.isFinite(dt.getTime())) return null;
  return formatDateUTC(dt) === raw ? dt : null;
}

function addUtcDays(date: Date, days: number) {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + days));
}

function fillDailyGaps(
  rows: any[],
  from: any,
  to: any,
  { timeZone, offsetMinutes, now }: any = {},
) {
  const start = parseUtcDate(from);
  const end = parseUtcDate(to);
  if (!start || !end || end < start) return Array.isArray(rows) ? rows : [];

  const baseDate = now instanceof Date && Number.isFinite(now.getTime()) ? now : new Date();
  const todayKey = getLocalDayKey({ timeZone, offsetMinutes, date: baseDate });
  const today = parseUtcDate(todayKey);
  const todayTime = today ? today.getTime() : baseDate.getTime();

  const byDay = new Map();
  for (const row of rows || []) {
    if (row?.day) byDay.set(row.day, row);
  }

  const filled = [];
  for (let cursor = start; cursor <= end; cursor = addUtcDays(cursor, 1)) {
    const day = formatDateUTC(cursor);
    const existing = byDay.get(day);
    const isFuture = cursor.getTime() > todayTime;
    if (existing) {
      filled.push({ ...existing, missing: false, future: isFuture });
      continue;
    }
    filled.push({
      day,
      total_tokens: null,
      billable_total_tokens: null,
      input_tokens: null,
      cached_input_tokens: null,
      output_tokens: null,
      reasoning_output_tokens: null,
      missing: !isFuture,
      future: isFuture,
    });
  }

  return filled;
}
