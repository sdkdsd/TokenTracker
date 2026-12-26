"use strict";

const { reasoningFoldsIntoOutput } = require("./pricing");

// One formatter per query. Constructing a new Intl.DateTimeFormat for each
// minute of each transcript made date filtering slower than reading the index.
function dayResolver({ timeZone, offsetMinutes } = {}) {
  const offset = Number.isFinite(offsetMinutes) ? offsetMinutes * 60000 : 0;
  let formatter;
  if (timeZone) {
    try {
      formatter = new Intl.DateTimeFormat("en-CA", {
        timeZone, year: "numeric", month: "2-digit", day: "2-digit",
      });
    } catch { /* Fall back to the UTC offset supplied by the client. */ }
  }
  const memo = new Map();
  return (value) => {
    if (value == null || value === "") return "";
    const ms = typeof value === "number" ? value : Date.parse(value);
    if (!Number.isFinite(ms)) return "";
    if (!formatter) return new Date(ms + offset).toISOString().slice(0, 10);
    const key = Math.floor(ms / 60000);
    if (memo.has(key)) return memo.get(key);
    const parts = formatter.formatToParts(ms);
    const part = (name) => parts.find((p) => p.type === name)?.value;
    const day = part("year") + "-" + part("month") + "-" + part("day");
    if (memo.size < 8192) memo.set(key, day);
    return day;
  };
}

const positive = (n) => Number.isFinite(n) && n > 0 ? n : 0;
const output = (source, usage) => positive(usage.output_tokens) +
  (reasoningFoldsIntoOutput({ source }) ? 0 : positive(usage.reasoning_output_tokens));

function sample() {
  return { output_tokens: 0, duration_ms: 0, sample_count: 0 };
}
function addSample(dest, tokens, ms, n) {
  if (!positive(tokens) || !positive(ms) || !Number.isSafeInteger(n) || n <= 0 || ms > n * 3600000) return;
  dest.output_tokens += tokens;
  dest.duration_ms += ms;
  dest.sample_count += n;
}

// Queue rows describe aggregate consumption, never request timing. They
// enumerate untimed providers and expose missing coverage, but do not supply
// the numerator, the denominator, or a fabricated request count.
function summarizeGenerationSpeed(sessions, options = {}) {
  const { from = "", to = "", source, model, usageRows = [], excludedSources = [] } = options;
  const excluded = new Set(excludedSources || []);
  const day = dayResolver(options);
  const profile = options.profile?.trim().toLowerCase();
  const inWindow = (value) => {
    if (!options.inWindow) return true;
    const ms = typeof value === "number" ? value : Date.parse(value);
    if (!Number.isFinite(ms)) return false;
    // Scope completed samples to the same UTC half-hour as the usage ledger.
    return options.inWindow({ hour_start: new Date(Math.floor(ms / 1800000) * 1800000).toISOString() });
  };
  const wanted = (src, name) => (!source || source === "all" || source === src) &&
    (!model || model === "all" || model === name) && !excluded.has(src) && (!profile || src === profile);
  const matches = (timestamp) => {
    const date = day(timestamp);
    return date && inWindow(timestamp) && (!from || date >= from) && (!to || date <= to);
  };

  const groups = new Map();
  function get(src, name) {
    const key = src + "\0" + name;
    if (!groups.has(key)) {
      groups.set(key, { source: src, model: name, requests: 0, output: 0, ledger: 0,
        decode: sample(), end_to_end: sample() });
    }
    return groups.get(key);
  }
  for (const usage of usageRows) {
    const name = usage.model || "unknown";
    if (!wanted(usage.source, name) || !matches(usage.hour_start)) continue;
    const group = get(usage.source, name);
    group.ledger += output(usage.source, usage);
  }

  let undated = 0;
  for (const row of sessions || []) {
    const rowSource = row.profile_source || row.source;
    const dated = new Map();
    for (const bucket of row.usage_buckets || []) {
      const name = bucket.model || row.model || "unknown";
      const src = bucket.profile_source || rowSource;
      const n = positive(bucket.usage_events);
      const bucketDay = day(bucket.timestamp);
      if (!bucketDay) continue;
      dated.set(name, (dated.get(name) || 0) + n);
      if (!wanted(src, name) || !inWindow(bucket.timestamp) || (from && bucketDay < from) || (to && bucketDay > to)) continue;
      const group = get(src, name);
      group.requests += n;
      group.output += output(src, bucket);
      const timing = bucket.performance;
      addSample(group.end_to_end, timing?.estimated_output_tokens,
        timing?.estimated_duration_ms, timing?.estimated_request_count);
      addSample(group.decode, bucket.decode_output_tokens, bucket.decode_duration_ms, bucket.decode_request_count);
    }
    // Requests with no calendar timestamp cannot be attributed to a selected
    // day. Report them separately, and include them as unknown in All time.
    for (const usage of row.model_usage || []) {
      const name = usage.model || "unknown";
      const src = rowSource;
      if (!wanted(src, name)) continue;
      const missing = Math.max(0, positive(usage.usage_events) - (dated.get(name) || 0));
      undated += missing;
      if (missing && !from && !to && !options.inWindow) {
        const group = get(src, name);
        group.requests += missing;
        group.output += Math.max(0, output(src, usage) - (row.usage_buckets || [])
          .filter((b) => b.model === name && day(b.timestamp)).reduce((sum, b) => sum + output(src, b), 0));
      }
    }
  }

  const rows = [];
  for (const group of groups.values()) {
    // Expose two independent ratios when both types occur. Each request
    // enters at most one numerator, with the same group coverage denominator.
    const kinds = ["decode", "end_to_end"].filter((kind) => group[kind].sample_count);
    if (!kinds.length) kinds.push("unknown");
    for (const kind of kinds) {
      const selected = group[kind] || sample();
      const total = group.requests || null;
      rows.push({
        source: group.source, model: group.model, kind, ...selected,
        tokens_per_second: selected.duration_ms > 0 ? selected.output_tokens * 1000 / selected.duration_ms : null,
        total_requests: total,
        observed_output_tokens: group.ledger || group.output,
        coverage: total && total >= selected.sample_count ? selected.sample_count / total : null,
      });
    }
  }
  rows.sort((a, b) => b.observed_output_tokens - a.observed_output_tokens ||
    a.source.localeCompare(b.source) || a.model.localeCompare(b.model));
  return { from, to, rows, undated_requests: undated, skipped_files: (sessions?.skippedFiles || 0) + (sessions?.incompleteDirs?.length || 0) };
}

module.exports = { summarizeGenerationSpeed, dayResolver };
