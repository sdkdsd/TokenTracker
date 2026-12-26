"use strict";

const http = require("node:http");
const path = require("node:path");
const fs = require("node:fs");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const { createLocalApiHandler, resolveQueuePath } = require("../lib/local-api");
const { serveStaticFile } = require("../lib/static-server");
const { ensurePricingLoaded } = require("../lib/pricing");

const HOST = "127.0.0.1";
const PAGES = new Set(["/", "/dashboard", "/sessions", "/settings"]);
const dashboardDir = path.resolve(__dirname, "../../dashboard/dist");

function parseArgs(argv) {
  const opts = { port: 7680, open: process.env.TOKENTRACKER_APP_SHELL !== "windows", sync: true };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--no-open") opts.open = false;
    else if (arg === "--no-sync") opts.sync = false;
    else if (arg === "--port") {
      opts.port = Number(argv[++i]);
      if (!Number.isInteger(opts.port) || opts.port < 0 || opts.port > 65535) throw new Error("Invalid port");
      opts.explicit = true;
    } else throw new Error(`Unknown option: ${arg}`);
  }
  return opts;
}

function createServer() {
  const handle = createLocalApiHandler({ queuePath: resolveQueuePath(), serverVersion: require("../../package.json").version });
  return http.createServer(async (req, res) => {
    try {
      const host = req.headers.host;
      const port = req.socket.localPort;
      const origin = `http://${host}`;
      // WebView2 loads this same origin. No cross-origin clients or arbitrary hosts.
      if (![HOST, "localhost"].some(name => host === `${name}:${port}`) ||
          (req.headers.origin && req.headers.origin !== origin) ||
          (req.headers["sec-fetch-site"] && !["same-origin", "none"].includes(req.headers["sec-fetch-site"]))) {
        res.writeHead(403).end();
        return;
      }
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("Content-Security-Policy",
        "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; worker-src 'self' blob:; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
      res.setHeader("Referrer-Policy", "no-referrer");
      const url = new URL(req.url, origin);
      if (url.origin !== origin) { res.writeHead(403).end(); return; }
      if (/^\/(functions|api)\//.test(url.pathname)) {
        if (await handle(req, res, url)) return;
      } else if (req.method === "GET" || req.method === "HEAD") {
        const requestPath = PAGES.has(url.pathname) ? "/index.html" : url.pathname;
        if (await serveStaticFile(dashboardDir, requestPath, res, { acceptEncoding: req.headers["accept-encoding"] })) return;
      }
      res.writeHead(404).end("Not found");
    } catch (error) {
      if (!res.headersSent) res.writeHead(500);
      res.end("Local request failed");
      console.error("[local]", error.code || error.name);
    }
  });
}

async function cmdServe(argv) {
  const opts = parseArgs(argv);
  if (!fs.existsSync(path.join(dashboardDir, "index.html"))) throw new Error("Dashboard missing. Run npm run dashboard:build");
  const server = createServer();
  // Windows Delivery Optimization frequently owns 7680. Never terminate its process.
  for (let n = 0; ; n++) {
    try {
      server.listen(opts.port + n, HOST);
      await once(server, "listening");
      break;
    } catch (error) {
      if (opts.explicit || n >= 19 || !["EADDRINUSE", "EACCES"].includes(error.code)) throw error;
    }
  }
  const url = `http://${HOST}:${server.address().port}`;
  const trackerDir = path.dirname(resolveQueuePath());
  if (require("../lib/local-models").readLocalModels(trackerDir).ollama) {
    const { createOllamaProxyServer, resolveOllamaLedgerPath, DEFAULT_LISTEN_PORT } = require("../lib/ollama-proxy");
    const proxy = createOllamaProxyServer({
      ledgerPath: resolveOllamaLedgerPath(trackerDir),
      onError: () => console.warn("Could not record local Ollama usage"),
    });
    proxy.on("error", () => console.warn("Ollama tracking unavailable. Check ports 11434 and 11435."));
    proxy.listen(DEFAULT_LISTEN_PORT, HOST);
    server.once("close", () => proxy.close());
  }
  console.log(`TokenTracker Windows Local ${url}`);
  // The bundled price list is usable before the cache has been read.
  const online = process.env.TOKENTRACKER_REFRESH_PRICING === "1";
  ensurePricingLoaded(online ? {} : { offline: true }).catch(() => console.warn("Using bundled pricing"));
  if (opts.open && process.platform === "win32") {
    spawn("explorer.exe", [url], { detached: true, stdio: "ignore" })
      .on("error", () => console.warn("Open the printed URL in your browser.")).unref();
  }
  if (opts.sync) {
    const child = spawn(process.execPath, [path.resolve(__dirname, "../../bin/tracker.js"), "sync", "--auto"],
      { stdio: "inherit", windowsHide: true });
    child.on("error", () => console.warn("Initial scan failed"));
  }
}

module.exports = { cmdServe, createServer, parseArgs };
