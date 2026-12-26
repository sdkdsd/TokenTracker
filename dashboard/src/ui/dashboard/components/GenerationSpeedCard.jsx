import React, { useEffect, useMemo, useState } from "react";
import { Card, Select, SearchableSelect } from "../../components";
import { copy } from "../../../lib/copy";
import { getGenerationSpeed } from "../../../lib/api";
import { formatProviderDisplayName } from "../../../lib/provider-display";
import { getBrowserTimeZone, getBrowserTimeZoneOffsetMinutes } from "../../../lib/timezone";

const EMPTY = [];
const keyFor = (source, model) => JSON.stringify([source, model].map(x => String(x).trim().toLowerCase()));

// Usage and timing have independent coverage. Keep every provider, even when
// only aggregate token counts (or just requests) exist in the local queue.
export function speedRows(rows, fleetData) {
  const merged = [...rows];
  const seen = new Set(rows.map(row => keyFor(row.source, row.model)));
  for (const provider of fleetData) {
    const source = provider.source;
    for (const model of provider.models || []) {
      if (seen.has(keyFor(source, model.name)) || seen.has(keyFor(source, model.id))) continue;
      merged.push({ source, model: model.name, kind: "unknown" });
    }
  }
  return merged;
}

const decimal = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });
const whole = new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 });
const pct = new Intl.NumberFormat(undefined, { style: "percent", maximumFractionDigits: 1 });

function speedValue(row) {
  if (row.kind !== "decode" && row.kind !== "end_to_end") return null;
  if (!(row.sample_count > 0 && row.duration_ms > 0 && row.output_tokens > 0)) return null;
  const rate = row.output_tokens * 1000 / row.duration_ms;
  return Number.isFinite(rate) && rate > 0 ? rate : null;
}

function coverage(row) {
  if (!(row.total_requests > 0) || row.sample_count == null || row.sample_count > row.total_requests) {
    return row.sample_count > 0 ? whole.format(row.sample_count) + " / —" : copy("speed.unknown");
  }
  const samples = speedValue(row) == null ? 0 : row.sample_count;
  return whole.format(samples) + "/" + whole.format(row.total_requests) + " · " + pct.format(samples / row.total_requests);
}

export function GenerationSpeedCard({ from, to, device, profile, timeWindow, revision, fleetData = EMPTY }) {
  const [source, setSource] = useState("all");
  const [model, setModel] = useState("all");
  const [state, setState] = useState(null);
  const key = JSON.stringify([from, to, device, profile, timeWindow]);
  useEffect(() => {
    let current = true;
    getGenerationSpeed({
      from, to, device, profile, timeWindow,
      timeZone: getBrowserTimeZone(),
      tzOffsetMinutes: getBrowserTimeZoneOffsetMinutes(),
    }).then(payload => {
      if (current) setState({ key, rows: payload.rows || EMPTY, skipped: payload.skipped_files, undated: payload.undated_requests, localOnly: payload.local_samples_only });
    }).catch(() => {
      if (current) setState({ key, error: true, rows: EMPTY });
    });
    return () => { current = false; };
  }, [from, to, device, profile, timeWindow, key, revision]);

  const pending = state?.key !== key;
  const timing = pending ? EMPTY : state.rows;
  const rows = useMemo(() => speedRows(timing, fleetData), [timing, fleetData]);
  const sources = useMemo(() => [...new Set(rows.map(row => row.source))].sort(), [rows]);
  const sourceFilter = sources.includes(source) ? source : "all";
  const scoped = useMemo(() => sourceFilter === "all" ? rows : rows.filter(row => row.source === sourceFilter), [rows, sourceFilter]);
  const models = useMemo(() => [...new Set(scoped.map(row => row.model))].sort(), [scoped]);
  const modelFilter = models.includes(model) ? model : "all";
  const visible = modelFilter === "all" ? scoped : scoped.filter(row => row.model === modelFilter);
  return (
    <Card>
      <section aria-label={copy("speed.title")} data-testid="generation-speed">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-sm font-semibold">{copy("speed.title")}</h2>
          <div className="flex min-w-0 flex-wrap gap-2">
            <Select
              value={sourceFilter}
              onValueChange={value => { setSource(value); setModel("all"); }}
              ariaLabel={copy("speed.source")}
              options={[
                { value: "all", label: copy("usage.filter.source_all") },
                ...sources.map(value => ({ value, label: formatProviderDisplayName(value) })),
              ]}
              className="h-8 max-w-48 px-3 text-xs"
            />
            <SearchableSelect
              value={modelFilter}
              onChange={setModel}
              ariaLabel={copy("speed.model")}
              allLabel={copy("sessions.filter.model_all")}
              searchPlaceholder={copy("sessions.filter.model_search")}
              emptyLabel={copy("sessions.filter.model_empty")}
              options={models.map(value => ({ value, label: value }))}
              className="!h-8 min-w-0 max-w-52 px-3 text-xs"
            />
          </div>
        </div>
        <p className="mb-3 text-xs leading-5 text-oai-gray-600 dark:text-oai-gray-300">
          {copy("speed.method")}
          {visible.some(row => row.kind === "end_to_end") && " " + copy("speed.window")}
        </p>
        {pending ? <p role="status" className="text-sm">{copy("trend.zoom.loading")}</p>
          : state.error ? <p role="alert" className="text-sm">{copy("speed.error")}</p>
          : !visible.length ? <p className="text-sm">{copy("speed.empty")}</p>
          : (
            <div key={JSON.stringify([key, sourceFilter, modelFilter])} className="max-h-80 overflow-auto">
              <table className="w-full whitespace-nowrap text-left text-xs tabular-nums">
                <thead className="sticky top-0 bg-white text-oai-gray-600 dark:bg-oai-gray-900 dark:text-oai-gray-300">
                  <tr>
                    {["source", "model", "kind", "rate", "samples"].map((column, i) => (
                      <th key={column} className={"py-2 pr-3 font-medium " + (i > 2 ? "text-right" : "")}>
                        {copy("speed." + column)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {visible.map(row => {
                    const rate = speedValue(row);
                    const kind = rate == null ? "unknown" : row.kind;
                    return (
                      <tr key={JSON.stringify([row.source, row.model, row.kind])} className="border-t border-oai-gray-100 dark:border-oai-gray-800">
                        <td className="py-2 pr-3">{formatProviderDisplayName(row.source)}</td>
                        <td className="max-w-56 truncate py-2 pr-3" title={row.model}>{row.model}</td>
                        <td className="py-2 pr-3">{copy("speed." + kind)}</td>
                        <td className="py-2 pr-3 text-right font-medium" title={rate == null ? undefined : copy("speed.basis", {
                          tokens: whole.format(row.output_tokens), seconds: decimal.format(row.duration_ms / 1000),
                        })}>
                          {rate == null ? "—" : decimal.format(rate)}
                        </td>
                        <td className="py-2 pr-3 text-right">{coverage(row)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        {!pending && state.localOnly && <p className="mt-2 text-xs text-oai-gray-600 dark:text-oai-gray-300">{copy("speed.local_only")}</p>}
        {!pending && state.undated > 0 && <p className="mt-2 text-xs text-oai-gray-600 dark:text-oai-gray-300">{copy("speed.undated", { count: state.undated })}</p>}
        {!pending && state.skipped > 0 && <p className="mt-2 text-xs text-amber-700 dark:text-amber-300">{copy("speed.skipped", { count: state.skipped })}</p>}
      </section>
    </Card>
  );
}
