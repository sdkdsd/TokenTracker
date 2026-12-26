export const OVERVIEW_PERIOD_STORAGE_KEY = "tt.overviewPeriod";
export const OVERVIEW_PERIOD_CHANGED_EVENT = "tt:overview-period-changed";
export const DEFAULT_OVERVIEW_PERIOD = "month";
export const OVERVIEW_PERIODS = Object.freeze(["day", "week", "month", "total"]);

export function isOverviewPeriod(value) {
  return OVERVIEW_PERIODS.includes(value);
}

export function normalizeOverviewPeriod(value) {
  return isOverviewPeriod(value) ? value : DEFAULT_OVERVIEW_PERIOD;
}

export function readOverviewPeriod() {
  if (typeof window === "undefined") return DEFAULT_OVERVIEW_PERIOD;
  try {
    return normalizeOverviewPeriod(window.localStorage?.getItem(OVERVIEW_PERIOD_STORAGE_KEY));
  } catch (_error) {
    return DEFAULT_OVERVIEW_PERIOD;
  }
}

export function persistOverviewPeriod(value) {
  if (!isOverviewPeriod(value)) return readOverviewPeriod();
  if (typeof window === "undefined") return value;
  try {
    window.localStorage?.setItem(OVERVIEW_PERIOD_STORAGE_KEY, value);
  } catch (_error) {
    // localStorage can be unavailable in private/locked-down browser contexts.
  }
  if (typeof CustomEvent === "function") {
    try {
      window.dispatchEvent(new CustomEvent(OVERVIEW_PERIOD_CHANGED_EVENT, { detail: value }));
    } catch (_error) {
      // Ignore dispatch failures in restricted browser environments.
    }
  }
  return value;
}

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_HM_RE = /^(?:[01]\d|2[0-3]):(?:00|30)$/;

function isIsoDateParam(value) {
  if (typeof value !== "string" || !ISO_DATE_RE.test(value)) return false;
  const time = Date.parse(value + "T00:00:00Z");
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value;
}

function validTimes(from, to, start, end) {
  return TIME_HM_RE.test(start) && (TIME_HM_RE.test(end) || end === "24:00") &&
    (from !== to || start < end);
}

export function parseOverviewRangeFromSearch(search = "") {
  const params = search instanceof URLSearchParams ? search : new URLSearchParams(search || "");
  const period = params.get("period");
  if (period === "custom") {
    const start = params.get("start");
    const end = params.get("end");
    if (!isIsoDateParam(start) || !isIsoDateParam(end) || start > end) return null;
    const startTime = params.get("start_time");
    const endTime = params.get("end_time");
    const times = validTimes(start, end, startTime, endTime)
      ? { start: startTime, end: endTime }
      : null;
    return { period: "custom", from: start, to: end, times };
  }
  if (isOverviewPeriod(period)) {
    return { period, from: null, to: null, times: null };
  }
  return null;
}

export function applyOverviewRangeToSearchParams(searchParams, nextRange = {}) {
  const params = new URLSearchParams(searchParams);
  const { period, from, to, times } = nextRange || {};
  if (period === "custom") {
    if (!isIsoDateParam(from) || !isIsoDateParam(to) || from > to) return params;
    params.set("period", "custom");
    params.set("start", from);
    params.set("end", to);
    if (validTimes(from, to, times?.start, times?.end)) {
      params.set("start_time", times.start);
      params.set("end_time", times.end);
    } else {
      params.delete("start_time");
      params.delete("end_time");
    }
    return params;
  }
  if (isOverviewPeriod(period)) {
    params.set("period", period);
    params.delete("start");
    params.delete("end");
    params.delete("start_time");
    params.delete("end_time");
  }
  return params;
}
