"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const { EventEmitter } = require("node:events");
const { gunzipSync, brotliDecompressSync } = require("node:zlib");
const { serveStaticFile } = require("../src/lib/static-server");

test("local static cache separates content encoding, reuses hits and invalidates changed files", async t => {
  const root = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "tt-static-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, "index.html");
  const render = async encoding => {
    const res = new EventEmitter();
    res.writeHead = (status, headers) => {
      assert.equal(status, 200);
      assert.equal(headers["Content-Encoding"], encoding);
      assert.equal(headers["Cache-Control"], "no-cache");
    };
    res.end = buffer => { res.body = buffer; };
    assert.equal(await serveStaticFile(root, "/index.html", res, { acceptEncoding: encoding }), true);
    return res.body;
  };
  const body = "<p>Synthetic usage summary</p>".repeat(128);
  fs.writeFileSync(file, body);
  const gzip = await render("gzip");
  assert.strictEqual(await render("gzip"), gzip);
  assert.equal(gunzipSync(gzip).toString(), body);
  assert.equal(brotliDecompressSync(await render("br")).toString(), body);
  fs.appendFileSync(file, "<footer>updated</footer>");
  assert.equal(gunzipSync(await render("gzip")).toString(), body + "<footer>updated</footer>");
});
