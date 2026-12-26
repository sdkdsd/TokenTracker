const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");

const { cmdSync, drainQueueToCloud } = require("../src/commands/sync");
const { openLock } = require("../src/lib/fs");
const publicAnon = "synthetic-unused";

function tokenCountLine({ ts, totalTokens }) {
  const usage = {
    input_tokens: totalTokens,
    cached_input_tokens: 0,
    output_tokens: 0,
    reasoning_output_tokens: 0,
    total_tokens: totalTokens,
  };
  return JSON.stringify({
    type: "event_msg",
    timestamp: ts,
    payload: { type: "token_count", info: { last_token_usage: usage, total_token_usage: usage } },
  });
}

async function writeCodexRollout(codexHome, date, uuid, totalTokens) {
  const [year, month, day] = date.split("-");
  const dir = path.join(codexHome, "sessions", year, month, day);
  await fs.mkdir(dir, { recursive: true });
  const filePath = path.join(dir, `rollout-${date}T00-00-00-${uuid}.jsonl`);
  await fs.writeFile(filePath, tokenCountLine({ ts: `${date}T00:00:00.000Z`, totalTokens }) + "\n", "utf8");
  return filePath;
}

async function writeEveryCodeRollout(codeHome, date, uuid, totalTokens) {
  const [year, month, day] = date.split("-");
  const dir = path.join(codeHome, "sessions", year, month, day);
  await fs.mkdir(dir, { recursive: true });
  const filePath = path.join(dir, `rollout-${date}T00-00-00-${uuid}.jsonl`);
  await fs.writeFile(filePath, tokenCountLine({ ts: `${date}T00:00:00.000Z`, totalTokens }) + "\n", "utf8");
  return filePath;
}

async function writeAcodeRollout(acodeHome, date, uuid, totalTokens) {
  const [year, month, day] = date.split("-");
  const dir = path.join(acodeHome, "sessions", year, month, day);
  await fs.mkdir(dir, { recursive: true });
  const filePath = path.join(dir, `rollout-${date}T00-00-00-${uuid}.jsonl`);
  const body = [
    JSON.stringify({
      type: "turn_context",
      timestamp: `${date}T00:00:00.000Z`,
      payload: { model: "xopglm52" },
    }),
    tokenCountLine({ ts: `${date}T00:00:01.000Z`, totalTokens }),
  ].join("\n") + "\n";
  await fs.writeFile(filePath, body, "utf8");
  return filePath;
}

async function writeArchivedAcodeRollout(acodeHome, date, uuid, totalTokens) {
  const dir = path.join(acodeHome, "archived_sessions");
  await fs.mkdir(dir, { recursive: true });
  const filePath = path.join(dir, `rollout-${date}T00-00-00-${uuid}.jsonl`);
  const body = [
    JSON.stringify({
      type: "turn_context",
      timestamp: `${date}T00:00:00.000Z`,
      payload: { model: "xopglm52" },
    }),
    tokenCountLine({ ts: `${date}T00:00:01.000Z`, totalTokens }),
  ].join("\n") + "\n";
  await fs.writeFile(filePath, body, "utf8");
  return filePath;
}

async function writeArchivedCodexRollout(codexHome, date, uuid, totalTokens) {
  const dir = path.join(codexHome, "archived_sessions", "nested", uuid);
  await fs.mkdir(dir, { recursive: true });
  const filePath = path.join(dir, `rollout-${date}T00-00-00-${uuid}.jsonl`);
  await fs.writeFile(filePath, tokenCountLine({ ts: `${date}T00:00:00.000Z`, totalTokens }) + "\n", "utf8");
  return filePath;
}

async function writeClaudeSession(home, date, sessionId, totalTokens) {
  const dir = path.join(home, ".claude", "projects", "sample");
  await fs.mkdir(dir, { recursive: true });
  const filePath = path.join(dir, `${sessionId}.jsonl`);
  await fs.writeFile(
    filePath,
    JSON.stringify({
      type: "assistant",
      timestamp: `${date}T00:00:00.000Z`,
      requestId: `request-${sessionId}`,
      message: {
        id: `message-${sessionId}`,
        model: "claude-sonnet-4-5",
        usage: {
          input_tokens: totalTokens,
          output_tokens: 0,
          cache_read_input_tokens: 0,
          cache_creation_input_tokens: 0,
        },
      },
    }) + "\n",
    "utf8",
  );
  return filePath;
}

async function writeReasonixTelemetry(home, sessionId) {
  const dir = path.join(home, ".reasonix", "projects", "sample", "sessions");
  await fs.mkdir(dir, { recursive: true });
  const basePath = path.join(dir, `${sessionId}.jsonl`);
  await fs.writeFile(`${basePath}.telemetry.json`, JSON.stringify({
    version: 2,
    usage: {
      promptTokens: 61,
      cacheMissTokens: 21,
      cacheWriteTokens: 5,
      completionTokens: 9,
      reasoningTokens: 4,
      requestCount: 2,
    },
  }));
  await fs.writeFile(`${basePath}.meta`, JSON.stringify({
    id: sessionId,
    model: "route/deepseek-reasoner",
    updated_at: "2026-06-30T00:00:00.000Z",
  }));
}

async function writeMuseSession(home, sessionId) {
  const dir = path.join(home, ".local", "share", "muse", "sessions", "2026", "06", "30", sessionId);
  await fs.mkdir(dir, { recursive: true });
  const at = Date.parse("2026-06-30T10:15:00Z") * 1000;
  const records = [
    {
      id: `${sessionId}-model`,
      recorded_at: at,
      payload_type: "run.model.configured",
      payload: { kind: "run_model", record: { run_stream: { kind: "run", id: "run-1" }, model_id: "muse-wonder-full-1.0" } },
    },
    {
      id: `${sessionId}-usage`,
      recorded_at: at,
      payload_type: "runtime.session",
      payload: {
        kind: "run",
        run_id: "run-1",
        event: {
          kind: "goal_usage_attribution",
          record: {
            usage_id: `${sessionId}-usage`,
            usage_family: "provider",
            quantity: { unit: "tokens", reported: true, input_tokens: 100, cached_tokens: 60, output_tokens: 9, reasoning_tokens: 4 },
          },
        },
      },
    },
  ];
  await fs.writeFile(path.join(dir, "session.jsonl"), records.map((r) => JSON.stringify(r)).join("\n") + "\n");
}

async function withTempSyncEnv(fn) {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "tokentracker-background-"));
  const saved = {
    TZ: process.env.TZ,
    HOME: process.env.HOME,
    USERPROFILE: process.env.USERPROFILE,
    APPDATA: process.env.APPDATA,
    LOCALAPPDATA: process.env.LOCALAPPDATA,
    CODEX_HOME: process.env.CODEX_HOME,
    CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR,
    CODE_HOME: process.env.CODE_HOME,
    TOKENTRACKER_ACODE_HOME: process.env.TOKENTRACKER_ACODE_HOME,
    GEMINI_HOME: process.env.GEMINI_HOME,
    KIMI_HOME: process.env.KIMI_HOME,
    KIMI_CODE_HOME: process.env.KIMI_CODE_HOME,
    OPENCODE_HOME: process.env.OPENCODE_HOME,
    XDG_DATA_HOME: process.env.XDG_DATA_HOME,
    TOKENTRACKER_REASONIX_HOME: process.env.TOKENTRACKER_REASONIX_HOME,
    TOKENTRACKER_MUSE_HOME: process.env.TOKENTRACKER_MUSE_HOME,
    TOKENTRACKER_TRAE_HOME: process.env.TOKENTRACKER_TRAE_HOME,
    TOKENTRACKER_TRAE_DB: process.env.TOKENTRACKER_TRAE_DB,
    REASONIX_STATE_HOME: process.env.REASONIX_STATE_HOME,
    TOKENTRACKER_DEVICE_TOKEN: process.env.TOKENTRACKER_DEVICE_TOKEN,
    TOKENTRACKER_LOCAL_SYNC_DEVICE_TOKEN: process.env.TOKENTRACKER_LOCAL_SYNC_DEVICE_TOKEN,
    TOKENTRACKER_CLOUD_OWNER_ID: process.env.TOKENTRACKER_CLOUD_OWNER_ID,
    TOKENTRACKER_SESSION_MIGRATION: process.env.TOKENTRACKER_SESSION_MIGRATION,
    TOKENTRACKER_INSFORGE_BASE_URL: process.env.TOKENTRACKER_INSFORGE_BASE_URL,
    TOKENTRACKER_INSFORGE_ANON_KEY: process.env.TOKENTRACKER_INSFORGE_ANON_KEY,
    TOKENTRACKER_OPENCLAW_HOME: process.env.TOKENTRACKER_OPENCLAW_HOME,
    TOKENTRACKER_OPENCLAW_AGENT_ID: process.env.TOKENTRACKER_OPENCLAW_AGENT_ID,
    TOKENTRACKER_OPENCLAW_PREV_SESSION_ID: process.env.TOKENTRACKER_OPENCLAW_PREV_SESSION_ID,
    TOKENTRACKER_OPENCLAW_SESSION_KEY: process.env.TOKENTRACKER_OPENCLAW_SESSION_KEY,
  };
  try {
    process.env.HOME = home;
    process.env.USERPROFILE = home;
    process.env.APPDATA = path.join(home, "AppData", "Roaming");
    process.env.LOCALAPPDATA = path.join(home, "AppData", "Local");
    process.env.CODEX_HOME = path.join(home, ".codex");
    delete process.env.CLAUDE_CONFIG_DIR;
    process.env.CODE_HOME = path.join(home, ".code");
    process.env.TOKENTRACKER_ACODE_HOME = path.join(home, ".acode");
    process.env.GEMINI_HOME = path.join(home, ".gemini");
    process.env.KIMI_HOME = path.join(home, ".kimi");
    process.env.KIMI_CODE_HOME = path.join(home, ".kimi-code");
    process.env.OPENCODE_HOME = path.join(home, ".opencode");
    process.env.XDG_DATA_HOME = path.join(home, ".local", "share");
    process.env.TOKENTRACKER_OPENCLAW_HOME = path.join(home, ".openclaw");
    process.env.TOKENTRACKER_TRAE_HOME = path.join(home, "trae-data");
    delete process.env.TOKENTRACKER_TRAE_DB;
    delete process.env.TOKENTRACKER_REASONIX_HOME;
    delete process.env.TOKENTRACKER_MUSE_HOME;
    delete process.env.REASONIX_STATE_HOME;
    delete process.env.TOKENTRACKER_DEVICE_TOKEN;
    delete process.env.TOKENTRACKER_INSFORGE_BASE_URL;
    process.env.TOKENTRACKER_INSFORGE_ANON_KEY = publicAnon;
    delete process.env.TOKENTRACKER_OPENCLAW_AGENT_ID;
    delete process.env.TOKENTRACKER_OPENCLAW_PREV_SESSION_ID;
    delete process.env.TOKENTRACKER_OPENCLAW_SESSION_KEY;
    return await fn(home);
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await fs.rm(home, { recursive: true, force: true });
  }
}

async function countReaddir(fn, predicate = () => true) {
  const realReaddir = fs.readdir;
  let count = 0;
  fs.readdir = async function countedReaddir(target, ...args) {
    if (predicate(String(target))) count += 1;
    return realReaddir.call(this, target, ...args);
  };
  try {
    await fn();
    return count;
  } finally {
    fs.readdir = realReaddir;
  }
}

async function readQueue(home) {
  return fs.readFile(path.join(home, ".tokentracker", "tracker", "queue.jsonl"), "utf8");
}

async function readCursors(home) {
  return JSON.parse(await fs.readFile(path.join(home, ".tokentracker", "tracker", "cursors.json"), "utf8"));
}

async function syncAfterObservedContention(t, home, args, lockWaitOptions) {
  const trackerDir = path.join(home, ".tokentracker", "tracker");
  await fs.mkdir(trackerDir, { recursive: true });
  const lockPath = path.join(trackerDir, "sync.lock");
  const active = await openLock(lockPath, { quietIfLocked: true });
  assert.ok(active);

  // These success cases verify retries and publication, not filesystem speed.
  // Keep their clock still; the separate busy-lock cases test real deadlines.
  const now = Date.now();
  const clock = t.mock.method(Date, "now", () => now);
  const originalOpen = fs.open;
  let blockedAttempts = 0;
  let observedContention;
  const contention = new Promise((resolve) => { observedContention = resolve; });
  const open = t.mock.method(fs, "open", async (...params) => {
    try {
      return await originalOpen(...params);
    } catch (error) {
      if (params[0] === lockPath && params[1] === "wx" && error.code === "EEXIST") {
        blockedAttempts += 1;
        if (blockedAttempts === 2) observedContention();
      }
      throw error;
    }
  });
  let released = false;
  try {
    const sync = cmdSync(args, { lockWaitOptions });
    // Attach rejection handling immediately and require an actual lock retry
    // before release, rather than assuming a 30ms sleep establishes overlap.
    await Promise.race([
      contention,
      sync.then(() => { throw new Error("sync completed before the held lock was released"); }),
    ]);
    await assert.rejects(readQueue(home), { code: "ENOENT" });
    await active.release();
    released = true;
    await sync;
    assert.ok(blockedAttempts >= 2);
  } finally {
    open.mock.restore();
    clock.mock.restore();
    if (!released) await active.release();
  }
}

test("background auto sync scans Codex archives and caches unchanged archive directories", async () => {
  await withTempSyncEnv(async (home) => {
    const codexHome = process.env.CODEX_HOME;
    await writeCodexRollout(codexHome, "2026-06-30", "019f16bd-1000-7000-8000-aaaaaaaaaaaa", 31);
    await writeArchivedCodexRollout(codexHome, "2026-06-30", "019f16bd-1001-7000-8000-aaaaaaaaaaaa", 47);

    const archiveRoot = path.join(codexHome, "archived_sessions");
    const firstArchiveReads = await countReaddir(
      () => cmdSync(["--auto", "--background"]),
      (target) => target === archiveRoot || target.startsWith(`${archiveRoot}${path.sep}`),
    );

    assert.ok(firstArchiveReads > 0);
    const firstQueue = await readQueue(home);
    assert.match(firstQueue, /"source":"codex"/);
    assert.match(firstQueue, /"total_tokens":78/);

    const secondArchiveReads = await countReaddir(
      () => cmdSync(["--auto", "--background"]),
      (target) => target === archiveRoot || target.startsWith(`${archiveRoot}${path.sep}`),
    );
    assert.equal(secondArchiveReads, 0);
    assert.equal(await readQueue(home), firstQueue);
  });
});

test("background drain scans Codex archives with stat-cached inventory while retaining drain semantics", async () => {
  await withTempSyncEnv(async (home) => {
    const codexHome = process.env.CODEX_HOME;
    await writeCodexRollout(codexHome, "2026-06-30", "019f16bd-1002-7000-8000-aaaaaaaaaaaa", 53);
    await writeArchivedCodexRollout(codexHome, "2026-06-30", "019f16bd-1003-7000-8000-aaaaaaaaaaaa", 59);

    const archiveRoot = path.join(codexHome, "archived_sessions");
    const firstArchiveReads = await countReaddir(
      () => cmdSync(["--auto", "--background", "--drain"]),
      (target) => target === archiveRoot || target.startsWith(`${archiveRoot}${path.sep}`),
    );

    assert.ok(firstArchiveReads > 0);
    const firstQueue = await readQueue(home);
    assert.match(firstQueue, /"total_tokens":112/);

    const secondArchiveReads = await countReaddir(
      () => cmdSync(["--auto", "--background", "--drain"]),
      (target) => target === archiveRoot || target.startsWith(`${archiveRoot}${path.sep}`),
    );
    assert.equal(secondArchiveReads, 0);
    assert.equal(await readQueue(home), firstQueue);
  });
});

test("Codex notify sync catches up after an overlapping background sync releases the lock", async (t) => {
  await withTempSyncEnv(async (home) => {
    const codexHome = process.env.CODEX_HOME;
    await writeCodexRollout(
      codexHome,
      "2026-06-30",
      "019f16bd-1009-7000-8000-aaaaaaaaaaaa",
      73,
    );

    await syncAfterObservedContention(
      t, home,
      ["--auto", "--from-notify", "--source=codex"],
      { notifyWaitMs: 500, notifyPollMs: 10 },
    );

    const queue = await readQueue(home);
    assert.match(queue, /"source":"codex"/);
    assert.match(queue, /"total_tokens":73/);
  });
});

test("explicit wait-for-lock fails instead of reporting success when the lock stays busy", async () => {
  await withTempSyncEnv(async (home) => {
    const trackerDir = path.join(home, ".tokentracker", "tracker");
    await fs.mkdir(trackerDir, { recursive: true });
    const lockPath = path.join(trackerDir, "sync.lock");
    const active = await openLock(lockPath, {
      quietIfLocked: true,
    });
    assert.ok(active);

    try {
      await assert.rejects(
        cmdSync(
          ["--wait-for-lock"],
          { lockWaitOptions: { priorityWaitMs: 40, priorityPollMs: 5 } },
        ),
        (error) => error.code === "SYNC_BUSY",
      );
    } finally {
      await active.release();
    }
  });
});

test("manual drain fails explicitly when the sync lock stays busy", async () => {
  await withTempSyncEnv(async (home) => {
    const trackerDir = path.join(home, ".tokentracker", "tracker");
    await fs.mkdir(trackerDir, { recursive: true });
    const active = await openLock(path.join(trackerDir, "sync.lock"), {
      quietIfLocked: true,
    });
    assert.ok(active);

    try {
      await assert.rejects(
        cmdSync(
          ["--drain"],
          { lockWaitOptions: { priorityWaitMs: 40, priorityPollMs: 5 } },
        ),
        (error) => {
          assert.equal(error.code, "SYNC_BUSY");
          assert.match(error.message, /no refresh was performed/);
          return true;
        },
      );
    } finally {
      await active.release();
    }

    await assert.rejects(readQueue(home), { code: "ENOENT" });
  });
});

test("Codex notify sync accepts an explicit null context", async () => {
  await withTempSyncEnv(async () => {
    await cmdSync(["--auto", "--from-notify", "--source=codex"], null);
  });
});

test("Codex notify sync does not create Acode inventory state", async () => {
  await withTempSyncEnv(async (home) => {
    await writeCodexRollout(
      process.env.CODEX_HOME,
      "2026-06-30",
      "019f16bd-1007-7000-8000-aaaaaaaaaaaa",
      41,
    );

    await cmdSync(["--auto", "--from-notify", "--source=codex"]);

    const cursors = await readCursors(home);
    assert.ok(cursors.codexDayInventoryCache);
    assert.equal(Object.hasOwn(cursors, "acodeDayInventoryCache"), false);
    assert.equal(Object.hasOwn(cursors, "acodeArchiveInventoryCache"), false);
  });
});

test("background auto sync still includes Every Code sessions", async () => {
  await withTempSyncEnv(async (home) => {
    const codeHome = process.env.CODE_HOME;
    await writeEveryCodeRollout(codeHome, "2026-06-30", "019f16bd-1006-7000-8000-aaaaaaaaaaaa", 42);

    await cmdSync(["--auto", "--background"]);

    const queue = await readQueue(home);
    assert.match(queue, /"source":"every-code"/);
    assert.match(queue, /"total_tokens":42/);
  });
});

test("background auto sync includes live and archived Acode sessions with stat-cached inventory", async () => {
  await withTempSyncEnv(async (home) => {
    const acodeHome = process.env.TOKENTRACKER_ACODE_HOME;
    await writeAcodeRollout(acodeHome, "2026-06-30", "019f16bd-1100-7000-8000-aaaaaaaaaaaa", 43);
    await writeArchivedAcodeRollout(acodeHome, "2026-06-30", "019f16bd-1101-7000-8000-aaaaaaaaaaaa", 47);

    const archiveRoot = path.join(acodeHome, "archived_sessions");
    const firstArchiveReads = await countReaddir(
      () => cmdSync(["--auto", "--background"]),
      (target) => target === archiveRoot || target.startsWith(`${archiveRoot}${path.sep}`),
    );
    assert.ok(firstArchiveReads > 0);

    const firstQueue = await readQueue(home);
    const rows = firstQueue.trim().split("\n").map(JSON.parse);
    const acodeRows = rows.filter((row) => row.source === "acode");
    assert.equal(acodeRows.length, 1);
    assert.equal(acodeRows[0].model, "xopglm52");
    assert.equal(acodeRows[0].total_tokens, 90);

    const cursors = await readCursors(home);
    assert.equal(cursors.acodeArchiveInventoryCache?.version, 1);
    assert.ok(cursors.acodeArchiveInventoryCache?.dirs?.[archiveRoot]);

    const secondArchiveReads = await countReaddir(
      () => cmdSync(["--auto", "--background"]),
      (target) => target === archiveRoot || target.startsWith(`${archiveRoot}${path.sep}`),
    );
    assert.equal(secondArchiveReads, 0);
    assert.equal(await readQueue(home), firstQueue);
  });
});

test("Acode notify sync only scans Acode sessions", async () => {
  await withTempSyncEnv(async (home) => {
    await writeCodexRollout(
      process.env.CODEX_HOME,
      "2026-06-30",
      "019f16bd-1102-7000-8000-aaaaaaaaaaaa",
      53,
    );
    await writeAcodeRollout(
      process.env.TOKENTRACKER_ACODE_HOME,
      "2026-06-30",
      "019f16bd-1103-7000-8000-aaaaaaaaaaaa",
      59,
    );

    await cmdSync(["--auto", "--from-notify", "--source=acode"]);

    const rows = (await readQueue(home)).trim().split("\n").map(JSON.parse);
    assert.deepEqual(rows.map((row) => row.source), ["acode"]);
    assert.equal(rows[0].total_tokens, 59);
  });
});

test("full sync scans Acode archives without recounting a live session copy", async () => {
  await withTempSyncEnv(async (home) => {
    const acodeHome = process.env.TOKENTRACKER_ACODE_HOME;
    const duplicateUuid = "019f16bd-1104-7000-8000-aaaaaaaaaaaa";
    const liveFile = await writeAcodeRollout(acodeHome, "2026-06-30", duplicateUuid, 61);
    const archivedDuplicate = path.join(
      acodeHome,
      "archived_sessions",
      path.basename(liveFile),
    );
    await fs.mkdir(path.dirname(archivedDuplicate), { recursive: true });
    await fs.copyFile(liveFile, archivedDuplicate);
    await writeArchivedAcodeRollout(
      acodeHome,
      "2026-06-30",
      "019f16bd-1105-7000-8000-aaaaaaaaaaaa",
      67,
    );

    await cmdSync([]);

    const rows = (await readQueue(home)).trim().split("\n").map(JSON.parse);
    const acodeRows = rows.filter((row) => row.source === "acode");
    assert.equal(acodeRows.at(-1).total_tokens, 128);
    const cursors = await readCursors(home);
    assert.equal(cursors.acodeHashes.length, 2);
  });
});

test("scoped background sync rejects non-lightweight sources", async () => {
  await withTempSyncEnv(async (home) => {
    const claudeProjectsDir = path.join(home, ".claude", "projects");
    await fs.mkdir(path.join(claudeProjectsDir, "sample"), { recursive: true });

    const claudeReads = await countReaddir(
      () => cmdSync(["--auto", "--background", "--from-notify", "--source=claude"]),
      (target) => target === claudeProjectsDir || target.startsWith(`${claudeProjectsDir}${path.sep}`),
    );

    assert.equal(claudeReads, 0);
    await assert.rejects(readQueue(home), { code: "ENOENT" });
  });
});

test("background auto sync avoids broad provider traversal", async () => {
  await withTempSyncEnv(async (home) => {
    const codexHome = process.env.CODEX_HOME;
    await writeCodexRollout(codexHome, "2026-06-30", "019f16bd-1002-7000-8000-aaaaaaaaaaaa", 22);
    const broadRoots = [
      path.join(home, ".claude"),
      path.join(home, ".gemini"),
      path.join(home, ".opencode"),
      path.join(home, ".local", "share", "mimocode"),
      path.join(home, ".workbuddy"),
    ];
    await Promise.all(broadRoots.map((root) => fs.mkdir(root, { recursive: true })));

    const broadReads = await countReaddir(
      () => cmdSync(["--auto", "--background"]),
      (target) => broadRoots.some((root) => target === root || target.startsWith(`${root}${path.sep}`)),
    );

    assert.equal(broadReads, 0);
    const queue = await readQueue(home);
    assert.match(queue, /"total_tokens":22/);
  });
});

test("all-local background sync includes Claude while preserving lightweight behavior", async () => {
  await withTempSyncEnv(async (home) => {
    await writeClaudeSession(home, "2026-06-30", "session-all-local", 53);

    await cmdSync(["--auto", "--background", "--all-local-sources"]);

    const queue = await readQueue(home);
    assert.match(queue, /"source":"claude"/);
    assert.match(queue, /"total_tokens":53/);
    await assert.rejects(
      fs.stat(path.join(home, ".tokentracker", "tracker", "queue.state.json")),
      { code: "ENOENT" },
    );
  });
});

test("all-local background sync includes Reasonix telemetry", async () => {
  await withTempSyncEnv(async (home) => {
    await writeReasonixTelemetry(home, "reasonix-all-local");

    await cmdSync(["--auto", "--background", "--all-local-sources"]);

    const firstQueue = await readQueue(home);
    const [row] = firstQueue.trim().split("\n").map(JSON.parse);
    assert.equal(row.source, "reasonix");
    assert.equal(row.model, "deepseek-reasoner");
    assert.equal(row.input_tokens, 16);
    assert.equal(row.cached_input_tokens, 40);
    assert.equal(row.cache_creation_input_tokens, 5);
    assert.equal(row.output_tokens, 5);
    assert.equal(row.reasoning_output_tokens, 4);
    assert.equal(row.total_tokens, 70);

    await cmdSync(["--auto", "--background", "--all-local-sources"]);
    assert.equal(await readQueue(home), firstQueue);
  });
});

test("all-local background sync refreshes Cursor while default background stays offline", async () => {
  await withTempSyncEnv(async (home) => {
    let fetchCalls = 0;
    const csvText = `Date,Kind,Model,Max Mode,Input (w/ Cache Write),Input (w/o Cache Write),Cache Read,Output Tokens,Total Tokens,Cost
"2026-06-30T10:15:00.000Z","Included","composer-2-fast","No","120","100","30","40","190","0.01"`;
    const context = {
      cursorSyncDeps: {
        isInstalled: () => true,
        extractAuth: () => ({ cookie: "WorkosCursorSessionToken=test", userId: "user_test" }),
        fetchUsageCsv: async () => {
          fetchCalls += 1;
          return csvText;
        },
        fetchGrokBotBillingItems: async () => [],
      },
    };

    await cmdSync(["--auto", "--background"], context);
    assert.equal(fetchCalls, 0, "ordinary background sync must remain local-only");

    await cmdSync(["--auto", "--background", "--all-local-sources"], context);
    assert.equal(fetchCalls, 1, "explicit all-local background sync must honor Cursor");
    const firstQueue = await readQueue(home);
    assert.match(firstQueue, /"source":"cursor"/);
    assert.match(firstQueue, /"model":"composer-2-fast"/);

    await cmdSync(["--auto", "--background", "--all-local-sources"], context);
    assert.equal(fetchCalls, 2);
    assert.equal(await readQueue(home), firstQueue, "the repeated full-history CSV is idempotent");
  });
});

test("a Cursor export that cannot be read is reported even when Bot usage arrives", async () => {
  // The Limits card and the Tokens tab read Cursor through two different
  // routes. When the export fails but the Bot RPC delivers, the Bot rows show
  // and nothing else does — and the export's failure used to be swallowed.
  const bot = {
    date: "2026-06-30T10:15:00.000Z", model: "grok-bot-automation",
    inputTokens: 100, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 20, tokenUsage: { totalCents: 8.1732 },
  };
  for (const [exported, expected] of [
    // Rows, but without a column the parser needs.
    ['Date,Model\n"2026-06-30T10:15:00.000Z","composer-2-fast"',
      /Cursor sync: Cursor usage export has no Input \(w\/ Cache Write\),[^\n]*columns/],
    // No export at all.
    [() => Promise.reject(new Error("Cursor session expired — re-login in Cursor to refresh")), /Cursor sync: Cursor session expired/],
  ]) {
    await withTempSyncEnv(async (home) => {
      const context = {
        scanSources: ["cursor"],
        cursorSyncDeps: {
          isInstalled: () => true,
          extractAuth: () => ({ cookie: "WorkosCursorSessionToken=test", userId: "user_test", accessToken: "token" }),
          fetchUsageCsv: typeof exported === "string" ? async () => exported : exported,
          fetchGrokBotUsage: async () => [bot],
          fetchGrokBotBillingItems: async () => [],
        },
      };
      const written = [];
      const realWrite = process.stderr.write;
      process.stderr.write = (chunk) => { written.push(String(chunk)); return true; };
      try {
        await cmdSync([], context);
      } finally {
        process.stderr.write = realWrite;
      }

      // The Bot rows are imported all the same, and the export says why it was not.
      assert.match(await readQueue(home), /"source":"cursor","model":"grok-bot-automation"/);
      assert.match(written.join(""), expected);
    });
  }
});

test("default background auto sync includes Reasonix telemetry", async () => {
  await withTempSyncEnv(async (home) => {
    await writeReasonixTelemetry(home, "reasonix-default-background");

    await cmdSync(["--auto", "--background"]);

    const queue = await readQueue(home);
    assert.match(queue, /"source":"reasonix"/);
    assert.match(queue, /"model":"deepseek-reasoner"/);
  });
});

test("all-local background sync includes Muse Code sessions", async () => {
  await withTempSyncEnv(async (home) => {
    await writeMuseSession(home, "muse-all-local");

    await cmdSync(["--auto", "--background", "--all-local-sources"]);

    const firstQueue = await readQueue(home);
    const [row] = firstQueue.trim().split("\n").map(JSON.parse);
    assert.equal(row.source, "muse");
    assert.equal(row.model, "muse-wonder-full-1.0");
    assert.equal(row.input_tokens, 40);
    assert.equal(row.cached_input_tokens, 60);
    assert.equal(row.output_tokens, 9);
    assert.equal(row.reasoning_output_tokens, 4);
    assert.equal(row.total_tokens, 109);

    await cmdSync(["--auto", "--background", "--all-local-sources"]);
    assert.equal(await readQueue(home), firstQueue);
  });
});

test("default background auto sync includes Muse Code sessions", async () => {
  await withTempSyncEnv(async (home) => {
    await writeMuseSession(home, "muse-default-background");

    await cmdSync(["--auto", "--background"]);

    const queue = await readQueue(home);
    assert.match(queue, /"source":"muse"/);
    assert.match(queue, /"model":"muse-wonder-full-1.0"/);
  });
});

test("background auto sync skips full-source migration and backfill work", async () => {
  await withTempSyncEnv(async (home) => {
    const trackerDir = path.join(home, ".tokentracker", "tracker");
    const cursorsPath = path.join(trackerDir, "cursors.json");
    const queueStatePath = path.join(trackerDir, "queue.state.json");
    await fs.mkdir(trackerDir, { recursive: true });
    await fs.writeFile(
      cursorsPath,
      JSON.stringify({
        version: 1,
        files: {},
        hourly: {
          buckets: {
            "codex|gpt-6-astra|2026-06-30T00:00:00.000Z": {
              totals: { total_tokens: 100 },
            },
            "codex|gpt-6.1-sol|2026-06-30T00:00:00.000Z": {
              totals: { total_tokens: 200 },
            },
          },
          groupQueued: {
            "codex|2026-06-30T00:00:00.000Z": "old",
          },
        },
        migrations: {},
      }),
      "utf8",
    );
    await fs.writeFile(queueStatePath, JSON.stringify({ offset: 123 }), "utf8");

    await cmdSync(["--auto", "--background"]);

    const cursors = await readCursors(home);
    assert.equal(cursors.migrations.rolloutCumulativeDeltaReparse_2026_05, undefined);
    assert.equal(cursors.migrations.cloudConversationsBackfill_2026_06, undefined);
    assert.deepEqual(JSON.parse(await fs.readFile(queueStatePath, "utf8")), { offset: 123 });
    // Attribution repair only re-emits existing buckets; it does not scan
    // historical logs or reset upload state as the full-source repairs do.
    const repairedQueue = await readQueue(home);
    const rows = repairedQueue.trim().split("\n").map(JSON.parse);
    assert.equal(rows.length, 3);
    assert.deepEqual(Object.fromEntries(rows.map(row => [row.model, row.total_tokens])), {
      "gpt-6-astra": 100,
      "gpt-6.1-sol": 200,
      unknown: 0,
    });
    assert.equal(cursors.hourly.version, 3);
    await cmdSync(["--auto", "--background"]);
    assert.deepEqual(await readQueue(home), repairedQueue);
  });
});

test("background auto sync does not upload with cloud credentials", async () => {
  await withTempSyncEnv(async (home) => {
    const codexHome = process.env.CODEX_HOME;
    await writeCodexRollout(codexHome, "2026-06-30", "019f16bd-1003-7000-8000-aaaaaaaaaaaa", 24);
    process.env.TOKENTRACKER_DEVICE_TOKEN = "test-device-token";
    process.env.TOKENTRACKER_INSFORGE_BASE_URL = "https://example.invalid";
    const originalFetch = global.fetch;
    let fetchCalls = 0;
    global.fetch = async () => {
      fetchCalls += 1;
      throw new Error("background sync should not upload");
    };

    try {
      await cmdSync(["--auto", "--background"]);
    } finally {
      global.fetch = originalFetch;
    }

    assert.equal(fetchCalls, 0);
    assert.equal(await fs.stat(path.join(home, ".tokentracker", "tracker", "queue.state.json")).catch(() => null), null);
  });
});

test("lightweight flag aliases bounded background sync", async () => {
  await withTempSyncEnv(async (home) => {
    const codexHome = process.env.CODEX_HOME;
    await writeCodexRollout(codexHome, "2026-06-30", "019f16bd-1004-7000-8000-aaaaaaaaaaaa", 36);
    await writeArchivedCodexRollout(codexHome, "2026-06-30", "019f16bd-1005-7000-8000-aaaaaaaaaaaa", 58);
    await writeClaudeSession(home, "2026-06-30", "claude-lightweight-skip", 99);

    await cmdSync(["--auto", "--lightweight"]);

    const queue = await readQueue(home);
    assert.match(queue, /"source":"codex"/);
    assert.match(queue, /"total_tokens":94/);
    assert.doesNotMatch(queue, /"source":"claude"/);

    const archiveRoot = path.join(codexHome, "archived_sessions");
    const repeatArchiveReads = await countReaddir(
      () => cmdSync(["--auto", "--lightweight"]),
      (target) => target === archiveRoot || target.startsWith(`${archiveRoot}${path.sep}`),
    );
    assert.equal(repeatArchiveReads, 0);
  });
});

test("the desktop apps' refresh reports a Cursor export it cannot read, and still imports Bot usage", async () => {
  // The macOS, Windows and Linux apps refresh Cursor through --auto; Linux
  // with --auto --background --all-local-sources. #1128 was reported from the
  // app, so the warning has to reach the server log there as well.
  const bot = {
    date: "2026-06-30T10:15:00.000Z", model: "grok-bot-automation",
    inputTokens: 100, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 20, tokenUsage: { totalCents: 8.1732 },
  };
  for (const [exported, expected] of [
    ['Date,Model\n"2026-06-30T10:15:00.000Z","composer-2-fast"',
      /Cursor sync: Cursor usage export has no Input \(w\/ Cache Write\),[^\n]*columns/],
    ["<html><body>Please sign in</body></html>",
      /Cursor sync: Cursor usage export is not a CSV: the answer looks like a sign-in or error page/],
    [() => Promise.reject(new Error("Cursor session expired — re-login in Cursor to refresh")), /Cursor sync: Cursor session expired/],
  ]) {
    await withTempSyncEnv(async (home) => {
      const context = {
        scanSources: ["cursor"],
        cursorSyncDeps: {
          isInstalled: () => true,
          extractAuth: () => ({ cookie: "WorkosCursorSessionToken=test", userId: "user_test", accessToken: "token" }),
          fetchUsageCsv: typeof exported === "string" ? async () => exported : exported,
          fetchGrokBotUsage: async () => [bot],
          fetchGrokBotBillingItems: async () => [],
        },
      };
      const written = [];
      const realWrite = process.stderr.write;
      process.stderr.write = (chunk) => { written.push(String(chunk)); return true; };
      try {
        for (const flags of [["--auto"], ["--auto", "--background", "--all-local-sources"]]) {
          written.length = 0;
          await cmdSync(flags, context);
          assert.match(written.join(""), expected);
        }
      } finally {
        process.stderr.write = realWrite;
      }
      assert.match(await readQueue(home), /"source":"cursor","model":"grok-bot-automation"/);
    });
  }
});

test("Grok Bot billing items backfill once, then resume from their checkpoint without the usage-event RPC", async () => {
  await withTempSyncEnv(async (home) => {
    const hourMs = 60 * 60 * 1000;
    const billingCalls = [];
    let rpcCalls = 0;
    const now = Date.now();
    const recent = new Date(now - 3 * hourMs).toISOString();
    const context = {
      scanSources: ["cursor"],
      cursorSyncDeps: {
        isInstalled: () => true,
        extractAuth: () => ({ cookie: "WorkosCursorSessionToken=test", userId: "user_test", accessToken: "token" }),
        fetchUsageCsv: async () => "",
        fetchGrokBotUsage: async () => {
          rpcCalls += 1;
          return [];
        },
        fetchGrokBotBillingItems: async ({ cookie, sinceMs, untilMs }) => {
          assert.equal(cookie, "WorkosCursorSessionToken=test");
          billingCalls.push({ sinceMs, untilMs });
          return [{
            date: recent, model: "grok-bot-automation",
            inputTokens: 10, cacheReadTokens: 100, cacheWriteTokens: 0, outputTokens: 5, tokenUsage: { totalCents: 0 },
          }];
        },
      },
    };

    await cmdSync([], context);
    assert.equal(billingCalls.length, 1);
    assert.equal(rpcCalls, 1, "the RPC still runs until billing items have taken over");
    const [first] = billingCalls;
    assert.equal(first.sinceMs % (30 * 60 * 1000), 0);
    assert.ok(first.untilMs - first.sinceMs >= 89 * 24 * hourMs && first.untilMs - first.sinceMs <= 91 * 24 * hourMs,
      "the first read reaches back about 90 days");
    const cursors = await readCursors(home);
    assert.equal(cursors.cursorApi.grokBotBillingFrom, new Date(first.sinceMs).toISOString());
    assert.equal(cursors.cursorApi.grokBotBillingSyncedThrough, first.untilMs);
    const firstQueue = await readQueue(home);
    assert.match(firstQueue, /"model":"grok-bot-automation"[^\n]*"total_tokens":115/);

    await cmdSync([], context);
    assert.equal(billingCalls.length, 2);
    assert.equal(rpcCalls, 1, "billing items own Grok Bot now");
    const second = billingCalls[1];
    assert.ok(second.sinceMs <= first.untilMs - 2 * hourMs && second.sinceMs > first.untilMs - 3 * hourMs,
      "later reads overlap the checkpoint by two hours");
    assert.equal(await readQueue(home), firstQueue, "re-reading the same items queues nothing new");
  });
});

test("an automatic refresh that finds no Grok Bot billing items still saves its checkpoint", async () => {
  await withTempSyncEnv(async (home) => {
    const calls = [];
    const context = {
      scanSources: ["cursor"],
      cursorStoreOptions: { forceV2: true },
      cursorSyncDeps: {
        isInstalled: () => true,
        extractAuth: () => ({ cookie: "WorkosCursorSessionToken=test", userId: "user_test" }),
        fetchUsageCsv: async () => "",
        fetchGrokBotBillingItems: async ({ sinceMs, untilMs }) => {
          calls.push({ sinceMs, untilMs });
          return [];
        },
      },
    };
    const flags = ["--auto", "--background", "--all-local-sources"];
    await cmdSync(flags, context);
    await cmdSync(flags, context);
    assert.equal(calls.length, 2);
    // The second, otherwise no-op refresh must still commit its checkpoint.
    const { openCursorStore } = require("../src/lib/cursor-store");
    const store = await openCursorStore({ trackerDir: path.join(home, ".tokentracker", "tracker"), forceV2: true });
    assert.equal(store.cursors.cursorApi.grokBotBillingSyncedThrough, calls[1].untilMs);
  });
});

test("the plain background refresh still leaves Cursor alone, so it has nothing to warn about", async () => {
  // --auto --background without --all-local-sources does not fetch Cursor at all.
  await withTempSyncEnv(async () => {
    let fetchCalls = 0;
    const context = {
      scanSources: ["cursor"],
      cursorSyncDeps: {
        isInstalled: () => true,
        extractAuth: () => ({ cookie: "WorkosCursorSessionToken=test", userId: "user_test", accessToken: "token" }),
        fetchUsageCsv: async () => {
          fetchCalls += 1;
          return "<html><body>Please sign in</body></html>";
        },
        fetchGrokBotUsage: async () => [],
        fetchGrokBotBillingItems: async () => [],
      },
    };
    const written = [];
    const realWrite = process.stderr.write;
    process.stderr.write = (chunk) => { written.push(String(chunk)); return true; };
    try {
      await cmdSync(["--auto", "--background"], context);
    } finally {
      process.stderr.write = realWrite;
    }

    assert.equal(fetchCalls, 0);
    assert.doesNotMatch(written.join(""), /Cursor sync/);
  });
});

test("Cursor billing items not offered to an individual account do not warn before the hand-over (#1279)", async () => {
  const unavailable = () => {
    const err = new Error("Cursor billing items are not available for this account (missing_team_id)");
    err.code = "CURSOR_BILLING_UNAVAILABLE";
    return Promise.reject(err);
  };
  const csvText = `Date,Kind,Model,Max Mode,Input (w/ Cache Write),Input (w/o Cache Write),Cache Read,Output Tokens,Total Tokens,Cost
"2026-06-30T10:15:00.000Z","Included","grok-bot-automation","No","120","100","30","40","190","0.01"`;
  const run = async (prepare, billingImpl) => {
    const out = [];
    await withTempSyncEnv(async (home) => {
      if (prepare) await prepare(home);
      const context = {
        scanSources: ["cursor"],
        cursorSyncDeps: {
          isInstalled: () => true,
          extractAuth: () => ({ cookie: "WorkosCursorSessionToken=test", userId: "user_test", accessToken: "token" }),
          fetchUsageCsv: async () => csvText,
          fetchGrokBotUsage: async () => [],
          fetchGrokBotBillingItems: billingImpl,
        },
      };
      const written = [];
      const realWrite = process.stderr.write;
      process.stderr.write = (chunk) => { written.push(String(chunk)); return true; };
      const perRun = [];
      try {
        for (const flags of [[], ["--auto"]]) {
          written.length = 0;
          await cmdSync(flags, context);
          perRun.push(written.join(""));
        }
      } finally {
        process.stderr.write = realWrite;
      }
      out.push({ runs: perRun, stderr: perRun.join(""), queue: await readQueue(home), cursors: await readCursors(home) });
    });
    return out[0];
  };

  const quiet = await run(null, unavailable);
  for (const run of quiet.runs) assert.doesNotMatch(run, /Cursor Grok Bot sync/);
  assert.equal(quiet.runs.length, 2);
  assert.match(quiet.queue, /"model":"grok-bot-automation"/, "the export still reports Grok Bot");
  assert.equal(quiet.cursors.cursorApi.grokBotBillingFrom, undefined, "no hand-over happened");
  assert.equal(quiet.cursors.cursorApi.grokBotBillingSyncedThrough, undefined);

  // Once billing items own Grok Bot, the same answer is a failure worth saying.
  const owned = await run(async (home) => {
    await cmdSync([], {
      scanSources: ["cursor"],
      cursorSyncDeps: {
        isInstalled: () => true,
        extractAuth: () => ({ cookie: "WorkosCursorSessionToken=test", userId: "user_test", accessToken: "token" }),
        fetchUsageCsv: async () => "",
        fetchGrokBotUsage: async () => [],
        fetchGrokBotBillingItems: async () => [{
          date: new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString(), model: "grok-bot-automation",
          inputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 5, tokenUsage: { totalCents: 0 },
        }],
      },
    });
    const cursors = await readCursors(home);
    assert.ok(cursors.cursorApi.grokBotBillingFrom, "fixture handed Grok Bot over");
  }, unavailable);
  // Both the manual sync and the desktop apps' --auto refresh say it.
  for (const run of owned.runs) assert.match(run, /Cursor Grok Bot sync: Cursor billing items are not available/);

  // Other billing failures are still reported.
  const broken = await run(null, () => Promise.reject(new Error("Invalid Cursor billing items response")));
  for (const run of broken.runs) assert.match(run, /Cursor Grok Bot sync: Invalid Cursor billing items response/);
});

test("slow Cursor exports resume on complete buckets without an account or timestamp leak (#1128)", async (t) => {
  await withTempSyncEnv(async home => {
    let now = Date.parse("2026-12-14T08:17:00Z");
    t.mock.method(Date, "now", () => now);
    let userId = "private-account-one";
    const history = "2026-10-01T10:00:00Z,Included,composer,No,10,10,0,0,10,0.01";
    const recent = "2026-12-14T08:05:00Z,Included,composer,No,30,30,0,0,30,0.02";
    const calls = [];
    const context = { scanSources: ["cursor"], cursorSyncDeps: {
      isInstalled: () => true,
      extractAuth: () => ({ cookie: "test", userId }),
      fetchUsageCsv: async ({ sinceMs, untilMs }) => {
        calls.push([sinceMs, untilMs]);
        if (!sinceMs) now += 92000;
        return ["Date,Kind,Model,Max Mode,Input (w/ Cache Write),Input (w/o Cache Write),Cache Read,Output Tokens,Total Tokens,Cost",
          ...(!sinceMs ? [history] : []), recent].join("\n");
      },
      fetchGrokBotBillingItems: async () => [],
    } };
    const auto = ["--auto", "--background", "--all-local-sources"];
    await cmdSync(auto, context);
    const initial = await readQueue(home);
    assert.ok(!JSON.stringify(await readCursors(home)).includes(userId));
    const through = now;
    await cmdSync(auto, context);
    assert.deepEqual(calls, [[undefined, undefined], [Date.parse("2026-12-14T06:00Z"), through]]);
    assert.equal(await readQueue(home), initial);
    now += 86400000;
    await cmdSync(auto, context);
    assert.deepEqual(calls.at(-1), [undefined, undefined], "a full reconciliation runs the next day");
    await cmdSync([], context);
    assert.deepEqual(calls.at(-1), [undefined, undefined], "manual sync still reconciles all history");
    userId = "private-account-two";
    await cmdSync(auto, context);
    assert.deepEqual(calls.at(-1), [undefined, undefined], "a different login never reuses a window");
  });
});

function tokenCountDeltaLine({ ts, lastTokens, totalTokens }) {
  const mk = (n) => ({
    input_tokens: n,
    cached_input_tokens: 0,
    output_tokens: 0,
    reasoning_output_tokens: 0,
    total_tokens: n,
  });
  return JSON.stringify({
    type: "event_msg",
    timestamp: ts,
    payload: {
      type: "token_count",
      info: { last_token_usage: mk(lastTokens), total_token_usage: mk(totalTokens) },
    },
  });
}

function latestTotalsByBucket(queueText, source) {
  const byKey = new Map();
  for (const line of queueText.trim().split("\n").filter(Boolean)) {
    const row = JSON.parse(line);
    if (row.source !== source) continue;
    byKey.set(`${row.source}|${row.model}|${row.hour_start}`, row.total_tokens);
  }
  let sum = 0;
  for (const value of byKey.values()) sum += Number(value || 0);
  return { byKey, sum };
}

for (const mode of ["legacy", "v2"]) {
  test(`background sync captures Codex sessions moved or archived between syncs without double counting (${mode}, issue #1336)`, async () => {
    await withTempSyncEnv(async (home) => {
      const { STORE_DIRNAME } = require("../src/lib/cursor-store");
      const codexHome = process.env.CODEX_HOME;
      const trackerDir = path.join(home, ".tokentracker", "tracker");
      const syncContext = mode === "v2"
        ? () => ({ diagnostics: {}, cursorStoreOptions: { forceV2: true } })
        : () => ({ diagnostics: {} });

      // Session A starts live in sessions/ with 1,000 tokens.
      const uuidA = "019f16bd-1336-7000-8000-aaaaaaaaaaaa";
      const liveDirA = path.join(codexHome, "sessions", "2026", "06", "30");
      await fs.mkdir(liveDirA, { recursive: true });
      const fileNameA = `rollout-2026-06-30T10-00-00-${uuidA}.jsonl`;
      const livePathA = path.join(liveDirA, fileNameA);
      const turn1A = tokenCountDeltaLine({
        ts: "2026-06-30T10:01:00.000Z",
        lastTokens: 1000,
        totalTokens: 1000,
      });
      await fs.writeFile(livePathA, `${turn1A}\n`, "utf8");

      const ctx1 = syncContext();
      await cmdSync(["--auto", "--background"], ctx1);
      const afterSync1 = latestTotalsByBucket(await readQueue(home), "codex");
      assert.equal(afterSync1.sum, 1000);

      // Between two background syncs:
      // 1) Session A uses 5,000 more tokens (6,000 cumulative) and moves from
      //    sessions/2026/06/30/ to flat archived_sessions/, leaving the live
      //    day dir empty and preserving an old file mtime.
      // 2) Session B (2,000 tokens, older creation date and backdated mtime)
      //    starts and is archived directly in archived_sessions/.
      const archiveRoot = path.join(codexHome, "archived_sessions");
      await fs.mkdir(archiveRoot, { recursive: true });
      const turn2A = tokenCountDeltaLine({
        ts: "2026-06-30T10:05:00.000Z",
        lastTokens: 5000,
        totalTokens: 6000,
      });
      await fs.appendFile(livePathA, `${turn2A}\n`, "utf8");
      const archivedPathA = path.join(archiveRoot, fileNameA);
      await fs.rename(livePathA, archivedPathA);

      const uuidB = "019f16bd-1336-7000-8000-bbbbbbbbbbbb";
      const archivedPathB = path.join(
        archiveRoot,
        `rollout-2026-04-01T08-00-00-${uuidB}.jsonl`,
      );
      const turn1B = tokenCountDeltaLine({
        ts: "2026-04-01T08:05:00.000Z",
        lastTokens: 2000,
        totalTokens: 2000,
      });
      await fs.writeFile(archivedPathB, `${turn1B}\n`, "utf8");

      // Backdate both archived files' mtime to prove archived files are never
      // filtered by file mtime, and advance archiveRoot mtime to avoid Linux
      // coarse-tick stat collisions in fast tests.
      const oldMtime = new Date("2025-01-15T00:00:00.000Z");
      await fs.utimes(archivedPathA, oldMtime, oldMtime);
      await fs.utimes(archivedPathB, oldMtime, oldMtime);
      const futureDirTime = new Date(Date.now() + 2000);
      await fs.utimes(archiveRoot, futureDirTime, futureDirTime);

      const ctx2 = syncContext();
      await cmdSync(["--auto", "--background"], ctx2);
      const queueAfterSync2 = await readQueue(home);
      const afterSync2 = latestTotalsByBucket(queueAfterSync2, "codex");
      assert.equal(
        afterSync2.byKey.get("codex|unknown|2026-06-30T10:00:00.000Z"),
        6000,
        "Session A must total 1,000 + 5,000 = 6,000 (never 7,000)",
      );
      assert.equal(
        afterSync2.byKey.get("codex|unknown|2026-04-01T08:00:00.000Z"),
        2000,
        "Session B archived between two background syncs must be counted immediately",
      );
      assert.equal(afterSync2.sum, 8000);

      const manifestPath = path.join(trackerDir, STORE_DIRNAME, "manifest.json");
      const manifestBeforeNoOp = mode === "v2"
        ? await fs.readFile(manifestPath, "utf8")
        : null;
      const coreBeforeNoOp = mode === "v2"
        ? await fs.readFile(ctx2.diagnostics.cursor_path, "utf8")
        : null;

      // Consecutive unchanged background syncs: 0 readdir on archived_sessions/,
      // 0 new buckets queued, 0 cursor commits in v2, fully idempotent.
      for (let run = 0; run < 2; run += 1) {
        const ctxIdle = syncContext();
        const archiveReads = await countReaddir(
          () => cmdSync(["--auto", "--background"], ctxIdle),
          (target) => target === archiveRoot || target.startsWith(`${archiveRoot}${path.sep}`),
        );
        assert.equal(archiveReads, 0, `unchanged bg sync #${run + 3} must do 0 readdir on archived_sessions`);
        assert.equal(await readQueue(home), queueAfterSync2, "unchanged bg sync must not queue new buckets");
        if (mode === "v2") {
          assert.equal(ctxIdle.diagnostics.cursor_commits, 0, "unchanged v2 bg sync must skip cursor commit");
          assert.equal(ctxIdle.diagnostics.cursor_bytes, 0);
          assert.equal(await fs.readFile(manifestPath, "utf8"), manifestBeforeNoOp);
          assert.equal(await fs.readFile(ctxIdle.diagnostics.cursor_path, "utf8"), coreBeforeNoOp);
        }
      }
    });
  });
}

test("v2 background sync initializes codexArchiveInventoryCache once on upgrade and stays no-op afterward (issue #1336)", async () => {
  await withTempSyncEnv(async (home) => {
    const { STORE_DIRNAME, openCursorStore } = require("../src/lib/cursor-store");
    const codexHome = process.env.CODEX_HOME;
    const trackerDir = path.join(home, ".tokentracker", "tracker");
    const cursorsPath = path.join(trackerDir, "cursors.json");
    const archiveRoot = path.join(codexHome, "archived_sessions");
    await fs.mkdir(archiveRoot, { recursive: true });
    await fs.mkdir(trackerDir, { recursive: true });

    // Simulate an existing v2 install from before codexArchiveInventoryCache:
    // codexColdScanAudit is fresh (codexColdAuditDue === false) and
    // archived_sessions/ already exists on disk (empty).
    const nowMs = Date.now();
    await fs.writeFile(
      cursorsPath,
      JSON.stringify({
        version: 1,
        files: {},
        codexHashes: [],
        codexColdScanAudit: {
          version: 1,
          lastFullScanAtMs: nowMs - 60_000,
          lastFullScanAt: new Date(nowMs - 60_000).toISOString(),
          syncsSinceFullScan: 1,
          lastSkippedFiles: 0,
          updatedAt: new Date(nowMs - 60_000).toISOString(),
        },
        migrations: {
          codex_usage_lineage_2026_07_v2: new Date(nowMs - 60_000).toISOString(),
        },
      }) + "\n",
      "utf8",
    );
    const seedStore = await openCursorStore({ trackerDir, cursorsPath, forceV2: true });
    await seedStore.commit();

    // First background sync after upgrade: initializes codexArchiveInventoryCache
    // and commits exactly once cleanly.
    const firstDiagnostics = {};
    const firstReads = await countReaddir(
      () => cmdSync(["--auto", "--background"], { diagnostics: firstDiagnostics }),
      (target) => target === archiveRoot || target.startsWith(`${archiveRoot}${path.sep}`),
    );
    assert.equal(firstReads, 1);
    assert.equal(firstDiagnostics.cursor_commits, 1);

    const manifestPath = path.join(trackerDir, STORE_DIRNAME, "manifest.json");
    const manifestAfterInit = await fs.readFile(manifestPath, "utf8");
    const persistedCore = JSON.parse(await fs.readFile(firstDiagnostics.cursor_path, "utf8"));
    assert.equal(persistedCore.codexArchiveInventoryCache?.version, 1);
    assert.ok(persistedCore.codexArchiveInventoryCache?.dirs?.[archiveRoot]);

    // Second unchanged background sync: true no-op (0 readdir, 0 cursor commits).
    const secondDiagnostics = {};
    const secondReads = await countReaddir(
      () => cmdSync(["--auto", "--background"], { diagnostics: secondDiagnostics }),
      (target) => target === archiveRoot || target.startsWith(`${archiveRoot}${path.sep}`),
    );
    assert.equal(secondReads, 0);
    assert.equal(secondDiagnostics.cursor_commits, 0);
    assert.equal(secondDiagnostics.cursor_bytes, 0);
    assert.equal(await fs.readFile(manifestPath, "utf8"), manifestAfterInit);
  });
});

test("background sync captures Acode sessions moved or archived between syncs without double counting (issue #1336)", async () => {
  await withTempSyncEnv(async (home) => {
    const acodeHome = process.env.TOKENTRACKER_ACODE_HOME;
    const uuidA = "019f16bd-ac0d-7000-8000-aaaaaaaaaaaa";
    const liveDirA = path.join(acodeHome, "sessions", "2026", "06", "30");
    await fs.mkdir(liveDirA, { recursive: true });
    const fileNameA = `rollout-2026-06-30T10-00-00-${uuidA}.jsonl`;
    const livePathA = path.join(liveDirA, fileNameA);
    const modelLine = JSON.stringify({
      type: "turn_context",
      timestamp: "2026-06-30T10:00:00.000Z",
      payload: { model: "xopglm52" },
    });
    const turn1A = tokenCountDeltaLine({
      ts: "2026-06-30T10:01:00.000Z",
      lastTokens: 1000,
      totalTokens: 1000,
    });
    await fs.writeFile(livePathA, `${modelLine}\n${turn1A}\n`, "utf8");

    await cmdSync(["--auto", "--background"]);
    assert.equal(latestTotalsByBucket(await readQueue(home), "acode").sum, 1000);

    // Move Session A to archived_sessions/ with +5,000 new tokens, and archive
    // a new Session B (2,000 tokens) directly into archived_sessions/.
    const archiveRoot = path.join(acodeHome, "archived_sessions");
    await fs.mkdir(archiveRoot, { recursive: true });
    const turn2A = tokenCountDeltaLine({
      ts: "2026-06-30T10:05:00.000Z",
      lastTokens: 5000,
      totalTokens: 6000,
    });
    await fs.appendFile(livePathA, `${turn2A}\n`, "utf8");
    const archivedPathA = path.join(archiveRoot, fileNameA);
    await fs.rename(livePathA, archivedPathA);

    const uuidB = "019f16bd-ac0d-7000-8000-bbbbbbbbbbbb";
    const archivedPathB = path.join(
      archiveRoot,
      `rollout-2026-04-01T08-00-00-${uuidB}.jsonl`,
    );
    await fs.writeFile(
      archivedPathB,
      [
        JSON.stringify({
          type: "turn_context",
          timestamp: "2026-04-01T08:00:00.000Z",
          payload: { model: "xopglm52" },
        }),
        tokenCountDeltaLine({
          ts: "2026-04-01T08:05:00.000Z",
          lastTokens: 2000,
          totalTokens: 2000,
        }),
      ].join("\n") + "\n",
      "utf8",
    );

    const oldMtime = new Date("2025-02-01T00:00:00.000Z");
    await fs.utimes(archivedPathA, oldMtime, oldMtime);
    await fs.utimes(archivedPathB, oldMtime, oldMtime);
    const futureDirTime = new Date(Date.now() + 2000);
    await fs.utimes(archiveRoot, futureDirTime, futureDirTime);

    await cmdSync(["--auto", "--background"]);
    const queueAfterSync2 = await readQueue(home);
    const acodeTotals = latestTotalsByBucket(queueAfterSync2, "acode");
    assert.equal(acodeTotals.byKey.get("acode|xopglm52|2026-06-30T10:00:00.000Z"), 6000);
    assert.equal(acodeTotals.byKey.get("acode|xopglm52|2026-04-01T08:00:00.000Z"), 2000);
    assert.equal(acodeTotals.sum, 8000);

    // Consecutive unchanged background syncs: 0 readdir on archived_sessions/, idempotent.
    for (let run = 0; run < 2; run += 1) {
      const reads = await countReaddir(
        () => cmdSync(["--auto", "--background"]),
        (target) => target === archiveRoot || target.startsWith(`${archiveRoot}${path.sep}`),
      );
      assert.equal(reads, 0);
      assert.equal(await readQueue(home), queueAfterSync2);
    }
  });
});

test("background sync scans scanRoots.codex archived_sessions and bypasses cache when 24h audit is due (issue #1336)", async () => {
  await withTempSyncEnv(async (home) => {
    const trackerDir = path.join(home, ".tokentracker", "tracker");
    const extraCodexRoot = path.join(home, "extra-codex-profile");
    const extraArchiveRoot = path.join(extraCodexRoot, "archived_sessions");
    await fs.mkdir(trackerDir, { recursive: true });
    await fs.mkdir(extraArchiveRoot, { recursive: true });
    await fs.writeFile(
      path.join(trackerDir, "config.json"),
      JSON.stringify({ scanRoots: { codex: [extraCodexRoot] } }) + "\n",
      "utf8",
    );

    const uuid = "019f16bd-e77a-7000-8000-cccccccccccc";
    const archivedPath = path.join(
      extraArchiveRoot,
      `rollout-2026-05-15T12-00-00-${uuid}.jsonl`,
    );
    await fs.writeFile(
      archivedPath,
      `${tokenCountDeltaLine({ ts: "2026-05-15T12:05:00.000Z", lastTokens: 1234, totalTokens: 1234 })}\n`,
      "utf8",
    );

    await cmdSync(["--auto", "--background"]);
    const firstQueue = await readQueue(home);
    assert.equal(latestTotalsByBucket(firstQueue, "codex").sum, 1234);

    // Unchanged repeat background sync uses cached inventory (0 readdir).
    const cachedReads = await countReaddir(
      () => cmdSync(["--auto", "--background"]),
      (target) => target === extraArchiveRoot || target.startsWith(`${extraArchiveRoot}${path.sep}`),
    );
    assert.equal(cachedReads, 0);
    assert.equal(await readQueue(home), firstQueue);

    // Expire codexColdScanAudit (>24h ago) to verify the 24h safety net bypasses
    // the archive directory cache without duplicating tokens.
    const cursorsPath = path.join(trackerDir, "cursors.json");
    const cursors = JSON.parse(await fs.readFile(cursorsPath, "utf8"));
    cursors.codexColdScanAudit.lastFullScanAtMs = Date.now() - 25 * 60 * 60 * 1000;
    await fs.writeFile(cursorsPath, JSON.stringify(cursors) + "\n", "utf8");

    const auditReads = await countReaddir(
      () => cmdSync(["--auto", "--background"]),
      (target) => target === extraArchiveRoot || target.startsWith(`${extraArchiveRoot}${path.sep}`),
    );
    assert.ok(auditReads > 0, "24h codexColdAuditDue safety net must bypass archive inventory cache");
    assert.equal(await readQueue(home), firstQueue, "24h audit rescan must remain idempotent");
  });
});
