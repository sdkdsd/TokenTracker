"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createZstdDecompress } = require("node:zlib");
const { rolloutSessionIdFromPath } = require("../codex-rollout-parser");
const { resolveZcodeInstallPaths, resolveDshHomes } = require("../rollout");
const { resolveZcodeNativeDbPath, resolveInstallPaths } = require("../install-resolver");
const { readCursorStateSummary } = require("../cursor-store");
const wsl = require("../wsl-probe");
const { discoverDshSessionFiles } = require("../dsh-session");
const { discoverAntigravitySessionFiles } = require("../antigravity-session");
const { resolveOpencodeNativeRoots } = require("../opencode-discovery");
const { resolveScanRoots, loadProfileNames, appendUniqueDirs, dedupeDirsByRealpath, expandHome, scanRootDirState } = require("../scan-roots");

// Multi-root discovery: on Windows a native install and a WSL one both count.
// `sync` already walks both Claude homes (src/commands/sync.js), so without this
// the WSL work lands in the token totals but is invisible in the session browser
// and its project list. TOKENTRACKER_WSL_MODE gates which sides are probed;
// duplicated files synced between environments collapse via the Codex session-id
// pass below and claudeMessageDedupKey downstream.
function providerRoots(home, providerDir, env, deps = {}) {
  const platform = deps.platform || process.platform;
  const homedir = deps.homedir || os.homedir;
  const discoverWslHome = deps.discoverWslHome || wsl.discoverWslHome;
  const roots = [];
  if (platform !== "win32" || wsl.shouldProbeNative(env)) {
    const useProcessCodexHome = providerDir === ".codex"
      && path.resolve(home) === path.resolve(homedir())
      && typeof env?.CODEX_HOME === "string"
      && env.CODEX_HOME.trim();
    // Same normalization as sync / the cursor store (scan-roots.expandHome):
    // a relative CODEX_HOME is anchored to home, never to process.cwd(), so
    // the browser walks the exact root the cursors were keyed under.
    const nativeRoot = useProcessCodexHome
      ? expandHome(env.CODEX_HOME, home)
      : path.join(home, providerDir);
    roots.push(nativeRoot);
  }
  // Only the machine's own home has a WSL sibling worth probing.
  // discoverWslHome resolves \\wsl$ independently of `home`, so probing for an
  // injected home (tests, a custom HOME) would splice the machine's live WSL
  // sessions into what the caller expects to be an isolated tree.
  //
  // This defaults rather than hard-codes: the whole reason to thread a
  // non-default home is to scan a tree that is not os.homedir(), and such a
  // caller would otherwise lose WSL discovery silently, with nothing failing.
  // `probeWsl` is the deliberate opt-in for that case.
  const probeWsl = deps.probeWsl !== undefined
    ? Boolean(deps.probeWsl)
    : path.resolve(home) === path.resolve(homedir());
  if (platform === "win32" && probeWsl && wsl.shouldProbeWsl(env)) {
    const wslRoot = discoverWslHome(providerDir, { env });
    if (wslRoot) roots.push(wslRoot);
  }
  // Extra roots (#657), mirroring src/commands/sync.js: CLAUDE_CONFIG_DIR is
  // the spawning process's implicit Claude root (additive — ~/.claude stays
  // scanned), and config.scanRoots.<provider> arrives as deps.extraRoots from
  // discoverSessionFiles. Extras are realpath-deduped against the roots above
  // so one directory listed under two spellings is walked once.
  const extras = [];
  const useProcessClaudeConfigDir = providerDir === ".claude"
    && path.resolve(home) === path.resolve(homedir())
    && typeof env?.CLAUDE_CONFIG_DIR === "string"
    && env.CLAUDE_CONFIG_DIR.trim();
  if (useProcessClaudeConfigDir) extras.push(expandHome(env.CLAUDE_CONFIG_DIR, home));
  for (const extra of Array.isArray(deps.extraRoots) ? deps.extraRoots : []) {
    if (typeof extra === "string" && extra) extras.push(path.resolve(extra));
  }
  return appendUniqueDirs([...new Set(roots)], extras);
}

// Group one logical session discovered under more than one root. A group is
// scanned as a unit so identical prefixes count once while divergent tails are
// both retained. Same-UUID siblings inside one Claude root stay separate: the
// path alone cannot prove which one a file in another root mirrors.
//
// Codex gets this from its session-id pass below; Claude only ever had per-file
// message dedup (`claudeMessageDedupKey` inside `scanClaudeSession`), which
// cannot see a second copy of the same file under a different path spelling.
// Every discovered path becomes its own row keyed by the resolved file path, so
// a WSL `$HOME` pointing at the Windows profile — the same files reachable as
// both `C:\Users\dev\.claude\...` and `\\wsl$\Ubuntu\home\dev\.claude\...` —
// duplicated sessions in the browser, the project list and the CSV export.
//
// Cross-root only, on purpose: a single root is passed through verbatim, so
// single-install machines are unaffected, and two same-named files inside one
// tree stay distinct (unproven identity must not delete a session). A basename
// without a session UUID never participates either.
function groupClaudeFilesAcrossRoots(groups) {
  const rootGroups = (groups || []).filter((group) => Array.isArray(group) && group.length > 0);
  if (rootGroups.length <= 1) return [...new Set(rootGroups[0] || [])].map((filePath) => [filePath]);
  const sessionIdOf = (filePath) =>
    path.basename(filePath).match(/^([0-9a-f-]{36})\.jsonl$/i)?.[1] || null;

  // A UUID appearing twice inside ONE root has no resolvable identity: nothing
  // in the paths says which sibling a copy in another root mirrors. Collapsing
  // by mtime there would evict a genuinely distinct transcript — and, when the
  // other root mirrors the sibling rather than the first file, keep that content
  // twice. Such UUIDs opt out of dedup entirely; an ambiguous duplicate is
  // cheap, a deleted session is not.
  const ambiguous = new Set();
  for (const group of rootGroups) {
    const seenHere = new Set();
    for (const filePath of group) {
      const id = sessionIdOf(filePath);
      if (!id) continue;
      if (seenHere.has(id)) ambiguous.add(id);
      seenHere.add(id);
    }
  }

  const groupedBySession = new Map();
  for (const group of rootGroups) {
    for (const filePath of group) {
      const id = sessionIdOf(filePath);
      if (!id || ambiguous.has(id)) continue;
      if (!groupedBySession.has(id)) groupedBySession.set(id, []);
      const paths = groupedBySession.get(id);
      if (!paths.includes(filePath)) paths.push(filePath);
    }
  }

  // Preserve root order and the first path as the representative cache key.
  const ordered = [];
  const emitted = new Set();
  for (const group of rootGroups) {
    for (const filePath of group) {
      const id = sessionIdOf(filePath);
      if (!id || ambiguous.has(id)) {
        if (!emitted.has(filePath)) {
          ordered.push([filePath]);
          emitted.add(filePath);
        }
        continue;
      }
      if (emitted.has(id)) continue;
      ordered.push(groupedBySession.get(id) || [filePath]);
      emitted.add(id);
    }
  }
  return ordered;
}

function sameFileContent(filePaths) {
  if (!Array.isArray(filePaths) || filePaths.length <= 1) return true;
  try {
    const first = fs.readFileSync(filePaths[0]);
    return filePaths.slice(1).every((filePath) => {
      const candidate = fs.readFileSync(filePath);
      return candidate.length === first.length && candidate.equals(first);
    });
  } catch {
    return false;
  }
}

// Compatibility helper used by focused discovery tests and callers that only
// need a flat list. Only byte-identical mirrors collapse; divergent copies are
// all returned so no transcript tail is discarded.
function dedupeClaudeFilesAcrossRoots(groups) {
  const mtimeOf = (filePath) => {
    try { return fs.statSync(filePath).mtimeMs; } catch { return -Infinity; }
  };
  const out = [];
  for (const filePaths of groupClaudeFilesAcrossRoots(groups)) {
    if (filePaths.length <= 1 || !sameFileContent(filePaths)) {
      out.push(...filePaths);
      continue;
    }
    out.push(filePaths.reduce((winner, candidate) => (
      mtimeOf(candidate) > mtimeOf(winner) ? candidate : winner
    )));
  }
  return [...new Set(out)];
}

async function groupCodexFiles(filePaths) {
  const ordered = [];
  const bySession = new Map();
  for (const filePath of [...new Set(filePaths || [])]) {
    const id = rolloutSessionIdFromPath(filePath)?.toLowerCase() || await codexIdentity(filePath);
    let group = bySession.get(id);
    if (!group) {
      group = [];
      bySession.set(id, group);
      ordered.push(group);
    }
    group.push(filePath);
  }
  return ordered;
}


// Both desktop and CLI generally name the rollout after the same thread UUID.
// A renamed or imported JSONL can lack that suffix. In that case only inspect
// the first record, bounded to 16 KiB. Never use prompt text as identity.
async function codexIdentity(filePath) {
  const limit = 16384;
  const source = fs.createReadStream(filePath, { highWaterMark: limit });
  const stream = filePath.endsWith(".jsonl") ? source : createZstdDecompress({ chunkSize: limit });
  try {
    if (stream !== source) {
      source.on("error", (error) => stream.destroy(error));
      source.pipe(stream);
    }
    let header = Buffer.alloc(0);
    for await (const chunk of stream) {
      header = Buffer.concat([header, chunk.subarray(0, limit - header.length)]);
      if (header.includes(10) || header.length === limit) break;
    }
    const head = JSON.parse(header.toString("utf8").split("\n", 1)[0]);
    if (head?.type === "session_meta" && typeof head?.payload?.id === "string" && head.payload.id) {
      return head.payload.id.toLowerCase();
    }
  } catch { /* The scanner reports inaccessible files or incomplete records. */ }
  finally {
    source.destroy();
    stream.destroy();
  }
  return filePath;
}

// The usage inventory deliberately tolerates missing directories. For a
// persisted session inventory we must distinguish deletion from access loss,
// including failures inside a year/month/day subdirectory.
async function walk(root, accepts, incomplete) {
  const out = [];
  const pending = [root];
  while (pending.length) {
    const dir = pending.pop();
    let entries;
    try {
      entries = await fs.promises.readdir(dir, { withFileTypes: true });
    } catch (error) {
      if (error.code !== "ENOENT") incomplete.push({ path: dir, error: error.code });
      continue;
    }
    for (const entry of entries) {
      if (entry.isDirectory()) pending.push(path.join(dir, entry.name));
      else if (entry.isFile() && accepts(entry.name)) out.push(path.join(dir, entry.name));
    }
  }
  return out.sort((a, b) => a.localeCompare(b));
}

function configuredRoots({ home, env, deps, scanRoots, incomplete }, source) {
  const extraRoots = [];
  for (const root of scanRoots[source] || []) {
    const dir = expandHome(root, home);
    if (!dir) continue;
    const state = scanRootDirState(dir);
    if (state.error) incomplete.push({ path: dir, error: state.error });
    if (state.exists) extraRoots.push(dir);
  }
  return providerRoots(home, "." + source, env, { ...deps, extraRoots });
}

async function claude(context) {
  const roots = configuredRoots(context, "claude");
  const dirs = dedupeDirsByRealpath(roots.map((r) => path.join(r, "projects")));
  const groups = [];
  const { home, env } = context;
  const trackerDir = path.join(home, ".tokentracker", "tracker");
  let profiles = new Map();
  if (context.profileSources) {
    let config = null;
    try { config = JSON.parse(await fs.promises.readFile(path.join(trackerDir, "config.json"), "utf8")); }
    catch { /* No profile configuration. */ }
    if (config?.splitScanRoots) {
      const scan = resolveScanRoots({
        home, env, config: { ...config, scanRoots: context.scanRoots },
        base: { claude: [path.join(home, ".claude")] },
        profileNames: await loadProfileNames(trackerDir),
      });
      profiles = new Map(scan.claude.filter((entry) => entry.profile && entry.exists)
        .map((entry) => [path.join(entry.path, "projects"), entry.source]));
    }
  }
  for (const dir of dirs) {
    const files = await walk(dir, (name) => name.endsWith(".jsonl"), context.incomplete);
    if (profiles.has(dir)) for (const file of files) context.profileSources.set(file, profiles.get(dir));
    groups.push(files);
  }
  return groupClaudeFilesAcrossRoots(groups).filter((files) => !files.some((file) =>
    file.split(path.sep).some((s) => s.endsWith("--claude-mem-observer-sessions"))));
}

async function codex(context) {
  const roots = configuredRoots(context, "codex");
  const all = [];
  for (const dir of ["sessions", "archived_sessions"]) {
    for (const root of roots) {
      const entries = await walk(path.join(root, dir), (name) => /^rollout-.*\.jsonl(?:\.zstd?)?$/.test(name), context.incomplete);
      all.push(...entries);
    }
  }
  return groupCodexFiles(all);
}

function wslDir({ home, env, deps }, provider) {
  const machine = path.resolve(home) === path.resolve((deps.homedir || os.homedir)());
  return (deps.platform || process.platform) === "win32" && (deps.probeWsl ?? machine) && wsl.shouldProbeWsl(env)
    ? (deps.discoverWslHome || wsl.discoverWslHome)(provider, { env }) : null;
}

// On Windows, existsSync also returns false for access denied. Treat denied
// paths as an incomplete scan so they cannot evict an existing database.
function checkPath(context) {
  return (file) => {
    try { return Boolean(fs.statSync(file, { throwIfNoEntry: false })); }
    catch (error) {
      context.incomplete.push({ path: file, error: error.code || "STAT_FAILED" });
      return false;
    }
  };
}

async function zcode(context) {
  const { home, env, deps } = context;
  const platform = deps.platform || process.platform;
  const existsSync = checkPath(context);
  const nativePath = (deps.resolveZcodeNativeDbPath || resolveZcodeNativeDbPath)({ home, env, platform, deps: { existsSync } });
  const wslHome = wslDir(context, ".zcode");
  const { cursors } = platform === "win32"
    ? await readCursorStateSummary({ trackerDir: path.join(home, ".tokentracker", "tracker") }) : {};
  const installs = resolveZcodeInstallPaths({
    nativeValue: platform === "win32" || (nativePath && existsSync(nativePath)) ? nativePath : null,
    wslValue: wslHome ? path.join(wslHome, "cli", "db", "db.sqlite") : null,
  }, env, { platform, cursors, existsSync });
  return [...new Set(Object.values(installs).filter(Boolean))];
}

function opencode(context) {
  const { home, env, deps } = context;
  const existsSync = checkPath(context);
  const platform = deps.platform || process.platform;
  const { primary: nativeValue, extra } = resolveOpencodeNativeRoots({
    home, env, platform, allowHomeFallback: false,
  });
  const installs = resolveInstallPaths({ nativeValue, wslValue: wslDir(context, ".local/share/opencode") },
    env, { platform, existsSync });
  const dirs = [installs.native, ...(platform !== "win32" || wsl.shouldProbeNative(env) ? extra : []), installs.wsl];
  const databases = dirs.filter(Boolean).map((dir) => path.join(dir, "opencode.db")).filter(existsSync);
  return dedupeDirsByRealpath(databases);
}

function dsh({ home, env, deps, incomplete }) {
  const machine = path.resolve(home) === path.resolve((deps.homedir || os.homedir)());
  const roots = machine ? resolveDshHomes(env, { nativeHome: path.join(home, ".dsh") }) : [path.join(home, ".dsh")];
  return discoverDshSessionFiles(dedupeDirsByRealpath(roots), incomplete);
}

module.exports = { claude, codex, zcode, opencode, dsh, antigravity: discoverAntigravitySessionFiles,
  providerRoots, dedupeClaudeFilesAcrossRoots };
