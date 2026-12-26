#!/usr/bin/env node
"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { KEEP, runtimeManifest } = require("./trim-embedded-deps.cjs");
const root = path.resolve(__dirname, "..");
const nodeVersion = "24.22.3";
// https://nodejs.org/dist/v24.22.3/SHASUMS256.txt, win-x64/node.exe
const nodeHash = "86fc4785327db5f5c7558dc6156c543b433c313e813a222e088086222ab4afa6";
const licenseHash = "5888dbb9a1d2b18f2c3e6c5f6af1b39de658372b402a0577b002777f14c62ace";
const sha256 = bytes => crypto.createHash("sha256").update(bytes).digest("hex");
const slash = file => file.replaceAll("\\", "/");

function files(directory) {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    assert.ok(!entry.isSymbolicLink(), "Unexpected package link: " + entry.name);
    const target = path.join(directory, entry.name);
    return entry.isDirectory() ? files(target) : [target];
  });
}

function verify(publish) {
  const runtime = path.join(publish, "EmbeddedServer", "tokentracker");
  for (const file of [
    "TokenTracker.exe", "TokenTracker.dll", "TokenTracker.runtimeconfig.json", "TokenTracker.deps.json",
    "Microsoft.Web.WebView2.Core.dll", "Microsoft.Web.WebView2.WinForms.dll", "WebView2Loader.dll",
    "hostfxr.dll", "coreclr.dll", "hostpolicy.dll", "System.Windows.Forms.dll",
    "EmbeddedServer/node.exe", "EmbeddedServer/tokentracker/dashboard/dist/index.html",
    "Licenses/WebView2-LICENSE.txt", "Licenses/WebView2-NOTICE.txt", "Licenses/NETCore-LICENSE.TXT",
    "Licenses/NETCore-THIRD-PARTY-NOTICES.TXT", "Licenses/WindowsDesktop-LICENSE", "Licenses/Dashboard.txt"
  ]) assert.ok(fs.statSync(path.join(publish, file)).size > 0, "Missing or empty file " + file);
  for (const file of ["TokenTracker.exe", "EmbeddedServer/node.exe", "WebView2Loader.dll"]) {
    const bytes = fs.readFileSync(path.join(publish, file));
    const header = bytes.readUInt32LE(60);
    assert.equal(bytes.readUInt32LE(header), 0x4550, "Invalid PE signature " + file);
    assert.equal(bytes.readUInt16LE(header + 4), 0x8664, "Expected x64 " + file);
  }
  const shell = fs.readFileSync(path.join(publish, "TokenTracker.dll"));
  assert.ok(shell.includes(fs.readFileSync(path.join(root, "TokenTrackerWin/LocalPreferences.js"))),
    "Embedded preference bridge is stale.");
  for (const type of ["UpdateChecker", "AutoUpdatePolicy", "PetWindow", "QuotaWidgetWindow",
    "OAuthLoginWindow", "CloudUsageExport", "UrlProtocol"]) {
    assert.ok(!shell.includes(Buffer.from(type)), "Unexpected shell type " + type);
  }
  assert.equal(sha256(fs.readFileSync(path.join(publish, "EmbeddedServer/node.exe"))), nodeHash);
  assert.equal(sha256(fs.readFileSync(path.join(publish, "Licenses/Node-LICENSE.txt"))), licenseHash);
  for (const file of ["LICENSE", "THIRD_PARTY_NOTICES.md", "docs/WINDOWS.md"]) {
    assert.deepEqual(fs.readFileSync(path.join(publish, path.basename(file))), fs.readFileSync(path.join(root, file)));
  }
  const expected = [];
  for (const name of ["src", "dashboard/dist", "bin/tracker.js"]) {
    const source = path.join(root, name);
    for (const file of fs.statSync(source).isDirectory() ? files(source) : [source]) {
      const relative = slash(path.relative(root, file));
      assert.deepEqual(fs.readFileSync(path.join(runtime, relative)), fs.readFileSync(file),
        "Embedded input differs: " + relative);
      expected.push(relative);
    }
  }
  const matchedInputs = expected.length;
  const manifest = JSON.parse(fs.readFileSync(path.join(runtime, "package.json"), "utf8"));
  assert.deepEqual(manifest, runtimeManifest(require("../package.json")), "Unexpected package metadata.");
  assert.deepEqual(Object.keys(manifest.dependencies), Object.keys(KEEP), "Review Windows runtime dependencies.");
  expected.push("package.json");
  for (const [dependency, required] of Object.entries(KEEP)) {
    const installed = JSON.parse(fs.readFileSync(path.join(runtime, "node_modules", dependency, "package.json"), "utf8"));
    assert.equal(installed.name, dependency);
    assert.equal(installed.version, require("../package-lock.json").packages["node_modules/" + dependency].version);
    assert.deepEqual(Object.keys(installed).sort(), ["main", "name", "private", "type", "version"]);
    for (const relative of required) expected.push("node_modules/" + dependency + "/" + relative);
  }
  assert.deepEqual(files(runtime).map(file => slash(path.relative(runtime, file))).sort(),
    expected.sort(), "Unexpected embedded file inventory.");
  const report = { version: manifest.version, nodeVersion, matchedInputs, files: [] };
  for (const file of files(publish).sort()) {
    const relative = slash(path.relative(publish, file));
    if (/\.exe$/i.test(relative)) {
      assert.ok(["TokenTracker.exe", "EmbeddedServer/node.exe", "createdump.exe"].includes(relative),
        "Unexpected bundled executable " + relative);
    }
    assert.doesNotMatch(relative, /(?:^|\/)(?:\.env(?:\..*)?|\.npmrc|\.?package-lock\.json|project\.json|credentials\.json|.*\.pem|.*\.jsonl|.*\.pdb|.*\.map)$/i);
    assert.doesNotMatch(relative, /(?:^|\/)(?:pet|quota|share|pricing|privacy|terms)\.html$|(?:^|\/)(?:cloud|skills|pet|subscription|account|provider-status|usage-limits|update|leaderboard|proxy|telemetry|sentry|provider-api-key-store)(?:[.-]|\/)|WebView2\.Wpf\.dll$/i);
    assert.doesNotMatch(relative, /(?:^|\/)(?:pets?|achievements|clawd|widget|widgets)(?:\/|\.)|(?:^|\/)(?:omp|kimi|pi)-session\.js$/i);
    const bytes = fs.readFileSync(file);
    if (/^EmbeddedServer\/tokentracker\/.*\.(?:js|html|json)$/.test(relative)) {
      assert.doesNotMatch(bytes.toString("utf8"),
        /insforge|@sentry\/|tokentracker\.cc|api\.github\.com|tokentracker-cloud|UpdateChecker|AutoUpdatePolicy/i,
        "Unexpected network or update integration in " + relative);
    }
    report.files.push({ path: relative, bytes: bytes.length, sha256: sha256(bytes) });
  }
  return report;
}

if (require.main === module) {
  if (!process.argv[2]) throw new Error("Pass the path to the extracted Windows package.");
  const report = verify(path.resolve(process.argv[2]));
  if (process.argv[3]) fs.writeFileSync(process.argv[3], JSON.stringify(report, null, 2) + "\n");
  console.log(JSON.stringify({ version: report.version, nodeVersion, matchedInputs: report.matchedInputs,
    packageFiles: report.files.length }));
}
module.exports = { verify, nodeVersion, nodeHash, licenseHash };
