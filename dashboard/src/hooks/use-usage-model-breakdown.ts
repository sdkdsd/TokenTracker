import { useCallback, useEffect, useMemo, useState } from "react";
import { getTimeZoneCacheKey } from "../lib/timezone";
import { getUsageModelBreakdown } from "../lib/api";
import { useLatestRequestGuard } from "./use-latest-request-guard";

export function useUsageModelBreakdown({
  baseUrl,
  from,
  to,
  cacheKey,
  timeZone,
  tzOffsetMinutes,
  localRevision = 0,
  deviceId = null,
  timeWindow,
  profile,
}: any = {}) {
  const [breakdown, setBreakdown] = useState<any | null>(null);
  const [source, setSource] = useState<string>("edge");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const cacheAllowed = Boolean(cacheKey);

  const storageKey = useMemo(() => {
    if (!cacheKey) return null;
    const host = safeHost(baseUrl) || "default";
    const tzKey = getTimeZoneCacheKey({ timeZone, offsetMinutes: tzOffsetMinutes });
    return `tokentracker.modelBreakdown.${cacheKey}.local.${host}.${from}.${to}.${tzKey}.${deviceId || "all"}${timeWindow ? `.timeWindow.${timeWindow}` : ""}${profile ? `.profile.${profile}` : ""}${!localRevision ? "" : `.r${localRevision}`}`;
  }, [baseUrl, cacheKey, deviceId, timeWindow, profile, from, timeZone, to, tzOffsetMinutes, localRevision]);

  const readCache = useCallback(() => {
    if (!storageKey || typeof window === "undefined") return null;
    try {
      const raw = window.localStorage.getItem(storageKey);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (!parsed || !parsed.breakdown) return null;
      return parsed;
    } catch (_e) {
      return null;
    }
  }, [storageKey]);

  const writeCache = useCallback(
    (payload: any) => {
      if (!storageKey || typeof window === "undefined") return;
      try {
        window.localStorage.setItem(storageKey, JSON.stringify(payload));
      } catch (_e) {
        // ignore write errors
      }
    },
    [storageKey],
  );

  const clearCache = useCallback(() => {
    if (!storageKey || typeof window === "undefined") return;
    try {
      window.localStorage.removeItem(storageKey);
    } catch (_e) {
      // ignore remove errors
    }
  }, [storageKey]);

  const beginRequest = useLatestRequestGuard([
    baseUrl,
    from,
    to,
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
    const breakdownFetcher = getUsageModelBreakdown;
    setLoading(true);
    setError(null);
    try {
      const res = await breakdownFetcher({
        baseUrl,
        from,
        to,
        device: deviceId,
        timeWindow,
        profile,
        timeZone,
        tzOffsetMinutes,
      });
      if (!isCurrent()) return;
      setBreakdown(res || null);
      setSource("edge");
      if (res && cacheAllowed) {
        writeCache({ breakdown: res, fetchedAt: new Date().toISOString() });
      } else if (!cacheAllowed) {
        clearCache();
      }
    } catch (e) {
      if (!isCurrent()) return;
      if (cacheAllowed) {
        const cached = readCache();
        if (cached?.breakdown) {
          setBreakdown(cached.breakdown);
          setSource("cache");
          setError(null);
        } else {
          setBreakdown(null);
          setSource("edge");
          const err = e as any;
          setError(err?.message || String(err));
        }
      } else {
        setBreakdown(null);
        setSource("edge");
        const err = e as any;
        setError(err?.message || String(err));
      }
    } finally {
      if (isCurrent()) setLoading(false);
    }
  }, [
    baseUrl,
    from,
    cacheAllowed,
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
      setBreakdown(null);
      setSource("edge");
      setError(null);
    } else {
      const cached = readCache();
      if (cached?.breakdown) {
        setBreakdown(cached.breakdown);
        setSource("cache");
        setError(null);
      } else {
        // Provider cards must never keep the previous range's breakdown.
        setBreakdown(null);
        setSource("edge");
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
  ]);

  return {
    breakdown,
    source,
    loading,
    error,
    refresh,
  };
}

function safeHost(baseUrl: any) {
  try {
    const url = new URL(baseUrl);
    return url.host;
  } catch (_e) {
    return null;
  }
}
