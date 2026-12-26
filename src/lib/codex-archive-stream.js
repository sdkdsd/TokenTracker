"use strict";

// Local compatibility fix for large immutable Codex Zstd archives.
// No decompressed transcripts on disk. A full validation pass precedes any
// accounting. For large files a second pass verifies the compressed blocks
// against the first pass BEFORE forwarding each one to the native decoder.
const fs = require("node:fs/promises");
const { createHash } = require("node:crypto");
const { createZstdDecompress } = require("node:zlib");
const { PassThrough } = require("node:stream");
const { pipeline } = require("node:stream/promises");

const CHUNK = 256 * 1024;
const CACHE = 4 * 1024 * 1024;
// Keep any single malformed JSONL record from taking the whole heap.
// This is per physical line, not per file or per Zstd frame.
const MAX_LINE = 256 * 1024 * 1024;

function changed() {
  return Object.assign(new Error("Codex archive changed during read"), {code:"ESTALE"});
}
function same(st, initial) {
  return st.isFile() && st.dev === initial.dev && st.ino === initial.ino &&
    st.size === initial.size && st.mtimeMs === initial.mtimeMs && st.ctimeMs === initial.ctimeMs;
}

async function* decompress(file, initial, seals, checking, contentHasher) {
  const handle = await fs.open(file, "r");
  const decoder = createZstdDecompress({ chunkSize: CHUNK });
  const output = new PassThrough({ highWaterMark: CHUNK });
  let done;
  async function* encoded() {
    for (let pos = 0, i = 0; pos < initial.size; i++) {
      const bytes = Buffer.allocUnsafe(Math.min(CHUNK, initial.size - pos));
      let fill = 0;
      while (fill < bytes.length) {
        const { bytesRead } = await handle.read(bytes, fill, bytes.length - fill, pos + fill);
        if (!bytesRead) throw changed();
        fill += bytesRead;
      }
      const digest = createHash("sha256").update(bytes).digest();
      if (checking) {
        if (!seals[i]?.equals(digest)) throw changed();
      } else {
        seals.push(digest);
        contentHasher?.update(bytes);
      }
      pos += bytes.length;
      yield bytes;
    }
  }
  try {
    if (!same(await handle.stat(), initial)) throw changed();
    done = pipeline(encoded(), decoder, output).then(() => null, error => error);
    for await (const bytes of output) yield bytes;
    const error = await done;
    if (error) throw error;
    if (decoder.bytesWritten !== initial.size) throw new Error("Unexpected bytes at end of Codex archive");
    if (!same(await handle.stat(), initial) || !same(await fs.stat(file), initial)) throw changed();
  } finally {
    output.destroy();
    decoder.destroy();
    if (done) await done;
    await handle.close();
  }
}

async function* readLines(file, initial, seals, expected) {
  const utf = new TextDecoder("utf-8", { fatal: true });
  let pushed = 0, hasText = false;
  let fragments = [];
  for await (const bytes of decompress(file, initial, seals, true)) {
    pushed += bytes.length;
    if (pushed > expected) throw changed();
    const text = utf.decode(bytes, {stream:true});
    if (text.length) hasText = true;
    let offset = 0;
    for (let at = text.indexOf("\n"); at >= 0; at = text.indexOf("\n", offset)) {
      const tail = text.slice(offset, at);
      yield fragments.length ? fragments.join("") + tail : tail;
      fragments = [];
      offset = at + 1;
    }
    if (offset < text.length) fragments.push(text.slice(offset));
  }
  const tail = utf.decode();
  if (pushed !== expected) throw changed();
  if (hasText || tail.length) yield fragments.join("") + tail;
}

async function readCodexRolloutSnapshot(file, { maxOutputBytes, contentHasher = null } = {}) {
  try {
    const initial = await fs.stat(file);
    if (!initial.isFile() || !Number.isSafeInteger(initial.size)) return null;
    const result = {size: initial.size, mtimeMs: initial.mtimeMs, inode: initial.ino || 0, unchanged:false};
    if (!initial.size) return {...result, lines:[]};
    const max = Number.isSafeInteger(maxOutputBytes) && maxOutputBytes >= 0 ? maxOutputBytes : Infinity;
    const utf = new TextDecoder("utf-8", {fatal:true});
    const seals = [];
    let kept = [], total = 0, lineBytes = 0;
    for await (const bytes of decompress(file, initial, seals, false, contentHasher)) {
      total += bytes.length;
      if (total > max || !Number.isSafeInteger(total)) throw new RangeError("Explicit Codex archive byte budget exceeded");
      let pos = 0;
      for (let at = bytes.indexOf(10); at >= 0; at = bytes.indexOf(10, pos)) {
        if (lineBytes + at - pos > MAX_LINE) throw new RangeError("Oversized Codex record");
        pos = at + 1;
        lineBytes = 0;
      }
      lineBytes += bytes.length - pos;
      if (lineBytes > MAX_LINE) throw new RangeError("Oversized Codex record");
      const text = utf.decode(bytes, {stream:true});
      if (total > CACHE) kept = null;
      else kept.push(text);
    }
    const tail = utf.decode();
    if (kept) {
      const text = kept.join("") + tail;
      return {...result, lines:text ? text.split("\n") : []};
    }
    return {...result, lines:readLines(file, initial, seals, total)};
  } catch {
    // Match the original snapshot contract. Never advance an unreadable file's cursor.
    return null;
  }
}

module.exports = { readCodexRolloutSnapshot };
