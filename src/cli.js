"use strict";

async function run(argv) {
  const [command = "serve", ...rest] = argv;
  switch (command) {
    case "-h":
    case "--help":
      console.log([
        "TokenTracker Windows Local",
        "  tracker serve [--port 7680] [--no-open] [--no-sync]",
        "  tracker sync [--auto] [--background --all-local-sources] [--wait-for-lock]",
        "  tracker migrate-hooks [--apply]",
        "  tracker sessions [--from YYYY-MM-DD] [--to YYYY-MM-DD] [--format json|csv] [--out file] [--refresh]",
      ].join("\n"));
      return;
    case "-v":
    case "--version":
      console.log(`v${require("../package.json").version}`);
      return;
    case "serve":
      return require("./commands/serve").cmdServe(rest);
    case "sync":
      return require("./commands/sync").cmdSync(rest);
    case "migrate-hooks":
      return require("./commands/migrate-hooks").cmdMigrateHooks(rest);
    case "sessions":
      return require("./commands/sessions").cmdSessions(rest);
    default:
      throw new Error(`Unknown command: ${command}`);
  }
}

module.exports = { run };
