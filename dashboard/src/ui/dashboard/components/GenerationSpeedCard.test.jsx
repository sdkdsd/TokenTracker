import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GenerationSpeedCard } from "./GenerationSpeedCard";

const dates = { from: "2026-12-02", to: "2026-12-16" };
const decode = { source: "codex", model: "test-model", kind: "decode",
  sample_count: 2, total_requests: 4, duration_ms: 4000, output_tokens: 60,
  input_tokens: 9000, cached_input_tokens: 8000 };
const samples = {
  rows: [
    decode,
    { ...decode, kind: "end_to_end", sample_count: 1, output_tokens: 240 },
    { ...decode, model: "missing-time", duration_ms: 0, sample_count: 0 },
    { ...decode, model: "other-tool", source: "opencode", total_requests: null },
  ],
  undated_requests: 3, skipped_files: 2, local_samples_only: true,
};
const response = data => new Response(JSON.stringify(data), { headers: { "Content-Type": "application/json" } });

describe("GenerationSpeedCard", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("keeps weighted generation separate from wall time and preserves unknown usage-only tools", async () => {
    const get = vi.fn().mockResolvedValue(response(samples));
    vi.stubGlobal("fetch", get);
    render(<GenerationSpeedCard {...dates} device="local:device-a" fleetData={[
      { source: "codex", models: [{ id: "test-model", name: "Test Model" }] },
      { source: "cline", models: [{ id: "usage-only", name: "usage-only" }] },
    ]} />);
    const table = await screen.findByRole("table");
    const url = new URL(get.mock.calls[0][0]);
    expect(url.origin).toBe(location.origin);
    expect(url.pathname).toBe("/functions/tokentracker-generation-speed");
    expect(Object.fromEntries(url.searchParams)).toMatchObject({ ...dates, device_id: "local:device-a" });
    expect(within(table).getAllByRole("row")).toHaveLength(6);
    const generation = within(screen.getByText("Generation only", { selector: "tbody tr:first-child td" }).closest("tr"));
    expect(generation.getByText("2/4 · 50%")).toBeVisible();
    expect(generation.getByText("15")).toHaveAttribute("title", "60 output tokens in 4 s");
    const estimate = within(screen.getByText("End-to-end estimate").closest("tr"));
    expect(estimate.getByText("1/4 · 25%")).toBeVisible();
    expect(estimate.getByText("60")).toBeVisible();
    expect(screen.getByText("missing-time").closest("tr")).toHaveTextContent("Unknown—0/4 · 0%");
    expect(screen.getByText("usage-only").closest("tr")).toHaveTextContent("Unknown—Unknown");
    expect(screen.getByText("other-tool").closest("tr")).toHaveTextContent("2 / —");
    expect(screen.getByText(/3 requests in the local history/)).toBeVisible();
    expect(screen.getByText(/2 files could not be read/)).toBeVisible();
    expect(screen.getByText(/Imported snapshots contain totals only/)).toBeVisible();
  });

  it("filters by source and model without losing either timing kind", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response(samples)));
    render(<GenerationSpeedCard {...dates} />);
    await screen.findByRole("table");
    await userEvent.click(screen.getByRole("combobox", { name: "Source" }));
    await userEvent.click(await screen.findByRole("option", { name: /codex/i }));
    expect(within(screen.getByRole("table")).queryByText("other-tool")).toBeNull();
    fireEvent.click(screen.getByLabelText("Model"));
    fireEvent.click(await screen.findByRole("option", { name: "test-model" }));
    const filtered = screen.getByRole("table");
    expect(within(filtered).queryByText("missing-time")).toBeNull();
    expect(within(filtered).getAllByText("test-model")).toHaveLength(2);
  });

  it("drops stale responses after a date change and retries on refresh", async () => {
    const delayed = Promise.withResolvers();
    const get = vi.fn().mockReturnValueOnce(delayed.promise)
      .mockResolvedValueOnce(new Response("", { status: 500 }))
      .mockResolvedValueOnce(response({ rows: [{ ...decode, model: "new" }] }));
    vi.stubGlobal("fetch", get);
    const { rerender } = render(<GenerationSpeedCard {...dates} />);
    const nextDates = { ...dates, to: "2026-12-25" };
    rerender(<GenerationSpeedCard {...nextDates} />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not load timing data");
    rerender(<GenerationSpeedCard {...nextDates} revision={1} />);
    expect(await screen.findByText("new")).toBeVisible();
    await act(async () => delayed.resolve(response(samples)));
    expect(screen.queryByText("other-tool")).toBeNull();
    expect(new URL(get.mock.calls[2][0]).searchParams.get("to")).toBe(nextDates.to);
  });
});
