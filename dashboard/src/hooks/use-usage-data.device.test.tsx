import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getUsageDaily, getUsageSummary } from "../lib/api";
import { useUsageData } from "./use-usage-data";

vi.mock("../lib/api", () => ({
  getUsageDaily: vi.fn(async () => ({ from: "2026-06-01", to: "2026-06-30", data: [] })),
  getUsageSummary: vi.fn(async () => ({ totals: { total_tokens: 0 }, rolling: null })),
}));

describe("useUsageData device scope", () => {
  beforeEach(() => {
    vi.mocked(getUsageDaily).mockClear();
    vi.mocked(getUsageSummary).mockClear();
    try { window.localStorage.clear(); } catch { /* ignore */ }
  });

  it("keeps only known sync warnings in memory and clears them after a clean refresh", async () => {
    vi.mocked(getUsageSummary).mockResolvedValueOnce({
      totals: { total_tokens: 17 },
      sync_warnings: ["qoder_unreadable", "cursor_export_failed", "qoder_unreadable", "/fixture/private"],
    });
    const { result } = renderHook(() => useUsageData({
      baseUrl: "http://127.0.0.1", from: "2026-06-01", to: "2026-06-30",
      includeDaily: false, cacheKey: "warning", timeZone: "UTC",
    }));
    await waitFor(() => expect(result.current.syncWarnings).toEqual(["qoder_unreadable", "cursor_export_failed"]));
    expect(result.current.summary.total_tokens).toBe(17);
    expect(JSON.stringify(window.localStorage)).not.toMatch(/qoder_unreadable|cursor_export_failed|fixture/);
    await act(async () => { await result.current.refresh(); });
    expect(result.current.syncWarnings).toEqual([]);
  });

  it("forwards deviceId to the local daily fetcher", async () => {
    renderHook(() =>
      useUsageData({
        baseUrl: "http://127.0.0.1",
        from: "2026-06-01",
        to: "2026-06-30",
        includeDaily: true,
        cacheKey: "u1",
        timeZone: "UTC",
        deviceId: "dev-7",
      }),
    );
    await waitFor(() => expect(getUsageDaily).toHaveBeenCalled());
    expect(vi.mocked(getUsageDaily).mock.calls[0][0]).toMatchObject({ device: "dev-7" });
  });

  it("skips the local summary request for a daily-only consumer", async () => {
    renderHook(() =>
      useUsageData({
        baseUrl: "http://127.0.0.1",
        from: "2026-06-01",
        to: "2026-06-30",
        includeDaily: true,
        includeSummary: false,
        cacheKey: "daily-only",
        timeZone: "UTC",
      }),
    );

    await waitFor(() => expect(getUsageDaily).toHaveBeenCalled());
    expect(getUsageSummary).not.toHaveBeenCalled();
  });

  it("writes a device-scoped cache key (no collision with all-devices)", async () => {
    renderHook(() =>
      useUsageData({
        baseUrl: "http://127.0.0.1",
        from: "2026-06-01", to: "2026-06-30", includeDaily: false,
        cacheKey: "u1", timeZone: "UTC",
          deviceId: "dev-7",
      }),
    );
    await waitFor(() => expect(getUsageSummary).toHaveBeenCalled());
    const keys = Object.keys(window.localStorage);
    expect(keys.some((k) => k.includes("dev-7"))).toBe(true);
  });

  it("does not let a slower previous range overwrite the current summary", async () => {
    let resolveMonth: (value: any) => void = () => {};
    let resolveDay: (value: any) => void = () => {};
    vi.mocked(getUsageSummary).mockImplementation(({ from }: any) =>
      new Promise((resolve) => {
        if (from === "2026-06-01") resolveMonth = resolve;
        else resolveDay = resolve;
      }),
    );

    const { result, rerender } = renderHook(
      ({ from, to }) =>
        useUsageData({
          baseUrl: "http://127.0.0.1",
          from,
          to,
          includeDaily: false,
          cacheKey: "range-race",
          timeZone: "UTC",
        }),
      { initialProps: { from: "2026-06-01", to: "2026-06-30" } },
    );

    await waitFor(() => expect(getUsageSummary).toHaveBeenCalledTimes(1));
    rerender({ from: "2026-06-30", to: "2026-06-30" });
    expect(result.current.summary).toBeNull();
    await waitFor(() => expect(getUsageSummary).toHaveBeenCalledTimes(2));

    await act(async () => resolveDay({ totals: { total_tokens: 100 }, rolling: null }));
    await waitFor(() => expect(result.current.summary?.total_tokens).toBe(100));

    await act(async () => resolveMonth({ totals: { total_tokens: 9_999 }, rolling: null }));
    expect(result.current.summary?.total_tokens).toBe(100);
    expect(result.current.loading).toBe(false);
  });
});
