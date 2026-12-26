"use strict";

const path = require("node:path");
const fs = require("node:fs/promises");
const crypto = require("node:crypto");
const { resolveTrackerPaths } = require("../lib/tracker-paths");
const { writeFileAtomic } = require("../lib/fs");

const ORIGINAL = "63f957c8df6875baea8c8f12a55b26e76d8ad04dc41976b62825f27adffdebc0";
const MARK = "// TokenTracker Windows Local hook bridge v1";
const signature = s => crypto.createHash("sha256").update(s.replaceAll("\r\n", "\n")).digest("hex");

async function check(file, directory = false) {
  const stat = await fs.lstat(file).catch(error => {
    if (error.code !== "ENOENT") throw error;
  });
  if (!stat) return false;
  if (stat.isSymbolicLink() || (directory ? !stat.isDirectory() : !stat.isFile() || stat.size > 256 * 1024)) {
    throw new Error("Unsupported file or link, leaving hooks unchanged.");
  }
  return true;
}

// The original hook checks for the presence of this exact file before using
// its fallback installer. Keep this file in place even if the app is moved.
// The bridge can only invoke local sync. It never evaluates a shell command.
function bridge(node, cli) {
  return [
    MARK, '"use strict";',
    'if (process.argv[2] !== "sync") process.exit(2);',
    'const result = require("node:child_process").spawnSync(' + JSON.stringify(node) + ',',
    '  [' + JSON.stringify(cli) + ', ...process.argv.slice(2)], { windowsHide: true, stdio: "ignore" });',
    "process.exitCode = result.status == null ? 1 : result.status;", "",
  ].join("\n");
}

async function cmdMigrateHooks(argv) {
  if (argv.length && (argv.length !== 1 || argv[0] !== "--apply")) throw new Error("Usage: migrate-hooks [--apply]");
  const { rootDir, trackerDir, binDir } = await resolveTrackerPaths();
  const app = path.join(trackerDir, "app");
  const folder = path.join(app, "bin");
  const file = path.join(folder, "tracker.js");
  const notify = path.join(binDir, "notify.cjs");
  const backup = file + ".before-local.bak";
  const cli = path.resolve(__dirname, "../../bin/tracker.js");
  for (const dir of [rootDir, trackerDir, app, folder, binDir]) await check(dir, true);
  if (cli === file || path.resolve(__dirname, "../..") === app) throw new Error("Install outside the legacy runtime directory.");
  const target = bridge(process.execPath, cli);
  const old = await check(file) ? await fs.readFile(file, "utf8") : null;
  if (old === target) return console.log("Local hook bridge already installed.");
  const relocated = old?.startsWith(MARK + "\n");
  if (old === null) {
    if (!(await check(notify))) return console.log("No legacy runtime or notifier found. No change.");
    const code = await fs.readFile(notify, "utf8");
    if (!code.includes("const trackerBinPath = " + JSON.stringify(file) + ";") ||
        !code.includes("spawnDetached([process.execPath, trackerBinPath, ...syncArgs])") ||
        !code.includes("--from-notify") || !code.includes("tokentracker")) {
      throw new Error("Unknown notifier, leaving hooks unchanged.");
    }
  } else if (!relocated && signature(old) !== ORIGINAL) {
    throw new Error("Unrecognized legacy launcher, leaving it unchanged.");
  }
  if (!argv.length) return console.log("Preview only. Run migrate-hooks --apply to redirect local sync at " + file);
  if (old !== null && !relocated) {
    if (await check(backup)) {
      if (await fs.readFile(backup, "utf8") !== old) throw new Error("Existing backup differs. No change.");
    } else await fs.copyFile(file, backup, fs.constants.COPYFILE_EXCL);
    if (await fs.readFile(backup, "utf8") !== old) throw new Error("Backup did not match. No change.");
  }
  if (old !== null) {
    if (!(await check(file)) || await fs.readFile(file, "utf8") !== old) throw new Error("Launcher changed during migration.");
    await writeFileAtomic(file, target, { mode: 0o700 });
  } else {
    await fs.mkdir(folder, { recursive: true });
    await fs.writeFile(file, target, { flag: "wx", mode: 0o700 });
  }
  console.log("Installed local sync bridge at " + file);
}

module.exports = { cmdMigrateHooks };
