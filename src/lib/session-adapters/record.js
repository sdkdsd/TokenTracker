"use strict";

const { mergePerformance } = require("../session-performance");

function count(value = 0) {
  if (!Number.isSafeInteger(value) || value < 0) throw new TypeError("Invalid token or event count");
  return value;
}

function timestamp(value) {
  if (value == null) return null;
  if (typeof value !== "string" || !/(Z|[+-]\d\d:\d\d)$/i.test(value) || !Number.isFinite(Date.parse(value))) {
    throw new TypeError("Expected an ISO timestamp with explicit time zone");
  }
  return new Date(value).toISOString();
}

// Accept per-request metadata only. Never spread an adapter's raw result
// into the index or the browser, even if it includes a prompt by mistake.
function makeRecord(source, record, api, usageSources) {
  const { id, parentId, project, events } = record;
  if (typeof id !== "string" || !id.trim() || !Array.isArray(events)) {
    throw new TypeError("A session needs an id and event array");
  }
  const precision = record.usage_precision;
  if (precision != null && !["reported", "estimated", "mixed", "unavailable"].includes(precision)) {
    throw new TypeError("Invalid session usage precision");
  }
  const profile = (value) => {
    if (value == null || value === source) return null;
    if (usageSources?.has(value)) return value;
    throw new TypeError("Invalid session usage source");
  };
  const profileSource = profile(record.profile_source);
  const bounds = api.emptyBounds();
  const tokens = api.emptyTotals();
  const models = new Map();
  const buckets = new Map();
  const seen = new Set();
  let performance = mergePerformance();
  for (const event of events) {
    if (typeof event.id !== "string" || !event.id) throw new TypeError("Missing usage event identity");
    if (seen.has(event.id)) continue;
    seen.add(event.id);
    const model = api.normalizeSessionModel(event.model) || "unknown";
    const when = timestamp(event.timestamp);
    if (when) api.updateBounds(bounds, when);
    const delta = api.emptyTotals();
    for (const field of Object.keys(delta)) {
      if (field !== "total_tokens") delta[field] = count(event[field]);
    }
    delta.total_tokens = count(Object.values(delta).reduce((sum, n) => sum + n, 0));
    if (!delta.total_tokens) continue;
    delta.usage_events = count(event.usage_events ?? 1);
    const usage = models.get(model) || { model, ...api.emptyTotals() };
    api.addTotals(tokens, delta);
    api.addTotals(usage, delta);
    models.set(model, usage);
    if (!when) continue;
    const minute = new Date(Math.floor(Date.parse(when) / 60000) * 60000).toISOString();
    const eventSource = event.profile_source == null ? profileSource : profile(event.profile_source);
    const key = minute + "\0" + model + "\0" + (eventSource || "");
    const bucket = buckets.get(key) || { model, timestamp: minute, ...api.emptyTotals() };
    if (eventSource || profileSource) bucket.profile_source = eventSource || source;
    api.addTotals(bucket, delta);
    buckets.set(key, bucket);
    const out = delta.output_tokens + delta.reasoning_output_tokens;
    const duration = event.decode_duration_ms ?? event.request_duration_ms;
    if (delta.usage_events !== 1 || event.completed !== true || !out || !Number.isFinite(duration) || duration <= 0 || duration > 3600000) continue;
    if (event.decode_duration_ms != null) {
      bucket.decode_output_tokens = (bucket.decode_output_tokens || 0) + out;
      bucket.decode_duration_ms = (bucket.decode_duration_ms || 0) + duration;
      bucket.decode_request_count = (bucket.decode_request_count || 0) + 1;
    } else {
      const sample = { estimated_output_tokens: out, estimated_duration_ms: duration, estimated_request_count: 1 };
      bucket.performance = mergePerformance(bucket.performance, sample);
      usage.performance = mergePerformance(usage.performance, sample);
      performance = mergePerformance(performance, sample);
    }
  }
  const ref = typeof project === "string" && project.trim() ? project.trim() : null;
  return api.finalizeRecord({
    ...(profileSource ? { profile_source: profileSource } : {}),
    ...(precision ? { usage_precision: precision, usage_is_incomplete: precision !== "reported" } : {}),
    version: api.version, source, session_hash: api.sessionHash(source, id), session_id: id,
    parent_session_id: typeof parentId === "string" ? parentId : null,
    title: api.cleanSessionTitle(record.title), project_ref: ref,
    project_key: ref ? api.projectKey(ref.replace(/\\/g, "/")) : "unknown",
    ...bounds, tokens, model: "unknown", model_usage: [...models.values()],
    performance, usage_buckets: [...buckets.values()], usage_events: tokens.usage_events || 0,
    turns: count(record.turns), edit_turns: count(record.edit_turns), retry_turns: count(record.retry_turns),
    subagent_calls: count(record.subagent_calls), tool_calls: count(record.tool_calls),
    model_calls: count(record.model_calls), tool_failures: count(record.tool_failures),
    error_count: count(record.error_count), provenance: { source: "local-session-log", confidence: precision && precision !== "reported" ? "partial" : "observed", content_retained: false },
  });
}

module.exports = { makeRecord };
