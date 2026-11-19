"use strict";

// Metadata-only Antigravity session reader for the Sessions sidecar.
// Discovers transcripts across `~/.gemini/antigravity*` (including WSL installs
// and T3 Code `antigravity-acp` profiles), pairs each step with exact usage
// metadata from `conversations/<id>.db` when available (falling back to inline
// transcript counters and finally text-length estimates), and enriches titles,
// workspace paths, and subagent parent links from `conversation_summaries.db`.
//
// Same privacy boundary as every other session source: token counters, times,
// turn/edit/subagent counters, agent-authored title, and workspace path only.
// Never prompts, assistant bodies, thinking text, tool arguments, or command
// output. Prompt hashing for retry detection stays strictly in-memory.

const crypto = require("node:crypto");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { physicalJsonlRecords } = require("./jsonl-lines");
const { readSqliteJsonRows } = require("./sqlite-reader");
const { resolveInstallPaths } = require("./install-resolver");
const wsl = require("./wsl-probe");
const { T3_ANTIGRAVITY_REL, discoverT3AntigravityBrainDirs } = require("./antigravity-discovery");
const {
  antigravityContextTokens,
  antigravityValueTokens,
  normalizeAntigravityTranscriptModel,
  parseAntigravityModelSelection,
  readAntigravityConversationDb,
  readAntigravityDefaultModel,
  resolveAntigravityBrainDirs,
  resolveAntigravityDbPath,
} = require("./rollout");

const ANTIGRAVITY_MAX_RECORD_BYTES = 64 * 1024 * 1024;
const ACTIVE_GAP_MS = 30 * 60 * 1000;
const MIN_TIMESTAMP_MS = Date.UTC(2020, 0, 1);
const MAX_TIMESTAMP_MS = 8.64e15;
const SUMMARY_INDEX_CACHE_MAX = 16;

const EDIT_TOOLS = new Set([
  "apply_patch",
  "create_file",
  "edit",
  "edit_file",
  "multi_edit",
  "multi_replace_file_content",
  "multiedit",
  "notebookedit",
  "replace_file_content",
  "search_replace",
  "str_replace",
  "str_replace_editor",
  "strreplace",
  "write",
  "write_file",
  "write_to_file",
  "writefile",
]);

const AGENT_TOOLS = new Set([
  "agent",
  "invoke_subagent",
  "spawn_agent",
  "spawn_subagent",
  "subagent",
  "swarm",
  "task",
]);

const summaryIndexCache = new Map();

function count(value) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? Math.floor(number) : 0;
}

function emptyUsage() {
  return {
    input_tokens: 0,
    cached_input_tokens: 0,
    cache_creation_input_tokens: 0,
    output_tokens: 0,
    reasoning_output_tokens: 0,
    total_tokens: 0,
  };
}

function addUsage(target, delta) {
  for (const key of Object.keys(delta)) {
    target[key] = count(target[key]) + count(delta[key]);
  }
}

function realpathOrSelf(target) {
  try {
    return fs.realpathSync(target);
  } catch {
    return path.resolve(target);
  }
}

function defaultFileStatKey(filePath) {
  try {
    const stat = fs.statSync(filePath);
    return `${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
  } catch {
    return null;
  }
}

function parseAntigravityTranscriptPath(filePath) {
  if (typeof filePath !== "string" || !filePath) return null;
  const match = filePath.match(/^(.*)[/\\]brain[/\\]([^/\\]+)[/\\]\.system_generated[/\\]logs[/\\]transcript.*\.jsonl$/);
  if (!match) return null;
  return {
    rootDir: match[1],
    conversationId: match[2],
  };
}

function parseIsoTimestampMs(value) {
  if (typeof value !== "string" || !value.trim()) return null;
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed) || parsed < MIN_TIMESTAMP_MS || parsed > MAX_TIMESTAMP_MS) return null;
  return parsed;
}

function decodeWorkspaceUri(raw) {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/^file:\/\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      let pathname = decodeURIComponent(parsed.pathname || "");
      if (parsed.host) {
        return `\\\\${parsed.host}${pathname.replaceAll("/", "\\")}`;
      }
      if (/^\/[A-Za-z]:[\\/]/.test(pathname)) {
        pathname = pathname.slice(1);
        return process.platform === "win32" ? pathname.replaceAll("/", "\\") : pathname;
      }
      return pathname || null;
    } catch {
      return null;
    }
  }
  return trimmed;
}

function extractWorkspaceRef(workspaceUris) {
  if (typeof workspaceUris !== "string") return null;
  const trimmed = workspaceUris.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("[")) {
    try {
      const list = JSON.parse(trimmed);
      if (Array.isArray(list)) {
        for (const item of list) {
          const raw = typeof item === "string" ? item : item?.uri;
          const decoded = decodeWorkspaceUri(raw);
          if (decoded) return decoded;
        }
      }
      return null;
    } catch {
      return null;
    }
  }
  return decodeWorkspaceUri(trimmed);
}

function antigravitySummaryDbPath(rootDir) {
  return rootDir ? path.join(rootDir, "conversation_summaries.db") : null;
}

function sqliteDataStatKey(dbPath, fileStatKeyFn = defaultFileStatKey) {
  if (!dbPath) return "missing";
  // Do NOT stat `-shm`: SQLite updates its mtime on read-only open, which would
  // invalidate the sidecar on every dashboard poll.
  return [
    fileStatKeyFn(dbPath) || "missing",
    fileStatKeyFn(`${dbPath}-wal`) || "missing",
    fileStatKeyFn(`${dbPath}-journal`) || "missing",
  ].join("|");
}

function rememberSummaryIndex(cacheKey, statKey, value) {
  summaryIndexCache.delete(cacheKey);
  summaryIndexCache.set(cacheKey, { statKey, value });
  while (summaryIndexCache.size > SUMMARY_INDEX_CACHE_MAX) {
    summaryIndexCache.delete(summaryIndexCache.keys().next().value);
  }
}

function loadAntigravitySummaryIndex(rootDir, fileStatKeyFn = defaultFileStatKey) {
  const dbPath = antigravitySummaryDbPath(rootDir);
  if (!dbPath) return { entries: new Map(), readFailed: false };
  const cacheKey = realpathOrSelf(dbPath);
  const statKey = sqliteDataStatKey(dbPath, fileStatKeyFn);
  const cached = summaryIndexCache.get(cacheKey);
  if (cached && cached.statKey === statKey) {
    summaryIndexCache.delete(cacheKey);
    summaryIndexCache.set(cacheKey, cached);
    return cached.value;
  }

  let exists = false;
  try {
    exists = fs.existsSync(dbPath);
  } catch {
    exists = false;
  }
  if (!exists) {
    const empty = { entries: new Map(), readFailed: false };
    rememberSummaryIndex(cacheKey, statKey, empty);
    return empty;
  }

  let snapshot = null;
  let effectiveDbPath = dbPath;
  if (wsl.isUncPath(dbPath)) {
    try {
      snapshot = wsl.snapshotSqliteDb(dbPath);
      effectiveDbPath = snapshot.path;
    } catch {
      // Preserve direct-read fallback if UNC snapshot fails transiently.
    }
  }

  try {
    const rows = readSqliteJsonRows(
      effectiveDbPath,
      "SELECT conversation_id, title, workspace_uris, parent_conversation_id, agent_name FROM conversation_summaries",
      {
        readOnly: true,
        throwOnReadFailure: true,
        maxBuffer: 64 * 1024 * 1024,
        timeout: 15_000,
        label: "Antigravity summaries",
      },
    );
    const entries = new Map();
    for (const row of Array.isArray(rows) ? rows : []) {
      const id = typeof row?.conversation_id === "string" ? row.conversation_id.trim() : "";
      if (!id) continue;
      const title = typeof row?.title === "string" && row.title.trim() ? row.title.trim() : null;
      const parentId = typeof row?.parent_conversation_id === "string" && row.parent_conversation_id.trim()
        ? row.parent_conversation_id.trim()
        : null;
      const agentName = typeof row?.agent_name === "string" && row.agent_name.trim()
        ? row.agent_name.trim()
        : null;
      const projectRef = extractWorkspaceRef(row?.workspace_uris);
      entries.set(id, {
        title,
        project_ref: projectRef,
        parent_session_id: parentId,
        agent_nickname: agentName,
      });
    }
    // Subagents often leave workspace_uris blank in conversation_summaries; walk
    // parent links (cycle-guarded) so subagents still group with the parent workspace.
    for (const entry of entries.values()) {
      if (entry.project_ref || !entry.parent_session_id) continue;
      const visited = new Set();
      let parentId = entry.parent_session_id;
      while (parentId && !visited.has(parentId)) {
        visited.add(parentId);
        const parent = entries.get(parentId);
        if (!parent) break;
        if (parent.project_ref) {
          entry.project_ref = parent.project_ref;
          break;
        }
        parentId = parent.parent_session_id;
      }
    }
    const result = { entries, readFailed: false };
    rememberSummaryIndex(cacheKey, statKey, result);
    return result;
  } catch {
    return { entries: new Map(), readFailed: true };
  } finally {
    if (snapshot) snapshot.cleanup();
  }
}

function resetAntigravitySummaryCacheForTests() {
  summaryIndexCache.clear();
}

function summaryEntryDigest(rootDir, conversationId, fileStatKeyFn = defaultFileStatKey) {
  if (!rootDir || !conversationId) return "none";
  const index = loadAntigravitySummaryIndex(rootDir, fileStatKeyFn);
  if (index.readFailed) return "unreadable";
  const entry = index.entries.get(conversationId);
  if (!entry) return "none";
  return crypto
    .createHash("sha256")
    .update(JSON.stringify([
      entry.title,
      entry.project_ref,
      entry.parent_session_id,
      entry.agent_nickname,
    ]))
    .digest("hex")
    .slice(0, 16);
}

function dedupePathsByRealpath(paths) {
  const seen = new Set();
  const out = [];
  for (const target of paths || []) {
    if (!target || typeof target !== "string") continue;
    const key = realpathOrSelf(target);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(target);
  }
  return out;
}

async function discoverAntigravitySessionFiles({
  home = os.homedir(),
  env = process.env,
  deps = {},
  incomplete = [],
} = {}) {
  const platform = deps.platform || process.platform;
  const homedirFn = deps.homedir || os.homedir;
  const usingMachineHome = path.resolve(home) === path.resolve(homedirFn());
  const probeWsl = deps.probeWsl !== undefined ? Boolean(deps.probeWsl) : usingMachineHome;

  const geminiNativeValue = usingMachineHome && typeof env?.GEMINI_HOME === "string" && env.GEMINI_HOME.trim()
    ? env.GEMINI_HOME.trim()
    : path.join(home, ".gemini");
  const wslGeminiDir = platform === "win32" && probeWsl && wsl.shouldProbeWsl(env)
    ? (deps.discoverWslHome || wsl.discoverWslHome)(".gemini", { env })
    : null;
  const geminiPaths = resolveInstallPaths(
    { nativeValue: geminiNativeValue, wslValue: wslGeminiDir },
    env,
    { platform },
  );

  const extraT3Parents = [];
  if (platform === "win32" && probeWsl && wsl.shouldProbeWsl(env)) {
    const wslT3Home = (deps.discoverWslHome || wsl.discoverWslHome)(".t3", { env });
    if (wslT3Home) {
      extraT3Parents.push(path.join(wslT3Home, T3_ANTIGRAVITY_REL));
    }
  }
  // Fixture homes must never pick up the live user's T3 profiles via env override.
  const t3Env = usingMachineHome
    ? env
    : { HOME: home, TOKENTRACKER_T3_HOME: path.join(home, ".t3") };
  const hostDiscovery = await discoverT3AntigravityBrainDirs({
    home,
    env: t3Env,
    parents: extraT3Parents,
    platform,
  });
  for (const report of hostDiscovery.reports || []) {
    if (report.state === "unreadable") {
      incomplete.push({ path: report.path, error: report.error || "unreadable" });
    }
  }

  const agyHomeOverride = usingMachineHome && typeof env?.TOKENTRACKER_ANTIGRAVITY_HOME === "string" && env.TOKENTRACKER_ANTIGRAVITY_HOME.trim()
    ? path.join(env.TOKENTRACKER_ANTIGRAVITY_HOME.trim(), "brain")
    : null;

  const candidateBrainDirs = dedupePathsByRealpath([
    ...resolveAntigravityBrainDirs(geminiPaths.native),
    ...resolveAntigravityBrainDirs(geminiPaths.wsl),
    ...(agyHomeOverride ? [agyHomeOverride] : []),
    ...hostDiscovery.brainDirs,
    ...(Array.isArray(deps.extraBrainDirs) ? deps.extraBrainDirs : []),
  ]);

  const found = [];
  const seenFiles = new Set();
  for (const brainDir of candidateBrainDirs) {
    let entries;
    try {
      entries = await fsp.readdir(brainDir, { withFileTypes: true });
    } catch (error) {
      if (error?.code !== "ENOENT") {
        incomplete.push({ path: brainDir, error: error?.code || "unreadable" });
      }
      continue;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) {
        if (!entry.isSymbolicLink()) continue;
        try {
          if (!(await fsp.stat(path.join(brainDir, entry.name))).isDirectory()) continue;
        } catch {
          continue;
        }
      }
      const transcriptPath = path.join(brainDir, entry.name, ".system_generated", "logs", "transcript.jsonl");
      let st;
      try {
        st = await fsp.stat(transcriptPath);
      } catch (error) {
        if (error?.code !== "ENOENT" && error?.code !== "ENOTDIR") {
          incomplete.push({ path: transcriptPath, error: error?.code || "unreadable" });
        }
        continue;
      }
      if (!st.isFile()) continue;
      const key = realpathOrSelf(transcriptPath);
      if (seenFiles.has(key)) continue;
      seenFiles.add(key);
      found.push(transcriptPath);
    }
  }
  found.sort((a, b) => a.localeCompare(b));
  return found;
}

function antigravitySessionDependencies(files) {
  const deps = [];
  const seen = new Set();
  const seenRoots = new Set();
  const add = (target) => {
    if (!target || seen.has(target)) return;
    seen.add(target);
    deps.push(target);
  };
  for (const filePath of files || []) {
    const dbPath = resolveAntigravityDbPath(filePath);
    if (dbPath) {
      // Track db + WAL/journal only; `-shm` mutates on read-only SQLite open.
      add(dbPath);
      add(`${dbPath}-wal`);
      add(`${dbPath}-journal`);
    }
    const parsed = parseAntigravityTranscriptPath(filePath);
    if (parsed?.rootDir && !seenRoots.has(parsed.rootDir)) {
      seenRoots.add(parsed.rootDir);
      const summariesDb = antigravitySummaryDbPath(parsed.rootDir);
      add(summariesDb);
      add(`${summariesDb}-wal`);
      add(`${summariesDb}-journal`);
      add(path.join(parsed.rootDir, "settings.json"));
    }
  }
  return deps;
}

function antigravityEntryStatKey(filePath, fileStatKeyFn = defaultFileStatKey) {
  const transcriptStat = fileStatKeyFn(filePath);
  if (!transcriptStat) return null;
  const dbPath = resolveAntigravityDbPath(filePath);
  const dbStat = dbPath ? sqliteDataStatKey(dbPath, fileStatKeyFn) : "none";
  const parsed = parseAntigravityTranscriptPath(filePath);
  const settingsStat = parsed?.rootDir
    ? (fileStatKeyFn(path.join(parsed.rootDir, "settings.json")) || "missing")
    : "missing";
  const summaryDigest = summaryEntryDigest(parsed?.rootDir, parsed?.conversationId, fileStatKeyFn);
  return `${transcriptStat}|db:${dbStat}|settings:${settingsStat}|summary:${summaryDigest}`;
}

function hasInlineTokenUsage(entry) {
  return (
    Number.isFinite(entry?.input_tokens) ||
    Number.isFinite(entry?.cache_read_tokens) ||
    Number.isFinite(entry?.cache_creation_tokens) ||
    Number.isFinite(entry?.output_tokens) ||
    Number.isFinite(entry?.reasoning_tokens)
  );
}

function fingerprintText(text) {
  if (typeof text !== "string") return "";
  const normalized = text.trim();
  if (!normalized) return "";
  return crypto.createHash("sha256").update(normalized).digest("hex");
}

function toolCallName(call) {
  if (!call || typeof call !== "object") return "";
  const raw = call.name ?? call.tool_name ?? call.function?.name;
  return typeof raw === "string" ? raw.trim().toLowerCase() : "";
}

async function readAntigravitySession(filePath) {
  const parsedPath = parseAntigravityTranscriptPath(filePath);
  const conversationId = parsedPath?.conversationId || null;
  const rootDir = parsedPath?.rootDir || null;
  const summaryIndex = rootDir ? loadAntigravitySummaryIndex(rootDir) : null;
  const summaryEntry = conversationId && summaryIndex && !summaryIndex.readFailed
    ? summaryIndex.entries.get(conversationId) || null
    : null;

  const dbPath = resolveAntigravityDbPath(filePath);
  const dbExists = Boolean(dbPath && fs.existsSync(dbPath));
  const stepMap = dbExists ? readAntigravityConversationDb(dbPath) : null;
  if (dbExists && stepMap === null) {
    throw new Error(`Antigravity conversation SQLite is temporarily unreadable: ${dbPath}`);
  }

  let currentModel = await readAntigravityDefaultModel(filePath);
  let lastPlannerModel = null;
  let contextTokens = 0;
  let previousContextTokens = 0;

  const tokens = emptyUsage();
  const modelUsage = new Map();
  const buckets = new Map();
  const editTurnsByModel = new Map();
  const agentTypes = new Map();
  const times = [];

  let turns = 0;
  let editTurns = 0;
  let retryTurns = 0;
  let subagentCalls = 0;
  let modelCalls = 0;
  let toolCalls = 0;
  let toolFailures = 0;
  let errorCount = 0;
  let contextTokensUsed = 0;
  let hasExactUsage = false;
  let hasEstimatedUsage = false;

  let turnOpen = false;
  let hadEdit = false;
  let turnModel = currentModel || null;
  let lastPromptFingerprint = "";

  const closeTurn = () => {
    if (hadEdit) {
      editTurns += 1;
      const owner = turnModel || "antigravity-unknown";
      editTurnsByModel.set(owner, (editTurnsByModel.get(owner) || 0) + 1);
    }
    hadEdit = false;
    turnOpen = false;
  };

  // Verify openability synchronously before streaming so missing/unreadable files
  // throw deterministically instead of surfacing asynchronously half-way.
  await fsp.access(filePath, fs.constants.R_OK);
  const stream = fs.createReadStream(filePath);
  try {
    for await (const rec of physicalJsonlRecords(stream, {
      invalidUtf8: "record",
      maxRecordBytes: ANTIGRAVITY_MAX_RECORD_BYTES,
    })) {
      if (rec.oversized || !rec.utf8Valid || !rec.line) continue;
      const trimmed = rec.line.trim();
      if (!trimmed) continue;
      let entry;
      try {
        entry = JSON.parse(trimmed);
      } catch {
        continue;
      }
      if (!entry || typeof entry !== "object") continue;

      const ts = parseIsoTimestampMs(entry.created_at);
      if (ts !== null) times.push(ts);

      if (entry.type === "ERROR_MESSAGE" || entry.status === "ERROR" || Boolean(entry.error)) {
        errorCount += 1;
      }
      if ((entry.type === "TOOL_RESULT" || entry.type === "TOOL_RESPONSE") && (entry.status === "ERROR" || Boolean(entry.error))) {
        toolFailures += 1;
      }

      if (entry.type === "USER_INPUT" || entry.type === "USER_SETTINGS_CHANGE") {
        const selected = parseAntigravityModelSelection(entry.content);
        if (selected) currentModel = selected;
      }

      if (entry.type === "USER_INPUT") {
        closeTurn();
        turnOpen = true;
        turns += 1;
        turnModel = currentModel || null;
        const fp = fingerprintText(entry.content);
        if (fp && fp === lastPromptFingerprint) retryTurns += 1;
        if (fp) lastPromptFingerprint = fp;
        contextTokens += antigravityContextTokens(entry);
        continue;
      }

      if (entry.type !== "PLANNER_RESPONSE") {
        contextTokens += antigravityContextTokens(entry);
        continue;
      }

      modelCalls += 1;
      const eventContextTokens = antigravityContextTokens(entry);
      const dbTurn = stepMap && Number.isFinite(entry.step_index)
        ? stepMap.get(entry.step_index)
        : null;
      const dbContextTokens = dbTurn && dbTurn.contextTokens > 0 ? dbTurn.contextTokens : 0;

      const resolvedModel =
        (dbTurn?.model ? normalizeAntigravityTranscriptModel(dbTurn.model) : null) ||
        (entry.model ? normalizeAntigravityTranscriptModel(entry.model) : null) ||
        currentModel ||
        "antigravity-unknown";
      if (resolvedModel !== "antigravity-unknown") {
        currentModel = resolvedModel;
        turnModel = resolvedModel;
      }

      if (Array.isArray(entry.tool_calls)) {
        for (const call of entry.tool_calls) {
          toolCalls += 1;
          const name = toolCallName(call);
          if (!name) continue;
          if (turnOpen && EDIT_TOOLS.has(name)) hadEdit = true;
          if (AGENT_TOOLS.has(name)) {
            subagentCalls += 1;
            agentTypes.set(name, (agentTypes.get(name) || 0) + 1);
          }
        }
      }

      const delta = emptyUsage();
      if (dbTurn?.hasUsageMetadata) {
        const uncached = count(dbTurn.uncachedInput);
        const cached = count(dbTurn.cachedInput);
        const reasoning = count(dbTurn.reasoningOutput);
        let output = 0;
        if (Number.isFinite(dbTurn.textOutput) && dbTurn.textOutput > 0) {
          output = count(dbTurn.textOutput);
        } else if (Number.isFinite(dbTurn.outputTokens)) {
          output = Math.max(0, count(dbTurn.outputTokens) - reasoning);
        }
        delta.input_tokens = uncached;
        delta.cached_input_tokens = cached;
        delta.output_tokens = output;
        delta.reasoning_output_tokens = reasoning;
        delta.total_tokens = uncached + cached + output + reasoning;
        contextTokens = dbContextTokens > 0 ? dbContextTokens : uncached + cached;
        if (delta.total_tokens > 0) {
          hasExactUsage = true;
          contextTokensUsed = Math.max(contextTokensUsed, contextTokens);
        }
      } else if (hasInlineTokenUsage(entry)) {
        // Newer Antigravity transcripts emit inline `input_tokens`, which is
        // already uncached input (consecutive steps satisfy
        // cache_read[n+1] ~= cache_read[n] + input[n]). Do not subtract cache.
        const uncached = count(entry.input_tokens);
        const cached = count(entry.cache_read_tokens);
        const created = count(entry.cache_creation_tokens);
        const output = count(entry.output_tokens);
        const reasoning = count(entry.reasoning_tokens);
        delta.input_tokens = uncached;
        delta.cached_input_tokens = cached;
        delta.cache_creation_input_tokens = created;
        delta.output_tokens = output;
        delta.reasoning_output_tokens = reasoning;
        delta.total_tokens = uncached + cached + created + output + reasoning;
        contextTokens = dbContextTokens > 0 ? dbContextTokens : uncached + cached + created;
        if (delta.total_tokens > 0) {
          hasExactUsage = true;
          contextTokensUsed = Math.max(contextTokensUsed, contextTokens);
        }
      } else {
        if (dbContextTokens > 0) contextTokens = dbContextTokens;
        if (lastPlannerModel && resolvedModel !== lastPlannerModel) {
          previousContextTokens = 0;
        }
        const inputDelta = Math.max(0, contextTokens - previousContextTokens);
        const outputTokens =
          antigravityValueTokens(typeof entry.content === "string" ? entry.content : "") +
          antigravityValueTokens(entry.tool_calls);
        const reasoningTokens = antigravityValueTokens(
          typeof entry.thinking === "string" ? entry.thinking : "",
        );
        delta.input_tokens = inputDelta;
        delta.output_tokens = outputTokens;
        delta.reasoning_output_tokens = reasoningTokens;
        delta.total_tokens = inputDelta + outputTokens + reasoningTokens;
        if (delta.total_tokens > 0) {
          hasEstimatedUsage = true;
          contextTokensUsed = Math.max(contextTokensUsed, contextTokens);
        }
      }

      if (delta.total_tokens > 0) {
        addUsage(tokens, delta);
        const row = modelUsage.get(resolvedModel) || {
          model: resolvedModel,
          ...emptyUsage(),
          usage_events: 0,
        };
        addUsage(row, delta);
        row.usage_events += 1;
        modelUsage.set(resolvedModel, row);

        if (ts !== null) {
          const bucketTime = new Date(Math.floor(ts / 60_000) * 60_000).toISOString();
          const bucketKey = `${resolvedModel}\u0000${bucketTime}`;
          const bucket = buckets.get(bucketKey) || {
            model: resolvedModel,
            timestamp: bucketTime,
            ...emptyUsage(),
            usage_events: 0,
          };
          addUsage(bucket, delta);
          bucket.usage_events += 1;
          buckets.set(bucketKey, bucket);
        }

        previousContextTokens = contextTokens;
        lastPlannerModel = resolvedModel;
      }

      contextTokens += eventContextTokens;
    }
  } finally {
    stream.destroy();
  }
  closeTurn();

  if (!tokens.total_tokens && !turns) return null;

  times.sort((a, b) => a - b);
  let activeMs = 0;
  for (let i = 1; i < times.length; i += 1) {
    const gap = times[i] - times[i - 1];
    if (gap > 0 && gap <= ACTIVE_GAP_MS) activeMs += gap;
  }

  const models = [...modelUsage.values()].map((row) => ({
    ...row,
    edit_turns: editTurnsByModel.get(row.model) || 0,
  }));

  const usagePrecision = hasExactUsage
    ? (hasEstimatedUsage ? "mixed" : "reported")
    : null;
  const usageSource = dbExists && hasExactUsage && !hasEstimatedUsage
    ? "antigravity-sqlite-metadata"
    : (hasExactUsage ? "antigravity-transcript-metadata" : "antigravity-estimated");

  return {
    identity: conversationId || path.resolve(filePath),
    files: [filePath, ...(dbExists ? [dbPath] : [])],
    session_id: conversationId,
    parent_session_id: summaryEntry?.parent_session_id || null,
    agent_nickname: summaryEntry?.agent_nickname || null,
    agent_role: null,
    thread_source: summaryEntry?.parent_session_id ? "subagent" : null,
    title: summaryEntry?.title || null,
    project_ref: summaryEntry?.project_ref || null,
    model: models.length === 1 ? models[0].model : (models.length > 1 ? "mixed" : "antigravity-unknown"),
    model_usage: models,
    usage_buckets: [...buckets.values()],
    tokens,
    turns,
    edit_turns: editTurns,
    retry_turns: retryTurns,
    subagent_calls: subagentCalls,
    subagent_types: Object.fromEntries([...agentTypes.entries()].sort()),
    usage_events: models.reduce((sum, row) => sum + count(row.usage_events), 0),
    model_calls: modelCalls,
    tool_calls: toolCalls,
    tool_failures: toolFailures,
    error_count: errorCount,
    context_tokens_used: contextTokensUsed,
    usage_precision: usagePrecision,
    started_at: times.length ? new Date(times[0]).toISOString() : null,
    ended_at: times.length ? new Date(times[times.length - 1]).toISOString() : null,
    active_ms: activeMs,
    provenance: {
      source: "local-session-log",
      confidence: hasExactUsage && !hasEstimatedUsage ? "observed" : "inferred",
      retry_confidence: "inferred",
      content_retained: false,
      usage: usageSource,
    },
  };
}

async function readAntigravitySessions(filePaths, { onSkip = null } = {}) {
  const files = [...new Set((filePaths || []).filter(Boolean))].sort((a, b) => a.localeCompare(b));
  const rows = [];
  let skippedFiles = 0;
  for (const filePath of files) {
    try {
      const row = await readAntigravitySession(filePath);
      if (row) rows.push(row);
    } catch (error) {
      skippedFiles += 1;
      if (typeof onSkip === "function") onSkip(filePath, error);
    }
  }
  Object.defineProperty(rows, "skippedFiles", { value: skippedFiles, enumerable: false });
  return rows;
}

module.exports = {
  parseAntigravityTranscriptPath,
  discoverAntigravitySessionFiles,
  antigravitySessionDependencies,
  antigravityEntryStatKey,
  loadAntigravitySummaryIndex,
  readAntigravitySession,
  readAntigravitySessions,
  resetAntigravitySummaryCacheForTests,
};
