// Never run provider discovery against the developer's profile, even on Windows.
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const root = path.resolve(__dirname, "..");
const dir = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "tt-synthetic-"));
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
  /^(PATH|SystemRoot|ComSpec|PATHEXT|WINDIR|LANG|TZ|PROCESSOR_ARCHITECTURE|NUMBER_OF_PROCESSORS|OS|SystemDrive)$/i.test(key)));
Object.assign(env, {
  HOME: dir, USERPROFILE: dir, APPDATA: path.join(dir, "AppData", "Roaming"),
  LOCALAPPDATA: path.join(dir, "AppData", "Local"), TMPDIR: dir, TMP: dir, TEMP: dir,
  TOKENTRACKER_WSL_MODE: "native-only", GIT_CONFIG_NOSYSTEM: "1",
});
const args = process.argv.slice(2);
try {
  const result = spawnSync(process.execPath, ["--test", "--test-concurrency=4", ...(args.length ? args : ["test/*.test.js"])],
    { cwd: root, env, stdio: "inherit" });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
} finally {
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
}
