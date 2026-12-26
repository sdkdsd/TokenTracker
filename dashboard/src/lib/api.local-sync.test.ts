import { afterEach, describe, expect, it, vi } from "vitest";
import { triggerLocalSync } from "./api";

import { clearLocalApiAuthToken } from "./local-api-auth";

describe("triggerLocalSync", () => {
  afterEach(() => {
    clearLocalApiAuthToken();
    vi.unstubAllGlobals();
  });

  it("requests an all-local background sync for local dashboard reloads", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(new Response('{"token":"local-token"}')).mockResolvedValue(new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    }));
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      triggerLocalSync({ auto: true, background: true, allLocalSources: true }),
    ).resolves.toEqual({ ok: true });
    expect(fetchMock).toHaveBeenCalledWith(
      "/functions/tokentracker-local-sync",
      expect.objectContaining({
        method: "POST",
        headers: expect.objectContaining({
          "Content-Type": "application/json",
          "x-tokentracker-local-auth": "local-token",
        }),
        body: JSON.stringify({ auto: true, background: true, allLocalSources: true }),
      }),
    );
  });

  it("keeps manual refresh as a full local sync", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(new Response('{"token":"local-token"}')).mockResolvedValue(new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    }));
    vi.stubGlobal("fetch", fetchMock);

    await triggerLocalSync();
    expect(fetchMock.mock.calls[1][1]?.body).toBe("{}");
  });

  it("refreshes a stale loopback token once after a service restart", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response('{"token":"old"}'))
      .mockResolvedValueOnce(new Response(null, { status: 401 }))
      .mockResolvedValueOnce(new Response('{"token":"new"}'))
      .mockResolvedValueOnce(new Response('{"ok":true}'));
    vi.stubGlobal("fetch", fetchMock);
    await expect(triggerLocalSync()).resolves.toEqual({ ok: true });
    expect(fetchMock.mock.calls[3][1]?.headers["x-tokentracker-local-auth"]).toBe("new");
  });

  it("does not replay a scan if its response was lost", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response('{"token":"old"}'))
      .mockRejectedValueOnce(new Error("network error"));
    vi.stubGlobal("fetch", fetchMock);
    await expect(triggerLocalSync()).rejects.toThrow("network error");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
