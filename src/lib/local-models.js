"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { writeJsonAtomicSync } = require("./atomic-json");

function readLocalModels(trackerDir) {
  try {
    const settings = JSON.parse(fs.readFileSync(path.join(trackerDir, "local-models.json"), "utf8"));
    return { ollama: settings.ollama === true, doubao: settings.doubao === true };
  } catch {
    return { ollama: false, doubao: false };
  }
}

function writeLocalModels(trackerDir, data) {
  if (typeof data?.ollama !== "boolean" || typeof data?.doubao !== "boolean") throw new TypeError("Expected boolean options");
  const settings = { ollama: data.ollama, doubao: data.doubao };
  const file = path.join(trackerDir, "local-models.json");
  let prior;
  try {
    prior = JSON.parse(fs.readFileSync(file, "utf8"));
    if (!prior || typeof prior !== "object" || Array.isArray(prior)) throw new TypeError("Invalid settings");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  writeJsonAtomicSync(file, { ...prior, ...settings });
  return settings;
}

module.exports = { readLocalModels, writeLocalModels };
