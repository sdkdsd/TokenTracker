import { describe, expect, it, vi } from "vitest";
import { safeSetItem } from "./safe-browser";

describe("local dashboard storage", () => {
  it("retries preferences after evicting only generated responses on a storage quota error", () => {
    const store = new Map(["tokentracker.usage.r1", "tokentracker.trend-cache-index", "tokentracker.heatmap.old",
      "tokentracker.modelBreakdown.dev", "tokentracker.dashboard.leftCardOrder.v1", "tokentracker-theme", "other"
    ].map(name => [name, "kept"]));
    const storage = {
      get length() { return store.size; },
      key: (i: number) => Array.from(store.keys())[i],
      setItem: vi.fn((key: string, value: string) => store.set(key, value))
        .mockImplementationOnce(() => { throw new DOMException("synthetic", "QuotaExceededError"); }),
      removeItem: (key: string) => store.delete(key),
    };
    expect(safeSetItem("tokentracker-appearance", "glass", { storage })).toBe(true);
    expect([...store.keys()]).toEqual(["tokentracker.dashboard.leftCardOrder.v1", "tokentracker-theme",
      "other", "tokentracker-appearance"]);
    expect(store.get("tokentracker-appearance")).toBe("glass");
    expect(storage.setItem).toHaveBeenCalledTimes(2);
  });

  it("does not remove anything after a permission failure", () => {
    const storage = {
      length: 1, key: () => "tokentracker.usage.r1", removeItem: vi.fn(),
      setItem: () => { throw new DOMException("synthetic", "SecurityError"); },
    };
    expect(safeSetItem("tokentracker-theme", "dark", { storage })).toBe(false);
    expect(storage.removeItem).not.toHaveBeenCalled();
  });
});
