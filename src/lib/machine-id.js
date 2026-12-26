"use strict";
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");
const { writeJsonAtomicSync } = require("./atomic-json");

const valid = id => typeof id === "string" && /^[A-Za-z0-9_-]{8,128}$/.test(id);

// Preserve the device identity in existing offline snapshots. A fresh profile
// needs only a random identifier. No OS fingerprint or username is required.
function getOrCreateMachineId(queuePath = path.join(os.homedir(), ".tokentracker", "tracker", "queue.jsonl")) {
  const dir = path.dirname(queuePath);
  const configPath = path.join(dir, "config.json");
  let config = {};
  try {
    config = JSON.parse(fs.readFileSync(configPath, "utf8"));
    if (!config || typeof config !== "object" || Array.isArray(config)) return null;
  } catch (error) {
    if (error.code !== "ENOENT") return null;
  }
  if (config.machineId != null) return valid(config.machineId) ? config.machineId : null;
  const base = path.dirname(dir);
  if (path.basename(dir) === "tracker" && path.basename(base) === ".tokentracker") {
    const old = path.join(path.dirname(base), ".config", "tokentracker", "machine-id");
    try {
      const seed = fs.readFileSync(old, "utf8").trim();
      if (valid(seed)) config.machineId = seed;
    } catch (error) {
      if (error.code !== "ENOENT") return null;
    }
  }
  config.machineId ||= crypto.randomUUID();
  try {
    writeJsonAtomicSync(configPath, config);
    return config.machineId;
  } catch { return null; }
}

module.exports = { getOrCreateMachineId };
