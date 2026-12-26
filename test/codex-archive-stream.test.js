"use strict";

const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");
const { zstdCompressSync: pack } = require("node:zlib");

const { parseRolloutIncremental, readCodexRolloutSnapshot } = require("../src/lib/rollout");
const { scanCodexSession } = require("../src/lib/session-analytics");

const id = "8f1c9d42-0000-4000-8000-000000000001";
const timestamp = "2026-06-09T11:15:00Z";
const header = JSON.stringify({ timestamp, type: "session_meta", payload: { id } });
const delta = { input_tokens: 42, cached_input_tokens: 8, output_tokens: 7, total_tokens: 49 };
const event = JSON.stringify({
  timestamp, type: "event_msg",
  payload: { type: "token_count", info: { total_token_usage: delta, last_token_usage: delta } },
});

async function fixture(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "tt-archive-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, "rollout-2026-06-09T11-00-00-" + id + ".jsonl.zst");
  const queuePath = path.join(dir, "queue.jsonl");
  const cursors = { files: {} };
  const sync = () => parseRolloutIncremental({ rolloutFiles: [file], queuePath, source: "codex", cursors });
  return { file, queuePath, cursors, sync };
}

// Build the large decoded file out of small frames. The suite never allocates
// the whole uncompressed fixture or checks in a large binary.
const frame = pack(Buffer.from((JSON.stringify({ filler: "x".repeat(65536) }) + "\n").repeat(16)));

test("Codex archives beyond 256 MiB reach session and ledger parsers without replay", async (t) => {
  const { file, queuePath, cursors, sync } = await fixture(t);
  const compressed = Buffer.concat([pack(header + "\n"), ...Array(257).fill(frame), pack(event)]);
  await fs.writeFile(file, compressed);

  const contentHasher = createHash("sha256");
  const session = await scanCodexSession(file, { contentHasher });
  assert.equal(session.total_tokens, 49);
  assert.equal(contentHasher.digest("hex"), createHash("sha256").update(compressed).digest("hex"));

  assert.equal((await sync()).eventsAggregated, 1);
  const queue = await fs.readFile(queuePath, "utf8");
  assert.equal(JSON.parse(queue.trim()).total_tokens, 49);
  assert.equal(cursors.files[file].offset, compressed.length);
  assert.equal((await sync()).eventsAggregated, 0);
  assert.equal(await fs.readFile(queuePath, "utf8"), queue);
});

test("split UTF-8 and an unterminated final record survive a streamed multi-frame archive", async (t) => {
  const { file } = await fixture(t);
  const content = Buffer.from('{"label":"中"}\r\n{"end":true}');
  const cut = content.indexOf(Buffer.from("中")) + 1;
  await fs.writeFile(file, Buffer.concat([
    ...Array(5).fill(frame), pack(content.subarray(0, cut)), pack(content.subarray(cut)),
  ]));
  const snapshot = await readCodexRolloutSnapshot(file);
  const labels = [];
  for await (const line of snapshot.lines) {
    const obj = JSON.parse(line);
    if (!obj.filler) labels.push(obj);
  }
  assert.deepEqual(labels, [{ label: "中" }, { end: true }]);
  assert.equal(await readCodexRolloutSnapshot(file, { maxOutputBytes: 65536 }), null);
});

test("late corrupt frames leave the previous queue and cursor untouched", async (t) => {
  const { file, queuePath, cursors, sync } = await fixture(t);
  const first = pack(header + "\n" + event + "\n");
  const cursor = { inode: -1, offset: 7 };
  cursors.files[file] = { ...cursor };
  for (const tail of [pack("bad").subarray(0, -1), pack(Buffer.from([255])), Buffer.from([1])]) {
    await fs.writeFile(file, Buffer.concat([first, ...Array(5).fill(frame), tail]));
    assert.equal(await readCodexRolloutSnapshot(file), null);
    assert.equal((await sync()).eventsAggregated, 0);
    assert.deepEqual(cursors.files[file], cursor);
    assert.equal(await fs.readFile(queuePath, "utf8").catch((e) => {
      if (e.code !== "ENOENT") throw e;
      return "";
    }), "");
  }
});

test("a rewritten archive cannot be consumed using a stale validation pass", async (t) => {
  const { file } = await fixture(t);
  await fs.writeFile(file, Buffer.concat(Array(5).fill(frame)));
  const snapshot = await readCodexRolloutSnapshot(file);
  await fs.appendFile(file, pack(event));
  await assert.rejects(async () => {
    for await (const _ of snapshot.lines) assert.fail("read unverified data");
  }, { code: "ESTALE" });
});
