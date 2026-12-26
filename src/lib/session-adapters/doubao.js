"use strict";

const fs = require("node:fs");
const { createHash } = require("node:crypto");
const path = require("node:path");
const { readLocalModels } = require("../local-models");
const {
  resolveDoubaoSystemTokens, resolveDoubaoSessionDiscovery, isDoubaoEstimateEnabled, isDoubaoExactEnabled,
  resolveDoubaoIdbStoreDiscovery, parseDoubaoUsageIncremental, parseDoubaoIncremental,
} = require("../rollout");

function discover({ home, env }) {
  if (!isDoubaoEstimateEnabled(env) && !readLocalModels(path.join(home, ".tokentracker", "tracker")).doubao) return [];
  const local = { ...env, HOME: home, USERPROFILE: home };
  if (process.platform === "win32") local.LOCALAPPDATA ||= path.join(home, "AppData", "Local");
  const { files, errors } = resolveDoubaoSessionDiscovery(local);
  if (errors.length) throw new Error("Incomplete Doubao transcript scan");
  const paths = [...files];
  if (isDoubaoExactEnabled(local)) {
    const inventory = resolveDoubaoIdbStoreDiscovery(local);
    if (inventory.errors.length) throw new Error("Incomplete Doubao usage scan");
    for (const dir of inventory.dirs) {
      for (const name of fs.readdirSync(dir).sort()) {
        if (/\.(log|ldb)$/.test(name)) paths.push(path.join(dir, name));
      }
    }
  }
  // The index stores paths and file signatures only, never the environment.
  return Object.defineProperty(paths, "options", { value: { env: local, sessionFiles: files } });
}

// Run the same exact-vs-estimated reconciliation as sync against fresh,
// in-memory cursors. Reading Sessions must never advance the usage ledger.
async function scan(paths, { env, sessionFiles }) {
  const records = new Map();
  const opts = {
    env, sessionFiles, cursors: {},
    onError() { throw new Error("Incomplete Doubao session"); },
    onSessionUsage({ convKey, model, delta, turns, timestamp, precision, role, toolCalls }) {
      if (!convKey) return;
      const row = records.get(convKey) || {
        id: convKey, turns: 0, model_calls: 0, tool_calls: 0, subagent_calls: 0, events: [],
      };
      if (precision === "estimated") {
        row.turns += turns;
        row.tool_calls += toolCalls || 0;
        if (role === "subagent") row.subagent_calls++;
      } else row.model_calls += turns;
      row.usage_precision = row.usage_precision && row.usage_precision !== precision ? "mixed" : precision;
      row.events.push({ id: String(row.events.length), model, timestamp, ...delta, usage_events: turns, precision });
      records.set(convKey, row);
    },
  };
  const exact = isDoubaoExactEnabled(env);
  if (exact) await parseDoubaoUsageIncremental(opts);
  if (sessionFiles.length) await parseDoubaoIncremental(opts);
  // Exact input held until the transcript coverage decision can now be released.
  if (exact && opts.cursors.doubaoUsage?.pendingOrder?.length) await parseDoubaoUsageIncremental(opts);
  for (const row of records.values()) {
    // A transcript estimate and an exact input describe the same requests.
    // Neither the batch mtime nor a journal snapshot is a timing sample.
    row.model_calls = Math.max(row.turns, row.model_calls);
    if (row.usage_precision === "mixed") {
      let overlap = row.turns;
      for (const event of row.events) {
        if (overlap && event.precision === "reported") {
          event.usage_events = 0;
          overlap--;
        }
      }
    }
  }
  return [...records.values()];
}

module.exports = {
  source: "doubao", version: 1, batch: true, discover, scan,
  plan(files) {
    const env = files.options?.env || {};
    const optionsKey = createHash("sha256").update(JSON.stringify([
      env.TOKENTRACKER_DOUBAO_MODEL, env.TOKENTRACKER_DOUBAO_SYSTEM_TOKENS, env.TOKENTRACKER_DOUBAO_SKILL_CATALOG,
      env.TOKENTRACKER_DOUBAO_CONTEXT_LIMIT, env.TOKENTRACKER_DOUBAO_IMAGE_TOKENS, isDoubaoExactEnabled(env),
      files.options?.sessionFiles.length ? resolveDoubaoSystemTokens(env) : 0,
    ])).digest("hex");
    return { signature: optionsKey, key: () => optionsKey, options: () => files.options };
  },
  dependencies(paths) {
    return paths.filter(p => path.basename(p) === "trajectory.jsonl")
      .map(p => path.resolve(path.dirname(p), "..", "assignment.md"));
  },
};
