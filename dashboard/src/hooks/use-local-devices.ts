import { useCallback, useEffect, useState } from "react";
import { useLatestRequestGuard } from "./use-latest-request-guard";
import { readLocalUsageDevices, LOCAL_USAGE_CHANGED_EVENT } from "../lib/local-usage-transfer";

export function useLocalDevices({ from, to, timeZone, tzOffsetMinutes, timeWindow, profile }: any = {}) {
  const [currentDeviceId, setCurrentDeviceId] = useState("");
  const [revision, setRevision] = useState(0);
  const [devices, setDevices] = useState<any[]>([]);
  const [accountSources, setAccountSources] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const beginRequest = useLatestRequestGuard([from, to, timeZone, tzOffsetMinutes, timeWindow, profile]);
  const refresh = useCallback(async () => {
    const isCurrent = beginRequest();
    setLoading(true);
    try {
      const res = await readLocalUsageDevices({ from, to, timeZone, tzOffsetMinutes, timeWindow, profile });
      if (!isCurrent()) return;
      setDevices(res?.devices || []);
      setAccountSources(res?.account_sources || []);
      setCurrentDeviceId(res?.current_device_id || "");
      setRevision(Number(res?.revision) || 0);
      setError(null);
    } catch (e: any) {
      if (!isCurrent()) return;
      setError(e?.message || String(e));
      setDevices([]);
      setAccountSources([]);
    } finally {
      if (isCurrent()) setLoading(false);
    }
  }, [from, to, timeZone, tzOffsetMinutes, timeWindow, profile, beginRequest]);

  useEffect(() => {
    window.addEventListener(LOCAL_USAGE_CHANGED_EVENT, refresh);
    refresh();
    return () => window.removeEventListener(LOCAL_USAGE_CHANGED_EVENT, refresh);
  }, [refresh]);

  return { devices, accountSources, currentDeviceId, loading, error, refresh, revision };
}
