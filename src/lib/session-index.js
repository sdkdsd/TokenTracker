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
    // SQLite opens can create or touch empty WALs even on a read-only poll.
    if (!s || (s.size === 0 && file.endsWith("-wal"))) return null;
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

// A restore can replace a transcript in place while preserving its length
// and mtime. Verify bytes before reusing a row whose change time moved.
// The initial digest is collected in the existing parser stream. This second
// read runs only on metadata-only changes; a normal append never needs it.
async function unchangedTranscript(files, prior, stat) {
  if (!prior?.content_digest || typeof prior.stat_key !== "string") return false;
  const before = prior.stat_key.split("|");
  const after = stat.split("|");
  if (before.length !== after.length || files.length > before.length) return false;
  for (let i = 0; i < before.length; i++) {
    if (before[i] === after[i]) continue;
    if (i >= files.length || before[i] === "missing" || after[i] === "missing") return false;
    const [size, mtime] = before[i].split(":");
    if (!after[i].startsWith(size + ":" + mtime + ":")) return false;
  }
  const hasher = crypto.createHash("sha256");
  for (const file of files) {
    for await (const chunk of fs.createReadStream(file)) hasher.update(chunk);
  }
  return hasher.digest("hex") === prior.content_digest;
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
function annotated(rows, { skippedFiles = 0, incompleteDirs = [], snapshot, scanHealth } = {}) {
  const result = rows.slice();
  Object.defineProperties(result, {
    skippedFiles: { value: skippedFiles },
    incompleteDirs: { value: incompleteDirs },
    scanHealth: { value: scanHealth || snapshot?.scanHealth },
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
    const snapshot = { key: identity(file), rows, validated: cache.get(file)?.validated };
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

  function inspect(home, cacheTtlMs) {
    const file = resolvePath(home);
    const metaPath = file + ".meta.json";
    const marker = (source) => metaPath + "." + source + "-incomplete";
    const retry = new Set(registry.sources().filter((source) => fs.existsSync(marker(source))));
    const revision = registry.revision();
    let meta;
    try { meta = JSON.parse(fs.readFileSync(metaPath, "utf8")); } catch { /* Rebuild below. */ }
    const compatible = !fs.existsSync(metaPath + ".publishing") && meta?.version === version && meta.adapters === revision && meta.files &&
      Number.isSafeInteger(meta.row_count) && meta.row_count >= 0;
    const previous = compatible ? read(file, meta) : null;
    if (previous && !previous.scanHealth && meta.source_health) {
      previous.scanHealth = { checked_at: meta.checked_at, sources: meta.source_health };
    }
    const reusable = previous && !retry.size && !meta.skipped_files;
    const elapsed = Date.now() - (previous?.checkedAt ?? Date.parse(meta?.checked_at));
    // Every process verifies disk changes on its first request. Only an
    // explicitly SWR-enabled UI can see the persisted snapshot while we do so.
    const fresh = reusable && meta.signature && previous.validated &&
      elapsed >= 0 && elapsed < cacheTtlMs;
    return { file, metaPath, marker, retry, revision, meta, previous, reusable, fresh };
  }

  async function buildSessionAnalyticsInternal({ home, force, recheck, cacheTtlMs = 300000 }) {
    const { file, metaPath, marker, retry, revision, meta, previous, reusable, fresh } = inspect(home, cacheTtlMs);
    if (fresh && !force && !recheck) return annotated(previous.rows, { snapshot: previous });

    let provenance = meta;
    if (!provenance) {
      // Use only earlier provenance offsets. Never import old session rows
      // or overwrite the original edition's index.
      try {
        const legacy = path.join(path.dirname(file), "session.queue.jsonl.meta.json");
        provenance = JSON.parse(fs.readFileSync(legacy, "utf8"));
      } catch { /* No earlier installation. */ }
    }
    const discovered = await discover(home, process.env, { previousSources: previous ? meta.sources : null });
    const incompleteDirs = discovered.incomplete;
    // Track only counts from the current discovery and parser passes. Never
    // serialize discovered paths, adapter exceptions, or transcript fields.
    const health = Object.fromEntries(registry.sources().map(source => [source, {
      discovered_units: discovered[source].length, failed_units: 0,
      discovery_failed_units: discovered.discoveryFailures.get(source) || 0,
    }]));
    const healthAt = (checked_at = new Date().toISOString()) => ({ checked_at, sources: health });
    if (incompleteDirs.length && previous) {
      // Keep the last complete selection, but bypass its TTL on the next
      // request so newly readable directories will be picked up immediately.
      previous.checkedAt = Number.NaN;
      return annotated(previous.rows, { incompleteDirs, scanHealth: healthAt() });
    }
    const entries = [];
    const digest = crypto.createHash("sha256");
    const dependencyStats = new Map();
    function dependencyStat(file) {
      if (!dependencyStats.has(file)) dependencyStats.set(file, statKey(file));
      return dependencyStats.get(file);
    }
    const plans = new Map();
    const sources = {};
    for (const adapter of registry.all()) {
      const inputs = discovered[adapter.source];
      // Optional adapter inventory hooks keep shared metadata separate from
      // transcript invalidation. Nothing here assumes a particular agent.
      const plan = adapter.plan?.(inputs, previous ? meta.sources?.[adapter.source] : null,
        discovered, dependencyStat, previous?.rows);
      if (plan) {
        plans.set(adapter.source, plan);
        if (plan.state) sources[adapter.source] = plan.state;
        digest.update(adapter.source + "\0" + plan.signature + "\n");
      }
      const groups = plan?.groups || (adapter.batch && inputs.length ? [inputs] : inputs);
      health[adapter.source].discovered_units = groups.length;
      for (const files of groups) {
        const key = cacheKey(adapter.source, [files].flat());
        let stat;
        const fingerprint = (get) => {
          const value = entryStatKey(adapter, files, get);
          const contextKey = plan?.key?.(files, get);
          return value && contextKey ? value + "|" + contextKey : value;
        };
        try { stat = fingerprint(dependencyStat); }
        catch { stat = null; }
        entries.push({ adapter, files, key, stat, fingerprint, plan });

      }
    }
    function signatureOf(records) {
      const hash = digest.copy();
      for (const { key, stat } of entries) hash.update(key + "\0" + (records?.[key]?.stat_key ?? stat) + "\n");
      return hash.digest("hex");
    }
    const signature = signatureOf();
    if (!force && reusable && signature === meta.signature) {
      // TTL is process-local. A restart always checks the directory, so no
      // unchanged metadata needs to be rewritten solely for a fresh timestamp.
      previous.checkedAt = Date.now();
      previous.validated = true;
      previous.scanHealth = healthAt();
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
    for (const plan of plans.values()) await plan.load?.();
    const nextFiles = {};
    const failed = new Set();
    let skippedFiles = 0;
    let raced = false;
    const batches = await mapLimited(entries, async ({ adapter, files, key, stat, fingerprint, plan }) => {
      const { source } = adapter;
      const prior = provenance?.files?.[key];
      const cached = byKey.get(key) || [];
      try {
        if (!stat) throw new Error("Session disappeared");
        if (previous && !force && !retry.has(source) && prior && !prior.skipped_files && prior.count === cached.length) {
          const same = prior.stat_key === stat;
          if (same || (adapter.storageUsage && await unchangedTranscript(files, prior, stat))) {
            nextFiles[key] = same ? prior : { ...prior, stat_key: stat };
            const rows = same ? cached : cached.map(row => ({ ...row, ...adapter.storageUsage(files) }));
            return plan?.reconcile ? rows.map((row) => plan.reconcile({ ...row }, row, files)) : rows;
          }
        }
        const sizes = typeof prior?.stat_key === "string" ? prior.stat_key.split("|") : [];
        const legacyOffsets = Object.fromEntries([files].flat().map((file, i) => [file, Number(sizes[i]?.split(":")[0]) || 0]));
        const contentHasher = adapter.storageUsage ? crypto.createHash("sha256") : null;
        const scanned = await adapter.scan(files, {
          contentHasher,
          trackerDir: path.dirname(file), legacyOffsets, ...plan?.options?.(files),
        });
        if (scanned?.skippedFiles > 0) {
          skippedFiles += scanned.skippedFiles;
          health[source].failed_units += scanned.skippedFiles;
          failed.add(source);
          if (adapter.batch) return [];
          if (cached.length) return cached;
          // A new unreadable mirror changes the group's cache key. Recover
          // the last complete logical session when available; otherwise the
          // readable sibling is still useful to display on a cold start.
          const known = bySource.get(source)?.find(row => row.session_hash === scanned.session_hash);
          if (known) return [known];
        }
        let rows = (Array.isArray(scanned) ? scanned : [scanned]).filter(Boolean);
        for (const row of rows) {
          if (row.source !== source || !row.session_hash) throw new Error("Invalid adapter output");
          row._cache_key = adapter.batch || rows.length > 1 ? key + "#" + row.session_hash : key;
        }
        if (plan?.reconcile) rows = rows.map((row) => plan.reconcile(row, cached[0], files));
        // Keep the *pre*-read key. A concurrent append requires a new check
        // even if a dashboard request arrives within the five-minute TTL.
        if (plan?.updatesDependencies) stat = fingerprint(dependencyStat);
        if (fingerprint(statKey) !== stat) raced = true;
        nextFiles[key] = { stat_key: stat, count: rows.length,
          ...(contentHasher ? { content_digest: contentHasher.digest("hex") } : {}) };
        return rows;
      } catch {
        skippedFiles++;
        health[source].failed_units++;
        failed.add(source);
        return adapter.batch ? [] : cached;
      }
    });
    // Each batch may own replay attribution across several installations.
    // On error restore the previous complete source exactly once. On a cold
    // scan keep other readable groups but never persist the partial inventory.
    const restored = new Set();
    const rows = batches.flatMap((batch, i) => {
      const { adapter } = entries[i];
      const { source } = adapter;
      if (!adapter.batch || !failed.has(source) || !bySource.has(source)) return batch;
      if (restored.has(source)) return [];
      restored.add(source);
      return bySource.get(source);
    }).sort((a, b) => String(b.ended_at || "").localeCompare(String(a.ended_at || "")));
    if (failed.size || incompleteDirs.length) {
      if (previous) previous.validated = false;
      for (const source of failed) await writeAtomic(marker(source), "1\n");
      return annotated(rows, { skippedFiles, incompleteDirs, scanHealth: healthAt() });
    }
    for (const plan of plans.values()) if (plan.retry?.()) raced = true;
    const now = new Date().toISOString();
    // A crash between replacements must not pair new rows with old stats.
    // Retain an invalidation marker until *both* atomic replacements finish.
    const pending = metaPath + ".publishing";
    await writeAtomic(pending, "1\n");
    await writeAtomic(file, rows.map(serialize).join("\n") + (rows.length ? "\n" : ""));
    await writeAtomic(metaPath, JSON.stringify({
      version, adapters: revision, sources, signature: raced ? "" : signatureOf(nextFiles), generated_at: now, checked_at: now,
      skipped_files: 0, source_health: health, row_count: rows.length, files: nextFiles,
    }) + "\n");
    await fsp.rm(pending, { force: true });
    for (const source of retry) await fsp.rm(marker(source), { force: true });
    const snapshot = remember(file, rows);
    snapshot.validated = !raced;
    snapshot.scanHealth = healthAt(now);
    return annotated(rows, { snapshot });
  }

  // This path never scans logs, writes metadata or returns incompatible files.
  buildSessionAnalyticsInternal.peek = (home, ttl = 300000) => {
    const { previous, fresh } = inspect(home, ttl);
    if (!previous) return null;
    return { rows: annotated(previous.rows, { snapshot: previous }), fresh: Boolean(fresh) };
  };
  return buildSessionAnalyticsInternal;
}

module.exports = { createSessionIndex, statKey, entryStatKey, SNAPSHOT };
