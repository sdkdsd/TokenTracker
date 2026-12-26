"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const zlib = require("node:zlib");
const { discoverSessionFiles, scanCodexSession } = require("../src/lib/session-analytics");

async function compressZstd(buf) {
  return zlib.zstdCompressSync(buf);
}

test("discoverSessionFiles groups live and compressed Codex archives by session id", async () => {
  const home = await fsp.mkdtemp(path.join(os.tmpdir(), "tt-codex-zst-group-"));
  try {
    const uuid = "019c26ca-e6bb-7e00-b33a-2ac67a11ddb9";
    const liveDir = path.join(home, ".codex", "sessions", "2026", "06", "09");
    const archiveDir = path.join(home, ".codex", "archived_sessions");
    await fsp.mkdir(liveDir, { recursive: true });
    await fsp.mkdir(archiveDir, { recursive: true });

    const usage = {
      input_tokens: 100,
      cached_input_tokens: 0,
      output_tokens: 50,
      reasoning_output_tokens: 0,
      total_tokens: 150,
    };
    const lines = [
      JSON.stringify({
        timestamp: "2026-06-09T10:00:00.000Z",
        type: "session_meta",
        payload: { id: uuid, cwd: "/tmp/proj" },
      }),
      JSON.stringify({
        timestamp: "2026-06-09T10:01:00.000Z",
        type: "event_msg",
        payload: {
          type: "token_count",
          info: { last_token_usage: usage, total_token_usage: usage },
        },
      }),
    ].join("\n") + "\n";

    const livePath = path.join(liveDir, `rollout-2026-06-09T10-00-00-${uuid}.jsonl`);
    await fsp.writeFile(livePath, lines, "utf8");
    const archivePath = path.join(archiveDir, `rollout-2026-06-09T10-00-00-${uuid}.jsonl.zst`);
    await fsp.writeFile(archivePath, await compressZstd(Buffer.from(lines, "utf8")));

    // A desktop export can be renamed after archiving. The first metadata
    // record is enough to associate it even across two compressed frames.
    await fsp.writeFile(path.join(archiveDir, "rollout-renamed.jsonl.zstd"), Buffer.concat([
      await compressZstd(Buffer.from(lines.slice(0, 20))),
      await compressZstd(Buffer.from(lines.slice(20))),
    ]));
    const discovered = await discoverSessionFiles(home, {}, { probeWsl: false });
    const matching = discovered.codex.filter((group) =>
      group.some((filePath) => filePath.includes(uuid)));
    assert.equal(matching.length, 1, "live + archive must share one session group");
    assert.equal(matching[0].length, 3);

    const row = await scanCodexSession(matching[0]);
    assert.equal(row.model_usage?.[0]?.total_tokens, 150, "grouped live+archive must not double-count");
  } finally {
    await fsp.rm(home, { recursive: true, force: true });
  }
});

test("a newly unreadable Codex archive preserves the active copy, retry marker and previous index", async (t) => {
  const { buildSessionAnalytics, resolveSessionSidecarPath } = require("../src/lib/session-analytics");
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "tt-archive-retry-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const uuid = "019c26ca-e6bb-7e00-b33a-2ac67a11ddb9";
  const file = path.join(home, ".codex", "sessions", "rollout-" + uuid + ".jsonl");
  const archive = path.join(home, ".codex", "archived_sessions", path.basename(file) + ".zst");
  for (const name of [file, archive]) fs.mkdirSync(path.dirname(name), { recursive: true });
  const delta = { input_tokens: 10, output_tokens: 50, total_tokens: 60 };
  const text = [
    { timestamp: "2026-06-09T10:00:00Z", type: "session_meta", payload: { id: uuid } },
    { timestamp: "2026-06-09T10:01:00Z", type: "event_msg", payload: {
      type: "token_count", info: { last_token_usage: delta, total_token_usage: delta },
    } },
  ].map(JSON.stringify).join("\n") + "\n";
  fs.writeFileSync(file, text);
  const initial = await buildSessionAnalytics({ home });
  assert.equal(initial[0].total_tokens, 60);
  const index = resolveSessionSidecarPath(home);
  const before = fs.readFileSync(index);
  fs.writeFileSync(archive, "damaged archive");
  const partial = await buildSessionAnalytics({ home, recheck: true });
  assert.equal(partial.skippedFiles, 1);
  assert.equal(partial[0].total_tokens, 60);
  assert.deepEqual(fs.readFileSync(index), before);
  assert.equal(fs.existsSync(index + ".meta.json.codex-incomplete"), true);
  fs.writeFileSync(archive, await compressZstd(Buffer.from(text)));
  const recovered = await buildSessionAnalytics({ home });
  assert.equal(recovered.skippedFiles, 0);
  assert.equal(recovered.length, 1);
  assert.equal(recovered[0].total_tokens, 60);
  assert.equal(fs.existsSync(index + ".meta.json.codex-incomplete"), false);
});
