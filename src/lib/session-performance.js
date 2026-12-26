"use strict";

const { canonicalUsage } = require("./codex-token-usage");

const SUM_FIELDS = [
  "estimated_output_tokens", "estimated_duration_ms", "estimated_request_count",
  "first_response_total_ms", "first_response_sample_count",
];
const MIN_OUTPUT = 200;
const MIN_DURATION_MS = 1000;
const MAX_DURATION_MS = 60 * 60 * 1000;
const SAME_FLUSH_MS = 100;

function nonNegative(value) {
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? number : 0;
}

function normalizePerformance(value) {
  const out = {
    estimated_output_tokens: nonNegative(value?.estimated_output_tokens),
    estimated_duration_ms: nonNegative(value?.estimated_duration_ms),
    estimated_request_count: nonNegative(value?.estimated_request_count),
    first_response_total_ms: nonNegative(value?.first_response_total_ms),
    first_response_sample_count: nonNegative(value?.first_response_sample_count),
  };
  out.estimated_tokens_per_second = out.estimated_request_count > 0 && out.estimated_output_tokens > 0 && out.estimated_duration_ms > 0
    ? out.estimated_output_tokens / (out.estimated_duration_ms / 1000) : null;
  out.first_response_ms = out.first_response_sample_count > 0
    ? out.first_response_total_ms / out.first_response_sample_count : null;
  return out;
}

function mergePerformance(...values) {
  const out = normalizePerformance();
  for (const value of values) {
    for (const field of SUM_FIELDS) out[field] += nonNegative(value?.[field]);
  }
  return normalizePerformance(out);
}

function timestampMs(value) {
  if (typeof value !== "string") return null;
  const number = Date.parse(value);
  return Number.isFinite(number) ? number : null;
}

function accumulator() {
  const total = normalizePerformance();
  const byModel = new Map();
  const byMinute = new Map();
  function add(model, delta, at, profile) {
    if (model && Number.isFinite(at)) {
      const key = Math.floor(at / 60000) + "\0" + model + (profile ? "\0" + profile : "");
      const sample = byMinute.get(key) || {};
      for (const field of SUM_FIELDS) {
        if (delta[field] !== undefined) sample[field] = (sample[field] || 0) + nonNegative(delta[field]);
      }
      byMinute.set(key, sample);
    }
    const usage = model ? byModel.get(model) || normalizePerformance() : null;
    for (const field of SUM_FIELDS) {
      const n = nonNegative(delta[field]);
      total[field] += n;
      if (usage) usage[field] += n;
    }
    if (usage) byModel.set(model, usage);
  }
  function request(model, outputTokens, start, end, at = end, profile) {
    const duration = start !== null && end !== null ? end - start : 0;
    record(model, outputTokens, duration, at, profile);
  }
  function requestDuration(model, outputTokens, durationMs, at) {
    record(model, outputTokens, durationMs, at);
  }
  function record(model, outputTokens, duration, at, profile) {
    if (!Number.isFinite(outputTokens) || !Number.isFinite(duration)) return;
    if (outputTokens < MIN_OUTPUT || duration < MIN_DURATION_MS || duration > MAX_DURATION_MS) return;
    add(model, { estimated_output_tokens: outputTokens, estimated_duration_ms: duration, estimated_request_count: 1 }, at, profile);
  }
  function finish() {
    // Division is only needed for the final result, never per event.
    for (const [model, usage] of byModel) byModel.set(model, normalizePerformance(usage));
    return { performance: normalizePerformance(total), byModel, byMinute };
  }
  return { add, request, requestDuration, finish };
}

function attachBucketPerformance(buckets, timing) {
  for (const bucket of buckets) {
    const key = Math.floor(Date.parse(bucket.timestamp) / 60000) + "\0" + bucket.model +
      (bucket.profile_source ? "\0" + bucket.profile_source : "");
    const sample = timing.byMinute?.get(key);
    if (sample) bucket.performance = sample;
  }
  return buckets;
}

function createClaudePerformanceCollector() {
  const nodes = new Map();
  const messages = new Map();
  const totals = accumulator();

  function consume(obj, key, countedUsage, model, profile) {
    const timestamp = timestampMs(obj?.timestamp || obj?.message?.timestamp);
    if (typeof obj?.uuid === "string" && !nodes.has(obj.uuid)) {
      nodes.set(obj.uuid, {
        parent: obj.parentUuid, timestamp, type: obj.type,
        invalid: Boolean(obj.isApiErrorMessage || obj.isMeta),
      });
    }
    if (obj?.type !== "assistant" || !key) return;
    let timing = messages.get(key);
    if (!timing) {
      // Tokens come from scanClaudeSession's canonical, once-counted delta.
      // Later content blocks extend only the timing, never the numerator.
      timing = {
        parent: obj.parentUuid, startsAtFirstBlock: obj.apiBlockIndex == null || obj.apiBlockIndex === 0,
        at: timestamp, end: null, complete: false, invalid: false, model, profile,
        output: nonNegative(countedUsage?.output_tokens) + nonNegative(countedUsage?.reasoning_output_tokens),
      };
      messages.set(key, timing);
    }
    // A zero-usage SDK mirror may arrive before the canonical billable block.
    if (countedUsage && !timing.output) {
      timing.output = nonNegative(countedUsage.output_tokens) + nonNegative(countedUsage.reasoning_output_tokens);
      timing.at = timestamp;
      timing.profile = profile;
      timing.model = model;
    }
    if (timestamp !== null) timing.end = timing.end === null ? timestamp : Math.max(timing.end, timestamp);
    timing.complete ||= ["end_turn", "tool_use", "max_tokens", "stop_sequence"].includes(obj.message?.stop_reason);
    timing.invalid ||= Boolean(obj.isApiErrorMessage || obj.message?.error || timestamp === null);
  }

  function finish() {
    for (const timing of messages.values()) {
      if (timing.at === null || !timing.complete || timing.invalid || !timing.startsAtFirstBlock) continue;
      let parent = timing.parent;
      for (let hop = 0; hop < 32 && parent; hop += 1) {
        const node = nodes.get(parent);
        if (!node) break;
        if (node.type === "attachment") { parent = node.parent; continue; }
        // A user row includes tool results. Their completion timestamp keeps
        // time spent executing the tool outside the next inference window.
        if (node.type === "user" && !node.invalid) totals.request(timing.model, timing.output, node.timestamp, timing.end, timing.at, timing.profile);
        break;
      }
    }
    return totals.finish();
  }
  return { consume, finish };
}

function createCodexPerformanceCollector() {
  const totals = accumulator();
  let boundary = null;
  let lastTokenCount = null;
  let start = null;
  let lastOutput = null;
  let toolAfterOutput = null;
  let usageRecord = null;
  let invalid = false;
  let turnKey = null;
  let turnModels = new Set();
  const seenFirstResponses = new Set();

  function reset() {
    start = null;
    lastOutput = null;
    toolAfterOutput = null;
    usageRecord = null;
    invalid = false;
  }
  function noteBoundary(ms) {
    if (ms !== null) boundary = boundary === null ? ms : Math.max(boundary, ms);
  }
  function consume(obj, model) {
    const ms = timestampMs(obj?.timestamp);
    const payload = obj?.payload || {};
    if (obj?.type === "compacted") {
      reset();
      boundary = null;
      return;
    }
    if (obj?.type === "event_msg" && ["task_started", "turn_aborted"].includes(payload.type)) {
      reset();
      boundary = ms;
      turnModels = new Set();
      turnKey = payload.turn_id || null;
      if (payload.type === "turn_aborted") invalid = true;
    }
    if (obj?.type === "turn_context") {
      const nextKey = payload.turn_id || null;
      if (turnKey && nextKey && turnKey !== nextKey) { reset(); boundary = null; turnModels = new Set(); }
      turnKey = nextKey || turnKey;
      noteBoundary(ms);
    }
    const responseType = String(payload.type || "");
    const isModelOutput = obj?.type === "response_item" && (responseType === "reasoning"
      || responseType === "agent_message" || responseType.endsWith("_call")
      || (responseType === "message" && payload.role === "assistant"));
    if (model && (obj?.type === "turn_context" || isModelOutput
      || payload.type === "model_rerouted")) turnModels.add(model);
    if (obj?.type === "event_msg" && ["error", "api_error"].includes(payload.type)) invalid = true;
    if (obj?.type === "event_msg" && payload.type === "task_complete") {
      const raw = payload.time_to_first_token_ms;
      const key = payload.turn_id || turnKey || obj.timestamp;
      if (!invalid && typeof raw === "number" && Number.isFinite(raw) && raw >= 0 && !seenFirstResponses.has(key)) {
        seenFirstResponses.add(key);
        totals.add(turnModels.size === 1 ? [...turnModels][0] : null, { first_response_total_ms: raw, first_response_sample_count: 1 }, ms);
      }
      reset();
      boundary = null;
      return;
    }
    if (obj?.type === "token_usage_record") {
      usageRecord = { end: ms, usage: canonicalUsage(payload.usage) };
      return;
    }
    if (obj?.type !== "response_item") return;
    const type = String(payload.type || "");
    if (type.endsWith("_output")) {
      if (ms === null) boundary = null;
      noteBoundary(ms);
      if (lastOutput !== null) toolAfterOutput = ms;
    } else if ((type === "message" && payload.role !== "assistant") || type === "user_message") {
      if (ms === null) boundary = null;
      noteBoundary(ms);
    } else if (type === "reasoning" || type === "agent_message" || type.endsWith("_call") || (type === "message" && payload.role === "assistant")) {
      // Old rollouts flush an output item just after its token_count.
      if (ms === null || (start === null && lastTokenCount !== null && ms >= lastTokenCount && ms - lastTokenCount <= SAME_FLUSH_MS)) return;
      if (start === null) start = boundary;
      lastOutput = ms;
      toolAfterOutput = null;
    }
  }
  function consumeUsage({ timestamp, delta, rawUsage, model }) {
    // A repeated cumulative snapshot can be written while the next response
    // is still generating. It is not a completion boundary for that response.
    if (!delta || delta.total_tokens <= 0) return;
    const ms = timestampMs(timestamp);
    const raw = canonicalUsage(rawUsage);
    const matches = raw && usageRecord?.usage && ["input_tokens", "cached_input_tokens", "output_tokens"]
      .every((field) => raw[field] === usageRecord.usage[field]);
    const waitedForTools = toolAfterOutput !== null && ms !== null && ms >= toolAfterOutput;
    // Once a tool result follows the final output marker, the token_count's
    // timestamp contains execution time. The output marker is the available
    // response boundary even if the count was flushed much later.
    const end = matches ? usageRecord.end : waitedForTools ? lastOutput : ms;
    // Missing output markers cannot distinguish response timing from a
    // snapshot or inherited context, so even a positive token delta is skipped.
    if (!invalid && ms !== null && lastOutput !== null) totals.request(model, nonNegative(delta.output_tokens), start, end, ms);
    // A usage snapshot is not the next request's start. Keep an observed
    // tool return, otherwise wait for a new input or turn boundary.
    boundary = invalid ? null : toolAfterOutput;
    lastTokenCount = ms;
    reset();
  }
  return { consume, consumeUsage, finish: totals.finish };
}

// ZCode's CLI DB stores per-request wall-clock counters directly in its
// model_usage table (duration_ms, time_to_first_token_ms) instead of an event
// stream, so this collector is a thin adapter: each completed request becomes
// one duration-bounded sample, never a token total (those come from the
// shared usage reader so the browser cannot drift from the usage card).
function createZcodePerformanceCollector() {
  const totals = accumulator();
  function consumeUsage({ model, outputTokens, durationMs, timeToFirstTokenMs, at } = {}) {
    totals.requestDuration(model, nonNegative(outputTokens), nonNegative(durationMs), at);
    if (typeof timeToFirstTokenMs === "number" && Number.isFinite(timeToFirstTokenMs) && timeToFirstTokenMs >= 0) {
      totals.add(model, { first_response_total_ms: timeToFirstTokenMs, first_response_sample_count: 1 }, at);
    }
  }
  return { consumeUsage, finish: totals.finish };
}

function createDshPerformanceCollector() {
  const totals = accumulator();
  function consumeUsage({ model, outputTokens, start, end, firstToken, at = end } = {}) {
    // Step boundaries surround model work, before tool execution. Retry and
    // interrupted steps are filtered by the transcript reader.
    if (!Number.isFinite(start) || !Number.isFinite(end) || end < start || end - start > MAX_DURATION_MS) return;
    totals.request(model, outputTokens, start, end, at);
    if (Number.isFinite(firstToken) && firstToken >= start && firstToken <= end) {
      totals.add(model, { first_response_total_ms: firstToken - start, first_response_sample_count: 1 }, at);
    }
  }
  return { consumeUsage, finish: totals.finish };
}

module.exports = {
  attachBucketPerformance,
  createRequestTimingAccumulator: accumulator,
  normalizePerformance,
  mergePerformance,
  createClaudePerformanceCollector,
  createCodexPerformanceCollector,
  createZcodePerformanceCollector,
  createDshPerformanceCollector,
};
