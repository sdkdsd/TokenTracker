import React, { useEffect, useState } from "react";
import { copy } from "../../lib/copy";
import { requestLocalApi } from "../../lib/local-api-auth";
import { Button } from "../../ui/components/Button";
import { SectionCard, SettingsRow, ToggleSwitch } from "./Controls";

async function readOrSave(values) {
  const response = await requestLocalApi("/api/local-models", values);
  if (!response.ok) throw new Error(String(response.status));
  const { doubao, ollama } = await response.json();
  if (typeof doubao !== "boolean" || typeof ollama !== "boolean") throw new Error("Invalid local preferences");
  return { doubao, ollama };
}

export function LocalModelsSection() {
  const [draft, setDraft] = useState(null);
  const [status, setStatus] = useState("local.loading");
  useEffect(() => {
    let active = true;
    readOrSave().then(options => {
      if (!active) return;
      setDraft(options);
      setStatus("");
    }).catch(() => { if (active) setStatus("local.models_error"); });
    return () => { active = false; };
  }, []);
  async function save() {
    setStatus("local.loading");
    try {
      setDraft(await readOrSave(draft));
      setStatus("local.models_saved");
    } catch {
      setStatus("local.models_error");
    }
  }
  const disabled = !draft || status === "local.loading";
  return (
    <SectionCard title={copy("local.models")}>
      {["doubao", "ollama"].map(key => (
        <SettingsRow
          key={key}
          label={copy("local." + key)}
          hint={<span className="break-words">{copy("local." + key + "_hint")}</span>}
          control={
            <ToggleSwitch
              checked={draft?.[key] === true}
              disabled={disabled}
              onChange={() => { setDraft({ ...draft, [key]: !draft[key] }); setStatus(""); }}
              ariaLabel={copy("local." + key)}
            />
          }
        />
      ))}
      <div className="flex flex-wrap items-center gap-3 py-3">
        <Button disabled={disabled} onClick={save}>{copy("local.save")}</Button>
        {status && <span role="status" className="text-xs">{copy(status)}</span>}
      </div>
    </SectionCard>
  );
}
