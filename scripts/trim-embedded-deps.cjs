"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

// src/lib/trae-sqlite.js only needs the synchronous build, Factory and FacadeVFS.
const KEEP = {
  "@journeyapps/wa-sqlite": [
    "package.json",
    "LICENSE",
    "dist/wa-sqlite.mjs",
    "dist/wa-sqlite.wasm",
    "src/sqlite-api.js",
    "src/sqlite-constants.js",
    "src/VFS.js",
    "src/FacadeVFS.js",
  ],
};

function runtimeManifest(pkg) {
  const { name, version, type, main, license, engines, dependencies } = pkg;
  return { name, version, private: true, type, main, license, engines, dependencies };
}

// Copy from an isolated, lockfile-backed production install. No source tree
// deletion, caches, package manager configuration or development tools.
function copyRuntimeDependencies(install, target) {
  const application = JSON.parse(fs.readFileSync(path.join(install, "package.json"), "utf8"));
  assert.deepEqual(Object.keys(application.dependencies), Object.keys(KEEP), "Review Windows dependencies");
  function copyManifest(from, to) {
    const pkg = JSON.parse(fs.readFileSync(path.join(from, "package.json"), "utf8"));
    fs.writeFileSync(path.join(to, "package.json"), JSON.stringify(runtimeManifest(pkg), null, 2) + "\n");
  }
  copyManifest(install, target);
  for (const [name, files] of Object.entries(KEEP)) {
    const source = path.join(install, "node_modules", name);
    const destination = path.join(target, "node_modules", name);
    fs.mkdirSync(destination, { recursive: true });
    for (const file of files) {
      if (file === "package.json") copyManifest(source, destination);
      else fs.cpSync(path.join(source, file), path.join(destination, file));
    }
  }
}

module.exports = { KEEP, runtimeManifest, copyRuntimeDependencies };
