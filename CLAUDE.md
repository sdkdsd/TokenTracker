# TokenTracker Windows Local

The upstream MIT copyright and third-party notices are preserved. This branch is Windows-only. Do not install global hooks, upload user data or ship an upstream updater.

- Use Node 24. `npm ci`, `npm --prefix dashboard ci`, `npm run dashboard:build`, `npm test`. See docs/WINDOWS.md for packaging. The local entry is `node bin/tracker.js serve --no-open`.
- CLI in src/ uses CommonJS. The shell starts a loopback-only process. Keep APIs limited to local usage, sessions, settings and explicit snapshot transfers. Test with isolated synthetic profiles, never a developer's home directory.
- Usage collection in src/commands/sync.js, src/lib/rollout.js and individual readers is independent of the session adapter registry. Preserve every usage source, including sources that cannot display session rows. Consult docs/SESSIONS.md before extending the registry.
- Usage rows use UTC half-hour buckets. Latest row per source, model and hour wins. Keep uncached input, cached reads, cache creation, reasoning and output semantics intact. Cost uses the component fields and provider rules in src/lib/pricing. Keep pricing and timing independent.
- Never persist prompts, response text, secrets or account data in analytics. Never use whole session durations to estimate generation speed. Preserve existing queues and settings. Keep the original files in place during migration.
- The dashboard is React and Vite. Reuse the existing copy registry and local translations. Test the built app via its real loopback server.
