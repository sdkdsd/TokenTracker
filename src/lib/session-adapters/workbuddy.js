"use strict";

const fs = require("node:fs");
const path = require("node:path");
const {
  WORKBUDDY_VARIANTS, resolveWorkbuddyHome, resolveWorkbuddyProjectFiles, parseWorkbuddyIncremental,
} = require("../rollout");

// Use separate cursors for both distributions. Reuse the usage reader's
// response IDs and JSONL > trace > explicit SQLite counters precedence.
function discover({ home, env }) {
  const files = [];
  const installs = new Map();
  const seen = new Set();
  for (const variant of Object.keys(WORKBUDDY_VARIANTS)) {
    const local = { ...env, HOME: home, USERPROFILE: home };
    const root = resolveWorkbuddyHome(local, variant);
    if (!root || !fs.statSync(root, { throwIfNoEntry: false })?.isDirectory()) continue;
    const canonical = fs.realpathSync(root);
    if (seen.has(canonical)) continue;
    seen.add(canonical);
    const projectFiles = resolveWorkbuddyProjectFiles(local, variant, { strict: true });
    const db = path.join(root, "workbuddy.db");
    const paths = projectFiles.map(entry => typeof entry === "string" ? entry : entry.path);
    if (fs.statSync(db, { throwIfNoEntry: false })?.isFile()) paths.push(db);
    if (!paths.length) continue;
    const settings = path.join(root, "settings.json");
    if (fs.statSync(settings, { throwIfNoEntry: false })?.isFile()) paths.push(settings);
    files.push(...paths);
    installs.set(paths[0], { variant, env: local, projectFiles, paths });
  }
  return Object.defineProperty(files, "installs", { value: installs });
}

function plan(files) {
  const groups = Array.from(files.installs?.values() || [], entry => entry.paths);
  return {
    groups, signature: "workbuddy",
    key: paths => files.installs.get(paths[0]).variant,
    options: paths => files.installs.get(paths[0]),
  };
}

async function scan(paths, { env, projectFiles, variant }) {
  const records = new Map();
  const key = id => variant === "workbuddy-ai" ? "ai:" + id : id;
  await parseWorkbuddyIncremental({
    projectFiles, env, cursors: {}, source: variant,
    onSessionUsage({ sessionId, id, timestamp, model, delta, project, parentId, kind }) {
      const row = records.get(sessionId) || {
        id: key(sessionId), profile_source: variant, events: [], usage_precision: "reported",
        model_calls: 0, tool_calls: 0, turns: 0,
      };
      if (typeof project === "string" && project.trim()) row.project = project;
      if (typeof parentId === "string" && parentId !== sessionId && parentId) row.parentId = key(parentId);
      if (kind === "function_call") row.tool_calls++;
      const summary = kind === "trace" || kind === "summary";
      if (!summary) {
        row.model_calls++;
        row.turns++;
      }
      row.events.push({ id, model, timestamp, ...delta, usage_events: summary ? 0 : 1 });
      records.set(sessionId, row);
    },
  });
  return [...records.values()];
}

module.exports = {
  source: "workbuddy", usageSources: ["workbuddy-ai"], version: 1, batch: true, discover, plan, scan,
  dependencies: paths => paths.filter(file => path.basename(file) === "workbuddy.db").map(file => file + "-wal"),
};
