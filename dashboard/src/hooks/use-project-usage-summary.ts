import { useCallback, useEffect, useState } from "react";
import { getProjectUsageSummary } from "../lib/api";
import { useLatestRequestGuard } from "./use-latest-request-guard";

// Always fetch the max the UI can show (TOP 10); the TOP 3/6/10 selector
// slices client-side so toggling it never refetches.
const FETCH_LIMIT = 10;

export function useProjectUsageSummary({
  baseUrl,
  from,
  to,
  source,
  timeZone,
  tzOffsetMinutes,
  timeWindow,
  profile,
}: any = {}) {
  const [entries, setEntries] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const beginRequest = useLatestRequestGuard([
    baseUrl,
    from,
    to,
    source,
    timeZone,
    tzOffsetMinutes,
    timeWindow,
    profile,
  ]);

  const refresh = useCallback(async () => {
    const isCurrent = beginRequest();
    if (!isCurrent()) return;
    setLoading(true);
    setError(null);
    try {
      const res = await getProjectUsageSummary({
        baseUrl,
        limit: FETCH_LIMIT,
        from,
        to,
        source,
        timeZone,
        tzOffsetMinutes,
        timeWindow,
        profile,
      });
      if (!isCurrent()) return;
      setEntries(Array.isArray(res?.entries) ? res.entries : []);
    } catch (err) {
      if (!isCurrent()) return;
      const message = (err as any)?.message || String(err);
      setError(message);
      setEntries([]);
    } finally {
      if (isCurrent()) setLoading(false);
    }
  }, [baseUrl, from, source, timeZone, to, tzOffsetMinutes, timeWindow, profile, beginRequest]);

  useEffect(() => {
    setEntries([]);
    setError(null);
    setLoading(true);
    refresh();
  }, [refresh]);

  return { entries, loading, error, refresh };
}
