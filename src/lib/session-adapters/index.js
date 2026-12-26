"use strict";

const extensions = require("./extensions");
const { makeRecord } = require("./record");

function createSessionRegistry(builtIns, helpers) {
  const adapters = new Map();
  function add(adapter) {
    const { source, version, discover, scan, batch, dependencies, resume } = adapter;
    if (typeof source !== "string" || !/^[a-z][a-z0-9_-]{0,47}$/.test(source) ||
        source === "incomplete" || source === "all" ||
        !Number.isSafeInteger(version) || version < 1 ||
        typeof discover !== "function" || typeof scan !== "function" ||
        (dependencies && typeof dependencies !== "function") ||
        (resume && !/^[a-zA-Z0-9._-]+(?: [a-zA-Z0-9._-]+)*$/.test(resume))) {
      throw new TypeError("Invalid session adapter");
    }
    if (adapters.has(source)) throw new Error("Duplicate session source: " + source);
    adapters.set(source, Object.freeze({ ...adapter, batch: Boolean(batch) }));
    return () => adapters.delete(source);
  }

  function register(adapter) {
    if (typeof adapter?.scan !== "function") throw new TypeError("Invalid session scanner");
    const { source, scan } = adapter;
    return add({
      ...adapter,
      async scan(paths) {
        const records = await scan([paths].flat());
        if (!Array.isArray(records)) throw new TypeError("Expected a session array");
        return records.map((record) => makeRecord(source, record, helpers));
      },
    });
  }

  for (const adapter of builtIns) add({ version: 1, ...adapter });
  for (const extension of extensions) register(extension);
  return {
    register,
    sources: () => [...adapters.keys()],
    all: () => [...adapters.values()],
    get: (source) => adapters.get(source),
    revision: () => [...adapters.values()].map(({ source, version }) => source + "@" + version).join(","),
  };
}

module.exports = { createSessionRegistry };
