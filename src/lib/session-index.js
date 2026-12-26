"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const path = require("node:path");
const { getPricingRevision } = require("./pricing");

// Keep the original path-derived key and size-first stat format: the local
// Claude accounting provenance reader also consults this index on upgrades.
function cacheKey(source, paths) {
  return crypto.createHash("sha256").update(source + "\0" + paths.map((p) => path.resolve(p)).join("\0"))
    .digest("hex").slice(0, 24);
}

function statKey(file) {
  if (!file) return null;
  try {
    const s = fs.statSync(file, { throwIfNoEntry: false });
    if (!s) return null;
    return [s.size, s.mtimeMs, s.ctimeMs, s.ino].join(":");
  } catch { return null; }
}

function entryStatKey(adapter, files, dependencyStat = statKey) {
  const paths = [files].flat();
  const stats = paths.map((p) => statKey(p) || "missing");
  if (!stats.length || stats.every((v) => v === "missing")) return null;
  if (adapter.statKey) return adapter.statKey(paths, statKey);
  const extra = adapter.dependencies?.(paths) || [];
  if (extra.length) stats.push("dependencies", ...extra.map((file) => dependencyStat(file) || "missing"));
  return stats.join("|");
}

async function writeAtomic(file, content) {
  await fsp.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const temp = file + "." + crypto.randomUUID() + ".tmp";
  try {
    await fsp.writeFile(temp, content, { encoding: "utf8", mode: 0o600, flag: "wx" });
    await fsp.rename(temp, file);
  } finally {
    await fsp.rm(temp, { force: true }).catch(() => {});
  }
}

async function mapLimited(entries, work) {
  const results = new Array(entries.length);
  let next = 0;
  async function worker() {
    while (next < entries.length) {
      const current = next++;
      results[current] = await work(entries[current]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, entries.length) }, worker));
  return results;
}

const SNAPSHOT = Symbol("immutable session inventory");
function annotated(rows, { skippedFiles = 0, incompleteDirs = [], snapshot } = {}) {
  const result = rows.slice();
  Object.defineProperties(result, {
    skippedFiles: { value: skippedFiles },
    incompleteDirs: { value: incompleteDirs },
    [SNAPSHOT]: { value: snapshot },
  });
  return result;
}

function createSessionIndex({ version, registry, discover, reprice, serialize, resolvePath }) {
  // Keyed by the physical index identity and pricing revision. A newly
  // published snapshot can serve the very next request without parsing itself.
  const cache = new Map();
  const identity = (file) => statKey(file) + ":" + getPricingRevision();
  function remember(file, rows) {
    const snapshot = { key: identity(file), rows };
    cache.set(file, snapshot);
    if (cache.size > 2) cache.delete(cache.keys().next().value);
    return snapshot;
  }
  function read(file, meta) {
    const key = identity(file);
    const cached = cache.get(file);
    if (cached?.key === key && cached.rows.length === meta.row_count) return cached;
    try {
      const lines = fs.readFileSync(file, "utf8").split("\n").filter(Boolean);
      if (lines.length !== meta.row_count) return null;
      const counts = new Map();
      const rows = lines.map((line) => {
        const row = JSON.parse(line);
        const entry = row._cache_key?.split("#")[0];
        if (row.version !== version || !row.session_hash || !row.tokens ||
            !Number.isFinite(row.total_tokens) || row.total_tokens !== row.tokens.total_tokens ||
            (row.usage_buckets != null && !Array.isArray(row.usage_buckets)) || !registry.get(row.source) ||
            !Object.hasOwn(meta.files, entry)) throw new Error("Invalid index row");
        counts.set(entry, (counts.get(entry) || 0) + 1);
        return reprice(row);
      });
      for (const [key, { count }] of Object.entries(meta.files)) {
        if ((counts.get(key) || 0) !== count) return null;
      }
      if (identity(file) !== key) return null;
      return remember(file, rows);
    } catch { return null; }
  }

  return async function buildSessionAnalyticsInternal({ home, force, recheck, cacheTtlMs = 300000 }) {
    const file = resolvePath(home);
    const metaPath = file + ".meta.json";
    const marker = (source) => metaPath + "." + source + "-incomplete";
    const retry = new Set(registry.sources().filter((source) => fs.existsSync(marker(source))));
    const revision = registry.revision();
    let meta;
    try { meta = JSON.parse(fs.readFileSync(metaPath, "utf8")); } catch { /* Rebuild below. */ }
    let provenance = meta;
    if (!provenance) {
      // Use only earlier provenance offsets. Never import old session rows
      // or overwrite the original edition's index.
      try {
        const legacy = path.join(path.dirname(file), "session.queue.jsonl.meta.json");
        provenance = JSON.parse(fs.readFileSync(legacy, "utf8"));
      } catch { /* No earlier installation. */ }
    }
    const compatible = !fs.existsSync(metaPath + ".publishing") && meta?.version === version && meta.adapters === revision && meta.files &&
      Number.isSafeInteger(meta.row_count) && meta.row_count >= 0;
    const inProcess = cache.has(file);
    const previous = compatible ? read(file, meta) : null;
    const reusable = !force && previous && !retry.size && !meta.skipped_files;
    const elapsed = Date.now() - (previous?.checkedAt ?? Date.parse(meta?.checked_at));
    // Always rediscover after a restart so changes made while offline show up
    // immediately, even if the previous process shut down within its TTL.
    if (reusable && inProcess && !recheck && elapsed >= 0 && elapsed < cacheTtlMs) {
      return annotated(previous.rows, { snapshot: previous });
    }

    const discovered = await discover(home);
    const incompleteDirs = discovered.incomplete;
    if (incompleteDirs.length && previous) {
      // Keep the last complete selection, but bypass its TTL on the next
      // request so newly readable directories will be picked up immediately.
      previous.checkedAt = Number.NaN;
      return annotated(previous.rows, { incompleteDirs });
    }
    const entries = [];
    const digest = crypto.createHash("sha256");
    const dependencyStats = new Map();
    function dependencyStat(file) {
      if (!dependencyStats.has(file)) dependencyStats.set(file, statKey(file));
      return dependencyStats.get(file);
    }
    for (const adapter of registry.all()) {
      const inputs = discovered[adapter.source];
      const groups = adapter.batch && inputs.length ? [inputs] : inputs;
      for (const files of groups) {
        const key = cacheKey(adapter.source, [files].flat());
        let stat;
        try { stat = entryStatKey(adapter, files, dependencyStat); }
        catch { stat = null; }
        entries.push({ adapter, files, key, stat });
        digest.update(key + "\0" + stat + "\n");
      }
    }
    const signature = digest.digest("hex");
    if (reusable && signature === meta.signature) {
      // TTL is process-local. A restart always checks the directory, so no
      // unchanged metadata needs to be rewritten solely for a fresh timestamp.
      previous.checkedAt = Date.now();
      return annotated(previous.rows, { snapshot: previous });
    }

    const byKey = new Map();
    const bySource = new Map();
    function append(map, key, row) {
      if (!map.has(key)) map.set(key, []);
      map.get(key).push(row);
    }
    for (const row of previous?.rows || []) {
      append(byKey, row._cache_key.split("#")[0], row);
      append(bySource, row.source, row);
    }
    const nextFiles = {};
    const failed = new Set();
    let skippedFiles = 0;
    const batches = await mapLimited(entries, async ({ adapter, files, key, stat }) => {
      const { source } = adapter;
      const prior = provenance?.files?.[key];
      const cached = byKey.get(key) || [];
      if (previous && !force && stat && !retry.has(source) && prior?.stat_key === stat && prior.count === cached.length) {
        nextFiles[key] = prior;
        return cached;
      }
      try {
        if (!stat) throw new Error("Session disappeared");
        const sizes = typeof prior?.stat_key === "string" ? prior.stat_key.split("|") : [];
        const legacyOffsets = Object.fromEntries([files].flat().map((file, i) => [file, Number(sizes[i]?.split(":")[0]) || 0]));
        const scanned = await adapter.scan(files, { trackerDir: path.dirname(file), legacyOffsets });
        if (scanned?.skippedFiles > 0) {
          skippedFiles += scanned.skippedFiles - 1;
          throw new Error("Incomplete inventory");
        }
        const rows = (Array.isArray(scanned) ? scanned : [scanned]).filter(Boolean);
        for (const row of rows) {
          if (row.source !== source || !row.session_hash) throw new Error("Invalid adapter output");
          row._cache_key = adapter.batch || rows.length > 1 ? key + "#" + row.session_hash : key;
        }
        nextFiles[key] = { stat_key: stat, count: rows.length };
        return rows;
      } catch {
        skippedFiles++;
        failed.add(source);
        // A batch owns cross-file replay attribution. A changed file set may
        // change its key, so retain the last complete *source*, not a subset.
        return adapter.batch ? bySource.get(source) || [] : cached;
      }
    });
    const rows = batches.flat().sort((a, b) => String(b.ended_at || "").localeCompare(String(a.ended_at || "")));
    if (failed.size || incompleteDirs.length) {
      for (const source of failed) await writeAtomic(marker(source), "1\n");
      return annotated(rows, { skippedFiles, incompleteDirs });
    }
    const now = new Date().toISOString();
    // A crash between replacements must not pair new rows with old stats.
    // Retain an invalidation marker until *both* atomic replacements finish.
    const pending = metaPath + ".publishing";
    await writeAtomic(pending, "1\n");
    await writeAtomic(file, rows.map(serialize).join("\n") + (rows.length ? "\n" : ""));
    await writeAtomic(metaPath, JSON.stringify({
      version, adapters: revision, signature, generated_at: now, checked_at: now,
      skipped_files: 0, row_count: rows.length, files: nextFiles,
    }) + "\n");
    await fsp.rm(pending, { force: true });
    for (const source of retry) await fsp.rm(marker(source), { force: true });
    return annotated(rows, { snapshot: remember(file, rows) });
  };
}

module.exports = { createSessionIndex, statKey, entryStatKey, SNAPSHOT };
