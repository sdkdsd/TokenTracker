import React, { useEffect, useState } from "react";
import { copy } from "../../lib/copy";
import { requestLocalApi } from "../../lib/local-api-auth";
import { Button } from "../../ui/components/Button";
import { SectionCard } from "./Controls";

const providers = { codex: "Codex", claude: "Claude Code" };

async function readOrSaveRoots(paths) {
  const response = await requestLocalApi("/api/scan-roots", paths);
  if (!response.ok) throw new Error(String(response.status));
  const roots = await response.json();
  return Object.fromEntries(Object.keys(providers).map(key => [key, roots[key].join("\n")]));
}

export function ScanRootsSection() {
  const [draft, setDraft] = useState(null);
  const [status, setStatus] = useState("loading");
  useEffect(() => {
    let active = true;
    readOrSaveRoots().then(roots => {
      if (!active) return;
      setDraft(roots);
      setStatus("");
    }).catch(() => { if (active) setStatus("error"); });
    return () => { active = false; };
  }, []);
  async function save() {
    setStatus("loading");
    const paths = Object.fromEntries(Object.entries(draft).map(([key, value]) =>
      [key, value.split(/\r?\n/).map(path => path.trim()).filter(Boolean)]));
    try {
      setDraft(await readOrSaveRoots(paths));
      setStatus("saved");
    } catch {
      setStatus("error");
    }
  }
  return (
    <SectionCard title={copy("local.paths")}>
      <p className="py-3 text-xs leading-relaxed text-oai-gray-600 dark:text-oai-gray-300">{copy("local.paths_hint")}</p>
      {Object.entries(providers).map(([key, name]) => (
        <label key={key} className="block py-3 text-sm">
          {name}
          <textarea
            rows={3}
            value={draft?.[key] || ""}
            disabled={!draft || status === "loading"}
            onChange={e => { setDraft({ ...draft, [key]: e.target.value }); setStatus(""); }}
            spellCheck={false}
            className="mt-2 block w-full rounded-md border border-oai-gray-200 bg-transparent p-2 font-mono text-xs dark:border-oai-gray-800"
          />
        </label>
      ))}
      <div className="flex flex-wrap items-center gap-3 py-3">
        <Button disabled={!draft || status === "loading"} onClick={save}>{copy("local.save")}</Button>
        {status && <span role="status" className="text-xs">{copy("local." + status)}</span>}
      </div>
    </SectionCard>
  );
}
