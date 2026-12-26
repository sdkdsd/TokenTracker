import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { applyOverviewRangeToSearchParams, parseOverviewRangeFromSearch, readOverviewPeriod } from "../lib/overview-period-pref";
import { buildProfileOptions, mergeKnownProfiles, profileSourceIds } from "../lib/profile-filter";
import { yearTrendRows } from "../lib/trend-stats";
import { useActivityHeatmap } from "../hooks/use-activity-heatmap.js";
import { useDashboardCardOrder } from "../hooks/use-dashboard-card-order.js";
import { useProjectUsageSummary } from "../hooks/use-project-usage-summary";
import { useTrendData } from "../hooks/use-trend-data.js";
import { useUsageData } from "../hooks/use-usage-data.js";
import { useUsageModelBreakdown } from "../hooks/use-usage-model-breakdown.js";
import { copy } from "../lib/copy";
import { useLocale } from "../hooks/useLocale.js";
import { useCurrency } from "../hooks/useCurrency.js";
import { useTokenFormat } from "../hooks/useTokenFormat.js";
import { TOKEN_FORMAT_MODES } from "../lib/token-format.js";
import { getDetailsSortColumns, sortDailyRows } from "../lib/daily";
import { getRangeForPeriod } from "../lib/date-range";
import { DETAILS_PAGE_SIZE, paginateRows, trimLeadingZeroMonths } from "../lib/details";
import {
  toDisplayNumber,
} from "../lib/format";
import { formatSummaryCost } from "../lib/summary-cost";
import { isNativeWindowsApp } from "../lib/native-bridge";
import { startLocalUsageAutoRefresh } from "../lib/local-usage-auto-refresh";
import { buildDailyBreakdownRange, selectDailyBreakdownRows } from "../lib/daily-breakdown";
import { buildFleetData, buildTopModels, resolveDisplayTokens } from "../lib/model-breakdown";
import { isScreenshotModeEnabled } from "../lib/screenshot-mode";
import {
  formatTimeZoneLabel,
  formatTimeZoneShortLabel,
  getBrowserTimeZone,
  getBrowserTimeZoneOffsetMinutes,
  getLocalDayKey,
} from "../lib/timezone";
import {
  invalidateSessionInsightsCache,
  triggerLocalSync,
} from "../lib/api";
import { ActivityHeatmap } from "../ui/dashboard/components/ActivityHeatmap.jsx";
import { DashboardView } from "../ui/dashboard/views/DashboardView.jsx";
import { useLocalDevices } from "../hooks/use-local-devices.js";
import { DeviceUsageCard } from "../ui/dashboard/components/DeviceUsageCard.jsx";
import { formatDeviceLabel } from "../lib/device-label.js";
import { localDeviceUsage } from "../lib/local-usage-transfer";
import { ShareModal } from "../ui/share/ShareModal";
import { useShareCardData } from "../ui/share/use-share-card-data";
import { runSingleFlight } from "../lib/single-flight";
import {
  LOCAL_DASHBOARD_REFRESH_OPTIONS,
} from "../lib/dashboard-refresh";

const PERIODS = ["day", "week", "month", "total", "custom"];
const DETAILS_DATE_KEYS = new Set(["day", "hour", "month"]);
const DETAILS_PAGED_PERIODS = new Set(["day", "total", "custom"]);

// Default Overview card order — each column is dragged/persisted independently.
const LEFT_CARD_ORDER_DEFAULTS = [
  "statsPanel",
  "activityHeatmap",
  "deviceUsage",
  "trendMonitor",
  "qualityPerDollar",
  "sessionInsights",
];
const RIGHT_CARD_ORDER_DEFAULTS = ["usageOverview", "generationSpeed", "dataDetails"];

function hasUsageValue(value, level) {
  if (typeof level === "number" && level > 0) return true;
  if (typeof value === "bigint") return value > 0n;
  if (typeof value === "number") return Number.isFinite(value) && value > 0;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return false;
    if (/^[0-9]+$/.test(trimmed)) {
      try {
        return BigInt(trimmed) > 0n;
      } catch (_e) {
        return false;
      }
    }
    const numeric = Number(trimmed);
    return Number.isFinite(numeric) && numeric > 0;
  }
  return false;
}

function getBillableTotal(row) {
  if (!row) return null;
  return resolveDisplayTokens(row, null);
}

function getHeatmapValue(cell) {
  if (!cell) return null;
  return cell?.billable_total_tokens ?? cell?.value ?? cell?.total_tokens;
}

export function DashboardPage() {
  const baseUrl = window.location.origin;
  const cacheKey = "default";
  const [revision, setRevision] = useState(0);
  const [syncFailed, setSyncFailed] = useState(false);
  // Keep presets and the daily breakdown aligned across local midnight.
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const next = new Date();
    next.setHours(24, 0, 0, 250);
    const timer = setTimeout(() => setNow(new Date()), Math.max(1000, next.getTime() - Date.now()));
    return () => clearTimeout(timer);
  }, [now]);
  const { resolvedLocale } = useLocale();
  const { currency, rate } = useCurrency();
  const { mode: tokenFormatMode, setMode: setTokenFormatMode, formatTokens, formatTokensTooltip } = useTokenFormat();
  const [costModalOpen, setCostModalOpen] = useState(false);
  const screenshotMode = useMemo(() => {
    if (typeof window === "undefined") return false;
    return isScreenshotModeEnabled(window.location.search);
  }, []);
  const [shareModalOpen, setShareModalOpen] = useState(false);
  const [manualSyncLoading, setManualSyncLoading] = useState(false);
  const timeZone = useMemo(() => getBrowserTimeZone(), []);
  const tzOffsetMinutes = useMemo(() => getBrowserTimeZoneOffsetMinutes(), []);
  // The URL represents the range currently on screen. A clean launch
  // uses the saved preference without overwriting it when the user browses.
  const [searchParams, setSearchParams] = useSearchParams();
  const selectedRange = useMemo(() => parseOverviewRangeFromSearch(searchParams), [searchParams]);
  const [lastCustom, setLastCustom] = useState(null);
  const [customRangeOpen, setCustomRangeOpen] = useState(false);
  const custom = selectedRange?.period === "custom" ? selectedRange : lastCustom;
  const { from: customFrom, to: customTo, times: customTimes } = custom || {};
  const period = screenshotMode ? "total" : selectedRange?.period || readOverviewPeriod();
  const range = useMemo(() => {
    if (period === "custom" && customFrom && customTo) {
      return { from: customFrom, to: customTo };
    }
    return getRangeForPeriod(period, {
      timeZone,
      offsetMinutes: tzOffsetMinutes,
      now,
    });
  }, [now, period, timeZone, tzOffsetMinutes, customFrom, customTo]);
  const from = range.from;
  const to = range.to;

  const timeWindow = period === "custom" && customTimes
    ? `${from}T${customTimes.start}/${to}T${customTimes.end}` : "";
  const [selectedProfile, setSelectedProfile] = useState("");
  const [knownProfiles, setKnownProfiles] = useState([]);
  const [selectedDevice, setSelectedDevice] = useState(null);
  const { devices: activeDevices, accountSources, refresh: refreshDevices, currentDeviceId,
    loading: devicesLoading, revision: localRevision } = useLocalDevices({
    from, to, timeZone, tzOffsetMinutes, timeWindow, profile: selectedProfile,
  });
  const accountSourceRows = useMemo(
    () => accountSources.filter((row) => Number(row.total_tokens) > 0),
    [accountSources],
  );
  const showDeviceFilter = activeDevices.length >= 2;
  const showDeviceCard = showDeviceFilter;
  useEffect(() => {
    if (devicesLoading) return;
    if (!showDeviceFilter && !showDeviceCard) {
      if (selectedDevice !== null) setSelectedDevice(null);
      return;
    }
    if (selectedDevice && !activeDevices.some((d) => d.id === selectedDevice)) {
      setSelectedDevice(null);
    }
  }, [showDeviceFilter, showDeviceCard, activeDevices, selectedDevice, devicesLoading]);

  const deviceOptions = useMemo(() => {
    if (!showDeviceFilter) return [];
    const deviceEntries = activeDevices.map((d) => {
      const deviceLabel = formatDeviceLabel(d) || copy("dashboard.device_card.unnamed");
      const currentSuffix = d.isCurrent ? ` (${copy("dashboard.device_card.current")})` : "";
      return { value: d.id, label: `${deviceLabel}${currentSuffix}` };
    });
    return [
      { value: "", label: copy("dashboard.device_filter.all") },
      ...deviceEntries,
    ];
  }, [showDeviceFilter, activeDevices, resolvedLocale]);

  const deviceUsageData = localDeviceUsage(activeDevices, accountSourceRows, selectedDevice);
  const deviceUsageBlock = showDeviceCard ? (
    <DeviceUsageCard
      devices={deviceUsageData.devices}
      accountSources={deviceUsageData.accountSources}
      currentDeviceId={currentDeviceId}
      selectedDeviceId={selectedDevice || ""}
      onSelectDevice={(id) => setSelectedDevice(id || null)}
    />
  ) : null;

  const timeZoneLabel = useMemo(
    () => formatTimeZoneLabel({ timeZone, offsetMinutes: tzOffsetMinutes }),
    [timeZone, tzOffsetMinutes],
  );
  const timeZoneShortLabel = useMemo(
    () => formatTimeZoneShortLabel({ timeZone, offsetMinutes: tzOffsetMinutes }),
    [timeZone, tzOffsetMinutes],
  );
  const trendTimeZone = timeZone;
  const trendTzOffsetMinutes = tzOffsetMinutes;
  const trendTimeZoneLabel = timeZoneLabel;
  const todayKey = useMemo(
    () =>
      getLocalDayKey({
        timeZone,
        offsetMinutes: tzOffsetMinutes,
        date: now || new Date(),
      }),
    [now, timeZone, tzOffsetMinutes],
  );
  const dailyBreakdownRange = useMemo(() => {
    return buildDailyBreakdownRange({
      period,
      selectedFrom: from,
      selectedTo: to,
      todayKey,
    });
  }, [from, period, to, todayKey]);

  const {
    daily,
    summary,
    rolling,
    syncWarnings = [],
    loading: usageLoading,
    error: usageError,
    refresh: refreshUsage,
  } = useUsageData({
    baseUrl,
    from,
    to,
    includeDaily: period !== "total",
    cacheKey,
    timeZone,
    tzOffsetMinutes,
    now,
    localRevision,
    deviceId: selectedDevice,
    timeWindow,
    profile: selectedProfile,
  });
  const {
    daily: dailyBreakdownDaily,
    loading: dailyBreakdownLoading,
    refresh: refreshDailyBreakdown,
  } = useUsageData({
    baseUrl,
    from: dailyBreakdownRange.from,
    to: dailyBreakdownRange.to,
    includeDaily: true,
    includeSummary: false,
    cacheKey: cacheKey ? `${cacheKey}.daily-breakdown` : "daily-breakdown",
    timeZone,
    tzOffsetMinutes,
    now,
    localRevision,
    deviceId: selectedDevice,
    timeWindow,
    profile: selectedProfile,
  });

  const {
    breakdown: modelBreakdown,
    loading: modelBreakdownLoading,
    refresh: refreshModelBreakdown,
  } = useUsageModelBreakdown({
    baseUrl,
    from,
    to,
    cacheKey,
    timeZone,
    tzOffsetMinutes,
    localRevision,
    deviceId: selectedDevice,
    timeWindow,
    profile: selectedProfile,
  });

  useEffect(() => {
    if (selectedProfile) return;
    const ids = profileSourceIds((modelBreakdown?.sources || []).map((entry) => entry.source));
    if (ids.length) setKnownProfiles((previous) => mergeKnownProfiles(previous, ids));
  }, [modelBreakdown, selectedProfile]);
  const profileOptions = useMemo(() => buildProfileOptions(knownProfiles), [knownProfiles, resolvedLocale]);

  const [projectUsageLimit, setProjectUsageLimit] = useState(3);
  const {
    entries: projectUsageEntries,
    loading: projectUsageLoading,
    refresh: refreshProjectUsage,
  } = useProjectUsageSummary({
    baseUrl,
    from,
    to,
    timeZone,
    tzOffsetMinutes,
    timeWindow,
    profile: selectedProfile,
  });

  const shareDailyToTrend = period === "week" || period === "month";
  const useDailyTrend = period === "week" || period === "month";
  const visibleDaily = useMemo(() => {
    return daily.filter((row) => {
      if (row?.future) return false;
      if (!row?.day || !todayKey) return true;
      return String(row.day) <= String(todayKey);
    });
  }, [daily, todayKey]);
  const {
    rows: trendRows,
    from: trendFrom,
    to: trendTo,
    loading: trendLoading,
    refresh: refreshTrend,
  } = useTrendData({
    baseUrl,
    period,
    from,
    to,
    months: 24,
    cacheKey,
    timeZone: trendTimeZone,
    tzOffsetMinutes: trendTzOffsetMinutes,
    now,
    sharedRows: shareDailyToTrend ? daily : null,
    sharedRange: shareDailyToTrend ? { from, to } : null,
    localRevision,
    deviceId: selectedDevice,
    timeWindow,
    profile: selectedProfile,
  });

  // Stable useTrendData config handed to the zoom modal so it can hold its OWN
  // data instance for granularity drill-down (30min/Day/Month) without mutating
  // the dashboard's period/range state.
  const trendZoomConfig = useMemo(
    () => ({
      baseUrl,
      cacheKey,
      timeZone: trendTimeZone,
      tzOffsetMinutes: trendTzOffsetMinutes,
      now,
      localRevision,
      deviceId: selectedDevice,
      timeWindow,
      profile: selectedProfile,
    }),
    [
      baseUrl, cacheKey, trendTimeZone, trendTzOffsetMinutes, now,
      localRevision,
      selectedDevice,
      timeWindow,
      selectedProfile,
    ],
  );

  const {
    daily: heatmapDaily,
    heatmap,
    loading: heatmapLoading,
    refresh: refreshHeatmap,
  } = useActivityHeatmap({
    baseUrl,
    weeks: 52,
    cacheKey,
    timeZone,
    tzOffsetMinutes,
    now,
    localRevision,
    deviceId: selectedDevice,
    profile: selectedProfile,
  });
  const trendYearRows = useMemo(() => yearTrendRows(heatmap, heatmapDaily), [heatmap, heatmapDaily]);
  const canOpenSessions = !screenshotMode && !selectedProfile && (!selectedDevice || selectedDevice === currentDeviceId);
  const rememberTrend = useCallback(() => {
    // Only restore on back navigation to this particular range.
    window.history.replaceState({ ...window.history.state, trendScroll: window.scrollY }, "");
  }, []);
  const [savedScroll] = useState(() => window.history.state?.trendScroll);
  const restored = useRef(false);
  useEffect(() => {
    if (restored.current || trendLoading || !trendRows.length || !Number.isFinite(savedScroll)) return;
    const frame = window.requestAnimationFrame(() => {
      window.scrollTo(0, savedScroll);
      restored.current = true;
      const { trendScroll, ...state } = window.history.state || {};
      window.history.replaceState(state, "");
    });
    return () => window.cancelAnimationFrame(frame);
  }, [savedScroll, trendLoading, trendRows]);

  const detailsDateKey = useMemo(() => {
    if (period === "day") return "hour";
    if (period === "total") return "month";
    return "day";
  }, [period]);
  const detailsColumns = useMemo(() => getDetailsSortColumns(detailsDateKey), [detailsDateKey]);
  const dailyBreakdownDateKey = "day";
  const dailyBreakdownColumns = useMemo(() => getDetailsSortColumns(dailyBreakdownDateKey), []);
  const [sort, setSort] = useState(() => ({ key: "day", dir: "desc" }));
  useEffect(() => {
    setSort((prev) => {
      if (!DETAILS_DATE_KEYS.has(prev.key)) return prev;
      if (prev.key === detailsDateKey) return prev;
      return { key: detailsDateKey, dir: prev.dir };
    });
  }, [detailsDateKey]);
  const effectiveSort = useMemo(() => {
    if (DETAILS_DATE_KEYS.has(sort.key) && sort.key !== detailsDateKey) {
      return { ...sort, key: detailsDateKey };
    }
    return sort;
  }, [detailsDateKey, sort]);
  const detailsRows = useMemo(() => {
    if (period === "day") {
      return Array.isArray(trendRows) ? trendRows.filter((row) => row?.hour && !row?.future) : [];
    }
    if (period === "total") {
      const rows = Array.isArray(trendRows)
        ? trendRows.filter((row) => row?.month && !row?.future)
        : [];
      return trimLeadingZeroMonths(rows);
    }
    // 对于 week/month/all/today 等，优先使用 visibleDaily
    // 如果数据为空或全是 missing，回退到最近30天的 daily 数据
    const rows = visibleDaily;
    const hasActualData = rows.some((row) => !row?.missing && !row?.future);
    if (!hasActualData && daily.length > 0) {
      // 取最近30天有数据的记录
      return daily
        .filter((row) => !row?.future)
        .slice(-30)
        .filter((row) => row?.day);
    }
    return rows;
  }, [period, trendRows, visibleDaily, daily]);
  const sortedDetails = useMemo(
    () => sortDailyRows(detailsRows, effectiveSort),
    [detailsRows, effectiveSort],
  );
  const hasDetailsActual = useMemo(
    () => detailsRows.some((row) => !row?.missing && !row?.future),
    [detailsRows],
  );
  const detailsPageCount = useMemo(() => {
    if (!DETAILS_PAGED_PERIODS.has(period)) return 1;
    const count = Math.ceil(sortedDetails.length / DETAILS_PAGE_SIZE);
    return count > 0 ? count : 1;
  }, [period, sortedDetails.length]);
  const [detailsPage, setDetailsPage] = useState(0);
  useEffect(() => {
    if (!DETAILS_PAGED_PERIODS.has(period)) {
      setDetailsPage(0);
      return;
    }
    setDetailsPage((prev) => Math.min(prev, detailsPageCount - 1));
  }, [detailsPageCount, period]);
  useEffect(() => {
    if (!DETAILS_PAGED_PERIODS.has(period)) return;
    setDetailsPage(0);
  }, [period, sort.dir, sort.key, from, to, timeWindow, selectedDevice, selectedProfile]);
  const pagedDetails = useMemo(() => {
    if (!DETAILS_PAGED_PERIODS.has(period)) return sortedDetails;
    return paginateRows(sortedDetails, detailsPage, DETAILS_PAGE_SIZE);
  }, [detailsPage, period, sortedDetails]);

  // Regular periods show the last 30 calendar days. Total view uses the
  // selected history range and keeps the latest 30 observed days, so an idle
  // account does not look erased behind a screenful of missing rows.
  const dailyBreakdownRows = useMemo(() => {
    return selectDailyBreakdownRows(dailyBreakdownDaily, { period });
  }, [dailyBreakdownDaily, period]);
  const dailyBreakdownSort = useMemo(() => {
    if (DETAILS_DATE_KEYS.has(sort.key)) {
      return { ...sort, key: dailyBreakdownDateKey };
    }
    return sort;
  }, [sort]);
  const sortedDailyBreakdownRows = useMemo(
    () => sortDailyRows(dailyBreakdownRows, dailyBreakdownSort),
    [dailyBreakdownRows, dailyBreakdownSort],
  );
  const trendRowsForDisplay = useMemo(() => {
    if (useDailyTrend) return daily;
    if (period === "day") {
      return Array.isArray(trendRows) ? trendRows.filter((row) => row?.hour) : [];
    }
    return trendRows;
  }, [daily, period, trendRows, useDailyTrend]);
  const trendFromForDisplay = useDailyTrend ? from : trendFrom;
  const trendToForDisplay = useDailyTrend ? to : trendTo;

  function renderDetailCell(row, key) {
    if (row?.future) return "—";
    if (row?.missing) return copy("shared.status.unsynced");
    if (key.endsWith("_tokens")) {
      const value = key === "total_tokens" ? getBillableTotal(row) : row?.[key];
      return (
        <span title={formatTokensTooltip(value)}>
          {formatTokens(value)}
        </span>
      );
    }
    return toDisplayNumber(row?.[key]);
  }

  function renderDetailDate(row) {
    const raw = row?.[detailsDateKey];
    if (raw == null) return "";
    const value = String(raw);
    if (detailsDateKey === "hour") {
      const [datePart, timePart] = value.split("T");
      if (datePart && timePart) {
        return `${datePart} ${timePart.slice(0, 5)}`;
      }
    }
    return value;
  }

  function renderDailyBreakdownDate(row) {
    const raw = row?.[dailyBreakdownDateKey];
    return raw == null ? "" : String(raw);
  }

  function toggleSort(key) {
    setSort((prev) => {
      if (prev.key === key) return { key, dir: prev.dir === "asc" ? "desc" : "asc" };
      return { key, dir: "desc" };
    });
  }

  function ariaSortFor(key) {
    if (effectiveSort.key !== key) return "none";
    return effectiveSort.dir === "asc" ? "ascending" : "descending";
  }

  function sortIconFor(key) {
    if (effectiveSort.key !== key) return "";
    return effectiveSort.dir === "asc" ? "▲" : "▼";
  }

  function dailyAriaSortFor(key) {
    if (dailyBreakdownSort.key !== key) return "none";
    return dailyBreakdownSort.dir === "asc" ? "ascending" : "descending";
  }

  function dailySortIconFor(key) {
    if (dailyBreakdownSort.key !== key) return "";
    return dailyBreakdownSort.dir === "asc" ? "▲" : "▼";
  }

  const activeDays = useMemo(() => {
    const serverActive = Number(heatmap?.active_days);
    if (Number.isFinite(serverActive)) return serverActive;

    let count = 0;
    const seen = new Set();
    const considerDay = (day, value, level) => {
      if (typeof day !== "string" || !day) return;
      if (seen.has(day)) return;
      if (!hasUsageValue(value, level)) return;
      seen.add(day);
      count += 1;
    };

    if (Array.isArray(heatmapDaily)) {
      for (const row of heatmapDaily) {
        considerDay(row?.day, getBillableTotal(row));
      }
    }

    const weeks = Array.isArray(heatmap?.weeks) ? heatmap.weeks : [];
    for (const week of weeks) {
      for (const cell of Array.isArray(week) ? week : []) {
        const value = getHeatmapValue(cell);
        considerDay(cell?.day, value, cell?.level);
      }
    }

    return count;
  }, [heatmap?.active_days, heatmap?.weeks, heatmapDaily]);

  const setRange = useCallback((value) => {
    setSearchParams((params) => applyOverviewRangeToSearchParams(params, value), { replace: true, preventScrollReset: true });
  }, [setSearchParams]);

  const handlePeriodChange = useCallback((next) => {
    if (next === "custom") {
      setCustomRangeOpen(true);
      return;
    }
    if (selectedRange?.period === "custom") setLastCustom(selectedRange);
    setRange({ period: next });
    setCustomRangeOpen(false);
  }, [selectedRange, setRange]);

  const handleCustomRangeApply = useCallback((fromDate, toDate, times) => {
    setRange({ period: "custom", from: fromDate, to: toDate, times });
    setCustomRangeOpen(false);
  }, [setRange]);

  // Refreshes can originate from the manual button, a visibility event, and
  // the local queue watcher at nearly the same time.  Keep one in-flight
  // aggregate per dashboard context so those triggers do not fan out into
  // six duplicate endpoint requests (and invalidate each other's responses).
  const usageStatsFlightRef = useRef(null);
  const refreshContextKey = useMemo(
    () => [
      baseUrl || "",
      cacheKey || "",
      localRevision ?? "",
      period || "",
      from || "",
      to || "",
      todayKey || "",
      selectedDevice || "all",
      selectedProfile,
      timeWindow,
      timeZone || "",
      tzOffsetMinutes ?? "",
    ].join("\u001f"),
    [
      localRevision,
      baseUrl,
      cacheKey,
      from,
      period,
      selectedDevice,
      selectedProfile,
      timeWindow,
      timeZone,
      todayKey,
      to,
      tzOffsetMinutes,
    ],
  );

  const refreshUsageStats = useCallback(async () => {
    return runSingleFlight(usageStatsFlightRef, refreshContextKey, async () => {
      invalidateSessionInsightsCache();
      setRevision((value) => value + 1);
      await Promise.all([
        refreshUsage(),
        refreshHeatmap(),
        refreshTrend(),
        refreshModelBreakdown(),
        refreshProjectUsage(),
        refreshDailyBreakdown(),
        refreshDevices(),
      ]);
    });
  }, [
    refreshDailyBreakdown,
    refreshDevices,
    refreshHeatmap,
    refreshModelBreakdown,
    refreshProjectUsage,
    refreshTrend,
    refreshUsage,
    refreshContextKey,
  ]);

  // Hold the latest aggregate refresher in a ref so the mount / auto-refresh
  // effects below can call it WITHOUT listing it as a dependency.
  // `refreshUsageStats` changes identity whenever any child refresh callback
  // does — notably `refreshTrend`, whose identity flips on every new `daily`
  // array reference. If the effects depended on it, the local-reload effect
  // would re-fire a full refresh on every render, and each refresh mints a new
  // `daily`, closing an infinite usage-refresh loop (#360).
  const refreshUsageStatsRef = useRef(refreshUsageStats);
  useEffect(() => {
    refreshUsageStatsRef.current = refreshUsageStats;
  }, [refreshUsageStats]);

  const localReloadSyncPromiseRef = useRef(null);
  useEffect(() => {
    // The tray owns startup scans and the scan lock in a packaged app.
    if (isNativeWindowsApp()) {
      const refresh = () => refreshUsageStatsRef.current().catch(() => setSyncFailed(true));
      window.addEventListener("native:syncCompleted", refresh);
      return () => window.removeEventListener("native:syncCompleted", refresh);
    }
    if (!localReloadSyncPromiseRef.current) {
      localReloadSyncPromiseRef.current = triggerLocalSync({
        auto: true,
        background: true,
        allLocalSources: true,
      });
    }
    let active = true;
    localReloadSyncPromiseRef.current
      .then(() => {
        if (active) return refreshUsageStatsRef.current();
        return undefined;
      })
      .catch((error) => {
        if (active) console.warn("[DashboardPage] Reload sync failed:", error);
      });
    return () => {
      active = false;
    };
  }, []);

  // Pick up queue updates from other local processes while visible.
  useEffect(() => {
    const autoRefresh = startLocalUsageAutoRefresh({
      refresh: () => refreshUsageStatsRef.current(),
      onError: (error) =>
        console.warn("[DashboardPage] Automatic usage refresh failed:", error),
    });
    return () => autoRefresh.stop();
  }, []);

  const handleUsageRefresh = useCallback(async () => {
    setManualSyncLoading(true);
    try {
      setSyncFailed(false);
      await triggerLocalSync(LOCAL_DASHBOARD_REFRESH_OPTIONS);
      await refreshUsageStats();
    } catch (error) {
      setSyncFailed(true);
    } finally {
      setManualSyncLoading(false);
    }
  }, [refreshUsageStats]);

  const usageLoadingState =
    manualSyncLoading ||
    usageLoading ||
    dailyBreakdownLoading ||
    heatmapLoading ||
    trendLoading ||
    modelBreakdownLoading ||
    projectUsageLoading;
  const identityStartDate = useMemo(() => {
    let earliest = null;

    const considerDay = (day) => {
      if (typeof day !== "string" || !day) return;
      if (!earliest || day < earliest) earliest = day;
    };

    if (Array.isArray(heatmapDaily)) {
      for (const row of heatmapDaily) {
        if (!row?.day) continue;
        if (!hasUsageValue(getBillableTotal(row))) continue;
        considerDay(row.day);
      }
    }

    const weeks = Array.isArray(heatmap?.weeks) ? heatmap.weeks : [];
    for (const week of weeks) {
      for (const cell of Array.isArray(week) ? week : []) {
        if (!cell?.day) continue;
        const value = getHeatmapValue(cell);
        const level = cell?.level;
        if (!hasUsageValue(value, level)) continue;
        considerDay(cell.day);
      }
    }

    return earliest;
  }, [heatmap?.weeks, heatmapDaily]);

  const activityHeatmapBlock = (
    <ActivityHeatmap
      heatmap={heatmap}
      timeZoneLabel={timeZoneLabel}
      timeZoneShortLabel={timeZoneShortLabel}
      hideLegend={screenshotMode}
      defaultToLatestMonth={screenshotMode}
    />
  );

  const summaryLabel = copy("usage.summary.total");
  const hasSummary = summary != null;
  const summaryTotalTokens = hasSummary ? getBillableTotal(summary) : 0;
  const summaryValue = formatTokens(summaryTotalTokens);
  const toggleSummaryFormat = useCallback(() => {
    setTokenFormatMode(
      tokenFormatMode === TOKEN_FORMAT_MODES.COMPACT
        ? TOKEN_FORMAT_MODES.FULL
        : TOKEN_FORMAT_MODES.COMPACT,
    );
  }, [setTokenFormatMode, tokenFormatMode]);

  const displayTotalTokens = toDisplayNumber(summaryTotalTokens);
  const periodsForDisplay = useMemo(() => (screenshotMode ? [] : PERIODS), [screenshotMode]);

  const summaryCostValue = useMemo(
    () => formatSummaryCost(summary?.total_cost_usd, { modelBreakdown, currency, rate }),
    [summary?.total_cost_usd, modelBreakdown, currency, rate],
  );
  const summaryConversationsValue = useMemo(
    () => summary?.conversation_count ?? null,
    [summary?.conversation_count],
  );

  const fleetData = useMemo(
    () => buildFleetData(modelBreakdown, { copyFn: copy }),
    [modelBreakdown],
  );
  const rankedModels = useMemo(
    () => buildTopModels(modelBreakdown, { limit: Number.MAX_SAFE_INTEGER, copyFn: copy }),
    [modelBreakdown],
  );
  const topModels = useMemo(() => rankedModels.slice(0, 3), [rankedModels]);

  const shareCardData = useShareCardData({
    handle: copy("dashboard.identity.fallback"),
    startDate: identityStartDate,
    activeDays,
    summary,
    topModels: rankedModels,
    trendRows: trendRowsForDisplay,
    today: todayKey,
    costLabel: summaryCostValue,
    timeWindow,
    period,
    periodFrom: from,
    periodTo: to,
    heatmap,
    currency,
    exchangeRate: rate,
  });
  const openShareModal = useCallback(() => setShareModalOpen(true), []);
  const closeShareModal = useCallback(() => setShareModalOpen(false), []);

  const openCostModal = useCallback(() => setCostModalOpen(true), []);
  const closeCostModal = useCallback(() => setCostModalOpen(false), []);
  const costInfoEnabled = summaryCostValue && summaryCostValue !== "-" && fleetData.length > 0;

  const installSyncCmd = copy("dashboard.install.cmd.sync");
  const dailyEmptyTemplate = useMemo(
    () => copy("dashboard.daily.empty", { cmd: "{{cmd}}" }),
    [resolvedLocale],
  );
  const [dailyEmptyPrefix, dailyEmptySuffix] = useMemo(() => {
    const parts = dailyEmptyTemplate.split("{{cmd}}");
    if (parts.length === 1) return [dailyEmptyTemplate, ""];
    return [parts[0], parts.slice(1).join("{{cmd}}")];
  }, [dailyEmptyTemplate]);

  const dashboardCardOrder = useDashboardCardOrder(
    LEFT_CARD_ORDER_DEFAULTS,
    RIGHT_CARD_ORDER_DEFAULTS,
  );

  return (
    <>
    {(syncFailed || usageError) && <p role="alert" className="mx-6 mt-4 text-sm text-amber-700 dark:text-amber-300">{copy("local.sync_failed")}</p>}
    {syncWarnings.length > 0 && (
      <div role="status" className="mx-6 mt-4 text-sm text-amber-700 dark:text-amber-300">
        {syncWarnings.includes("qoder_unreadable") && <p>{copy("dashboard.sync.qoder_unreadable")}</p>}
        {syncWarnings.includes("cursor_export_failed") && <p>{copy("dashboard.sync.cursor_export_failed")}</p>}
      </div>
    )}
    <DashboardView
      revision={revision}
      copy={copy}
      onOpenShare={openShareModal}
      screenshotMode={screenshotMode}
      identityStartDate={identityStartDate}
      activeDays={activeDays}
      projectUsageEntries={projectUsageEntries}
      projectUsageLimit={projectUsageLimit}
      setProjectUsageLimit={setProjectUsageLimit}
      projectDetailQuery={{ from, to, timeZone, tzOffsetMinutes, timeWindow, profile: selectedProfile, device: selectedDevice, revision }}
      topModels={topModels}
      trendRowsForDisplay={trendRowsForDisplay}
      trendFromForDisplay={trendFromForDisplay}
      trendToForDisplay={trendToForDisplay}
      trendZoomConfig={trendZoomConfig}
      trendYearRows={trendYearRows}
      onSessionDrilldown={canOpenSessions ? rememberTrend : null}
      usageFrom={from}
      usageTo={to}
      period={period}
      trendTimeZoneLabel={trendTimeZoneLabel}
      activityHeatmapBlock={activityHeatmapBlock}
      periodsForDisplay={periodsForDisplay}
      setSelectedPeriod={handlePeriodChange}
      customFrom={customFrom}
      customTo={customTo}
      customTimes={customTimes}
      profileOptions={profileOptions}
      selectedProfile={selectedProfile}
      onProfileChange={setSelectedProfile}
      onCustomRangeApply={handleCustomRangeApply}
      customRangeOpen={customRangeOpen}
      onCustomRangeOpenChange={setCustomRangeOpen}
      summaryLabel={summaryLabel}
      summaryValue={summaryValue}
      hasSummary={hasSummary}
      summaryLoading={usageLoading}
      providersLoading={modelBreakdownLoading}
      summaryFullValue={displayTotalTokens}
      onToggleSummaryFormat={toggleSummaryFormat}
      summaryCostValue={summaryCostValue}
      summaryConversationsValue={summaryConversationsValue}
      rollingUsage={rolling}
      costInfoEnabled={costInfoEnabled}
      openCostModal={openCostModal}
      refreshAll={handleUsageRefresh}
      usageLoadingState={usageLoadingState}
      announceUsageLoading={manualSyncLoading}
      fleetData={fleetData}
      hasDetailsActual={hasDetailsActual}
      dailyEmptyPrefix={dailyEmptyPrefix}
      installSyncCmd={installSyncCmd}
      dailyEmptySuffix={dailyEmptySuffix}
      detailsColumns={detailsColumns}
      ariaSortFor={ariaSortFor}
      toggleSort={toggleSort}
      sortIconFor={sortIconFor}
      pagedDetails={pagedDetails}
      dailyBreakdownRows={period === "custom" ? pagedDetails : sortedDailyBreakdownRows}
      dailyBreakdownColumns={dailyBreakdownColumns}
      dailyBreakdownAriaSortFor={dailyAriaSortFor}
      dailyBreakdownSortIconFor={dailySortIconFor}
      dailyBreakdownDateKey={dailyBreakdownDateKey}
      detailsDateKey={detailsDateKey}
      renderDetailDate={renderDetailDate}
      renderDailyBreakdownDate={renderDailyBreakdownDate}
      renderDetailCell={renderDetailCell}
      DETAILS_PAGED_PERIODS={DETAILS_PAGED_PERIODS}
      detailsPageCount={detailsPageCount}
      detailsPage={detailsPage}
      setDetailsPage={setDetailsPage}
      costModalOpen={costModalOpen}
      closeCostModal={closeCostModal}
      deviceOptions={deviceOptions}
      selectedDevice={selectedDevice || ""}
      onDeviceChange={(v) => {
        setSelectedDevice(v || null);
      }}
      deviceUsageBlock={deviceUsageBlock}
      localHistoryOnly={activeDevices.some((device) => device.imported_at)}
      localHistoryRevision={localRevision}
      leftCardOrder={dashboardCardOrder.left.order}
      onLeftReorder={dashboardCardOrder.left.reorder}
      rightCardOrder={dashboardCardOrder.right.order}
      onRightReorder={dashboardCardOrder.right.reorder}
    />
    <ShareModal
      open={shareModalOpen}
      onClose={closeShareModal}
      data={shareCardData}
    />
    </>
  );
}
