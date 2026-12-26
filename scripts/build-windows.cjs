#!/usr/bin/env node
"use strict";

// Build only in a fresh staging directory so obsolete files from another
// edition can never survive a rebuild. No signing, publishing or installation.
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { copyRuntimeDependencies } = require("./trim-embedded-deps.cjs");
const { verify, nodeVersion, nodeHash, licenseHash } = require("./verify-windows-package.cjs");

const root = path.resolve(__dirname, "..");
const out = path.join(root, "dist");
const archive = "TokenTracker-Local-win-x64.zip";
const project = "TokenTrackerWin/TokenTrackerWin.csproj";
const npm = (args, cwd = root) => {
  // npm run supplies npm_execpath on both Windows and build hosts.
  if (process.env.npm_execpath) {
    execFileSync(process.execPath, [process.env.npm_execpath, ...args], { cwd, stdio: "inherit" });
  } else {
    execFileSync("npm", args, { cwd, stdio: "inherit", shell: process.platform === "win32" });
  }
};
const dotnet = (...args) => execFileSync("dotnet", args, { cwd: root, stdio: "inherit" });
const digest = file => crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");

function getVerified(url, file, hash) {
  if (fs.existsSync(file) && digest(file) === hash) return;
  const temp = file + "." + crypto.randomUUID();
  try {
    execFileSync("curl", ["--fail", "--show-error", "--location", "--proto", "=https",
      "--proto-redir", "=https", "--retry", "3", "--output", temp, url], { stdio: "inherit" });
    assert.equal(digest(temp), hash, "Runtime integrity check failed for " + url);
    fs.renameSync(temp, file);
  } finally {
    fs.rmSync(temp, { force: true });
  }
}

function copyNotices(directory, cache) {
  fs.mkdirSync(directory);
  fs.copyFileSync(path.join(cache, "Node-LICENSE.txt"), path.join(directory, "Node-LICENSE.txt"));
  const assets = require("../TokenTrackerWin/obj/project.assets.json");
  const dependencies = Object.values(assets.project.frameworks)[0].downloadDependencies;
  const toolkit = Object.values(assets.libraries).find(lib => lib.path.startsWith("microsoft.web.webview2/"));
  function nuget(name, relative, files) {
    const dir = Object.keys(assets.packageFolders).map(base => path.join(base, relative)).find(fs.existsSync);
    assert.ok(dir, "Missing restored package " + name);
    for (const file of files) fs.copyFileSync(path.join(dir, file), path.join(directory, name + "-" + file));
  }
  nuget("WebView2", toolkit.path, ["LICENSE.txt", "NOTICE.txt"]);
  for (const item of dependencies) {
    const version = item.version.match(/\d+\.\d+\.\d+/)[0];
    const dir = item.name.toLowerCase() + "/" + version;
    if (item.name === "Microsoft.NETCore.App.Runtime.win-x64") {
      nuget("NETCore", dir, ["LICENSE.TXT", "THIRD-PARTY-NOTICES.TXT"]);
    } else if (item.name === "Microsoft.WindowsDesktop.App.Runtime.win-x64") {
      nuget("WindowsDesktop", dir, ["LICENSE"]);
    }
  }

  // Include installed production dependency notices for the built dashboard.
  const licenses = [];
  for (const [relative, info] of Object.entries(require("../dashboard/package-lock.json").packages)) {
    if (!relative || info.dev) continue;
    const dir = path.join(root, "dashboard", relative);
    if (!fs.existsSync(dir)) continue;
    const name = relative.split("node_modules/").pop();
    licenses.push(name + " " + info.version + " (" + (info.license || "see below") + ")");
    for (const file of fs.readdirSync(dir, { withFileTypes: true })) {
      if (file.isFile() && /^(licen[cs]e|notice|ofl)(\..*)?$/i.test(file.name)) {
        licenses.push(fs.readFileSync(path.join(dir, file.name), "utf8").trim());
      }
    }
  }
  fs.writeFileSync(path.join(directory, "Dashboard.txt"), licenses.join("\n\n") + "\n");
}

function build() {
  assert.ok(Number(process.versions.node.split(".")[0]) >= 24, "Use Node 24 or newer.");
  fs.mkdirSync(out, { recursive: true });
  const cache = path.join(out, "cache", nodeVersion);
  fs.mkdirSync(cache, { recursive: true });
  getVerified("https://nodejs.org/dist/v" + nodeVersion + "/win-x64/node.exe", path.join(cache, "node.exe"), nodeHash);
  getVerified("https://raw.githubusercontent.com/nodejs/node/v" + nodeVersion + "/LICENSE",
    path.join(cache, "Node-LICENSE.txt"), licenseHash);

  npm(["run", "build"], path.join(root, "dashboard"));
  dotnet("restore", project, "-r", "win-x64", "-p:SelfContained=true", "--locked-mode");
  const staging = fs.mkdtempSync(path.join(out, "build-"));
  const payload = path.join(staging, "app");
  const service = path.join(payload, "EmbeddedServer", "tokentracker");
  const zip = path.join(staging, archive);
  try {
    dotnet("publish", project, "-c", "Release", "-r", "win-x64", "--self-contained", "true",
      "--no-restore", "-o", payload);
    fs.mkdirSync(service, { recursive: true });
    fs.copyFileSync(path.join(cache, "node.exe"), path.join(payload, "EmbeddedServer", "node.exe"));
    for (const file of ["LICENSE", "THIRD_PARTY_NOTICES.md", "docs/WINDOWS.md"]) {
      fs.copyFileSync(path.join(root, file), path.join(payload, path.basename(file)));
    }
    copyNotices(path.join(payload, "Licenses"), cache);
    for (const file of ["src", "bin/tracker.js", "dashboard/dist"]) {
      fs.cpSync(path.join(root, file), path.join(service, file), { recursive: true });
    }
    const install = path.join(staging, "deps");
    fs.mkdirSync(install);
    for (const file of ["package.json", "package-lock.json"]) {
      fs.copyFileSync(path.join(root, file), path.join(install, file));
    }
    npm(["ci", "--omit=dev", "--ignore-scripts", "--no-audit", "--no-fund"], install);
    copyRuntimeDependencies(install, service);
    const report = verify(payload);
    execFileSync(process.execPath, ["scripts/test-windows-package.cjs", payload], { cwd: root, stdio: "inherit" });
    dotnet("msbuild", project, "-t:ArchiveWindows", "-p:Payload=" + payload, "-p:Archive=" + zip);
    const hash = digest(zip);
    fs.renameSync(zip, path.join(out, archive));
    fs.writeFileSync(path.join(out, archive + ".sha256"), hash + "  " + archive + "\n");
    fs.writeFileSync(path.join(out, "windows-files.json"), JSON.stringify(report, null, 2) + "\n");
    console.log("Verified " + report.files.length + " files. " + path.join(out, archive) + "\nSHA-256 " + hash);
  } finally {
    fs.rmSync(staging, { recursive: true, force: true, maxRetries: 3 });
  }
}

build();
