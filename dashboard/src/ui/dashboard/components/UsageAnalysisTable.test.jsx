import React from "react";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { setCopyLocale, copy } from "../../../lib/copy";
import { getGenerationSpeed } from "../../../lib/api";
import { EN_LOCALE } from "../../../lib/locale";
import { DateRangePanel } from "../../components/DatePicker.jsx";
import { pickTime } from "../../../test/date-picker.js";
import { downloadBlobAsFile } from "../../share/capture-share-card";
import { UsageAnalysisTable } from "./UsageAnalysisTable.jsx";

vi.mock("../../share/capture-share-card", () => ({ downloadBlobAsFile: vi.fn() }));
vi.mock("../../../lib/api", () => ({ getGenerationSpeed: vi.fn() }));
beforeEach(() => { setCopyLocale(EN_LOCALE); vi.resetAllMocks(); vi.mocked(downloadBlobAsFile).mockReturnValue(true); });

const range = { from: "2026-12-14", to: "2026-12-14" };
const timeWindow = "2026-12-14T09:00/2026-12-14T11:00";
const click = key => fireEvent.click(screen.getByRole("button", { name: copy(key) }));

it("uses the old apply contract unless half-hour filtering is explicitly selected", async () => {
  const onApply = vi.fn();
  const picker = (allowTimes) => <DateRangePanel {...range} allowTimes={allowTimes} onApply={onApply} />;
  const { rerender } = render(picker(false));
  expect(screen.queryByRole("combobox")).toBeNull();
  click("shared.action.apply");
  expect(onApply).toHaveBeenCalledWith(range.from, range.to);
  rerender(picker(true));
  const set = (key, value) => pickTime(copy(key), value);
  await set("usage.time.start", "09:00");
  await set("usage.time.end", "09:00");
  expect(screen.getByRole("button", { name: copy("shared.action.apply") })).toBeDisabled();
  await set("usage.time.end", "11:00");
  click("shared.action.apply");
  expect(onApply).toHaveBeenLastCalledWith(range.from, range.to, { start: "09:00", end: "11:00" });
  await set("usage.time.start", "00:00");
  await set("usage.time.end", "24:00");
  click("shared.action.apply");
  expect(onApply).toHaveBeenLastCalledWith(range.from, range.to);
});

const fleet = [
  { source: "claude", usage: 400, cacheHitRate: 60, usd: 1.25, models: [
    { name: "Alpha", usage: 400, tokens: { input: 80, output: 200, cached: 120 }, cost: 1.25 },
  ] },
  { source: "codex", usage: 500, cacheHitRate: 30, usd: 0, models: [
    { name: "vendor/alpha", usage: 420, tokens: { input: 120, output: 200, cached: 50, cacheCreate: 50 },
      pricing: { status: "unpriced" }, cost: 0 },
    { name: '=HYPERLINK("x")', usage: 80, tokens: { input: 80 }, pricing: { status: "unpriced" }, cost: 0 },
  ] },
];

it("pools timed requests by canonical model, preserves partial cost, and exports the selected columns safely", async () => {
  vi.mocked(getGenerationSpeed).mockResolvedValue({ rows: [
    { source: "claude", model: "Alpha", kind: "end_to_end", sample_count: 1, total_requests: 3, output_tokens: 400, duration_ms: 5000 },
    { source: "codex", model: "vendor/Alpha", kind: "end_to_end", sample_count: 1, total_requests: 2, output_tokens: 600, duration_ms: 15000 },
  ] });
  render(<UsageAnalysisTable fleet={fleet} query={{ ...range, timeWindow }} canTime />);
  expect(getGenerationSpeed).not.toHaveBeenCalled();
  click("usage.analysis.model");
  await screen.findByText(copy("usage.analysis.tps", { value: "50.0" }));
  expect(getGenerationSpeed).toHaveBeenCalledWith(expect.objectContaining({ ...range, timeWindow }));
  const row = screen.getByText("Alpha").closest("tr");
  expect(within(row).getByText("40%")).toBeInTheDocument();
  expect(within(row).getByText(/≥.*1\.25/)).toBeInTheDocument();
  expect(screen.getByText(copy("usage.analysis.no_sample"))).toBeInTheDocument();
  click("usage.analysis.csv");
  const preview = screen.getByRole("textbox");
  expect(preview.value).toContain("Alpha,820,400,40%,50,≥ 1.25");
  expect(preview.value).toContain(`"'=HYPERLINK(""x"")"`);
  fireEvent.click(screen.getByLabelText(copy("usage.analysis.cache_toggle")));
  expect(preview.value).not.toContain("40%");
  click("share.modal.action.download");
  const [file, name] = downloadBlobAsFile.mock.calls[0];
  expect(name).toBe("tokentracker-2026-12-14-2026-12-14.csv");
  expect(file.type).toMatch(/^text\/csv/);
  const read = new FileReader();
  const text = new Promise(resolve => { read.onload = () => resolve(read.result); });
  read.readAsText(file);
  expect((await text).replace(/\r\n/g, "\n")).toBe(preview.value);
  expect(preview.value).toContain("2/5");
});

it("skips timing when unavailable and clears old results when the range changes", async () => {
  const pending = [];
  vi.mocked(getGenerationSpeed).mockImplementation(() => new Promise(resolve => pending.push(resolve)));
  const view = (canTime, timeWindow) => <UsageAnalysisTable fleet={fleet} query={{ ...range, timeWindow }} canTime={canTime} />;
  const { rerender } = render(view(false, ""));
  click("usage.analysis.model");
  expect(getGenerationSpeed).not.toHaveBeenCalled();
  rerender(view(true, ""));
  rerender(view(true, timeWindow));
  expect(pending).toHaveLength(2);
  pending[1]({ rows: [] });
  pending[0]({ rows: [{ model: "alpha", kind: "end_to_end", sample_count: 1, output_tokens: 500, duration_ms: 1000 }] });
  await waitFor(() => expect(screen.getAllByText(copy("usage.analysis.no_sample"))).toHaveLength(2));
  expect(screen.queryByText(/500.0 tok/)).toBeNull();
});

it("shows decode and elapsed estimates separately and never counts their common denominator twice", async () => {
  const base = { model: "Alpha", source: "codex", sample_count: 1, total_requests: 4 };
  vi.mocked(getGenerationSpeed).mockResolvedValue({ rows: [
    { ...base, kind: "end_to_end", output_tokens: 400, duration_ms: 8000 },
    { ...base, kind: "decode", output_tokens: 300, duration_ms: 2000 },
    { ...base, kind: "unknown", output_tokens: 1000, duration_ms: 1000 },
  ] });
  render(<UsageAnalysisTable fleet={fleet} query={{ ...range, profile: "claude@work", device: "local:id" }} canTime />);
  click("usage.analysis.model");
  await screen.findByText(copy("usage.analysis.tps", { value: "50.0" }));
  expect(screen.getByText(copy("usage.analysis.tps", { value: "150.0" }))).toBeInTheDocument();
  expect(screen.getAllByText("1/4")).toHaveLength(2);
  expect(getGenerationSpeed).toHaveBeenCalledWith(expect.objectContaining({ profile: "claude@work", device: "local:id" }));
});

it("retains Doubao counter precision in tool and model exports", () => {
  const rows = [{
    source: "doubao", usage: 120, usd: 0, usagePrecision: "mixed",
    models: [{ name: "doubao-seed", usage: 120, usagePrecision: "estimated", tokens: { output: 120 } }],
  }];
  render(<UsageAnalysisTable fleet={rows} query={range} canTime={false} />);
  expect(screen.getByText(copy("usage.precision.mixed"))).toBeVisible();
  click("usage.analysis.csv");
  expect(screen.getByRole("textbox").value).toContain(copy("usage.precision.mixed"));
  click("usage.analysis.model");
  expect(screen.getByRole("textbox").value).toContain(copy("usage.precision.estimated"));
});

it("gives a manual fallback if the browser cannot start a CSV download", () => {
  vi.mocked(downloadBlobAsFile).mockReturnValue(false);
  render(<UsageAnalysisTable fleet={fleet} query={range} canTime={false} />);
  click("usage.analysis.csv");
  click("share.modal.action.download");
  expect(screen.getByRole("alert")).toHaveTextContent(copy("usage.analysis.export_failed"));
  expect(screen.getByRole("textbox").value).toContain("Claude");
});
