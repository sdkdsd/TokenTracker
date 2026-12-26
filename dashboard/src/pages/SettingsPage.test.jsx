import React from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import { SettingsPage } from "./SettingsPage";
import { clearLocalApiAuthToken } from "../lib/local-api-auth";
import { saveLocalUsageExport } from "../lib/native-bridge";
import { LocaleProvider } from "../ui/foundation/LocaleProvider";
import { ThemeProvider } from "../ui/foundation/ThemeProvider";
import { TokenFormatProvider } from "../ui/foundation/TokenFormatProvider";
import { CurrencyProvider } from "../ui/foundation/CurrencyProvider";

function renderSettings(section) {
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  return render(
    <LocaleProvider><TokenFormatProvider><CurrencyProvider><ThemeProvider>
      <MemoryRouter initialEntries={["/settings?section=" + section]}>
        <SettingsPage />
      </MemoryRouter>
    </ThemeProvider></CurrencyProvider></TokenFormatProvider></LocaleProvider>,
  );
}

describe("Windows local settings", () => {
  afterEach(() => {
    localStorage.clear();
    clearLocalApiAuthToken();
    vi.unstubAllGlobals();
    document.documentElement.classList.remove("dark");
  });

  it("applies theme and per-currency manual rates offline, leaving cached rates untouched", () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    localStorage.setItem("tokentracker-currency", "EUR");
    localStorage.setItem("tokentracker-exchange-rates", '{"EUR":0.97}');
    renderSettings("appearance");
    fireEvent.click(screen.getByRole("button", { name: "Dark" }));
    expect(localStorage.getItem("tokentracker-theme")).toBe("dark");
    expect(document.documentElement).toHaveClass("dark");
    const rate = screen.getByLabelText("EUR per USD");
    fireEvent.change(rate, { target: { value: "0.95" } });
    fireEvent.blur(rate);
    expect(localStorage.getItem("tokentracker-rate-EUR")).toBe("0.95");
    expect(localStorage.getItem("tokentracker-exchange-rates")).toBe('{"EUR":0.97}');
    expect(screen.queryByRole("button", { name: "Windows" })).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("sends only the additional scan roots with the local header and keeps drafts across tabs", async () => {
    const response = data => new Response(JSON.stringify(data));
    const fetch = vi.fn()
      .mockResolvedValueOnce(response({ token: "test-local" }))
      .mockResolvedValueOnce(response({ codex: ["D:\\example"], claude: [] }))
      .mockResolvedValueOnce(response({ codex: ["D:\\example"], claude: ["E:\\one", "E:\\two"] }));
    vi.stubGlobal("fetch", fetch);
    renderSettings("paths");
    await screen.findByDisplayValue("D:\\example");
    fireEvent.change(screen.getByLabelText("Claude Code"), { target: { value: " E:\\one \n\nE:\\two" } });
    fireEvent.click(screen.getByRole("button", { name: "Appearance" }));
    fireEvent.click(screen.getByRole("button", { name: "Scan paths" }));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText(/Saved. Refresh usage/)).toBeVisible();
    expect(fetch.mock.calls.map(([url]) => url)).toEqual(["/api/local-auth", "/api/scan-roots", "/api/scan-roots"]);
    expect(fetch.mock.calls[1][1]).toMatchObject({ method: "GET", headers: { "x-tokentracker-local-auth": "test-local" } });
    expect(fetch.mock.calls[2][1]).toMatchObject({ method: "POST", headers: { "x-tokentracker-local-auth": "test-local" } });
    expect(JSON.parse(fetch.mock.calls[2][1].body)).toEqual({ codex: ["D:\\example"], claude: ["E:\\one", "E:\\two"] });
  });

  it("uses the WebView2 API to request settings, change startup and quit", async () => {
    const postMessage = vi.fn();
    vi.stubGlobal("chrome", { webview: { postMessage } });
    renderSettings("native-app");
    const startup = screen.getByRole("switch", { name: "Launch at login" });
    expect(startup).toBeDisabled();
    act(() => window.dispatchEvent(new CustomEvent("native:settings", {
      detail: { launchAtLoginSupported: true, launchAtLogin: false, version: "1.0" },
    })));
    fireEvent.click(startup);
    await waitFor(() => expect(startup).toBeChecked());
    fireEvent.click(screen.getByRole("button", { name: "Quit Token Tracker" }));
    expect(postMessage.mock.calls.map(([payload]) => JSON.parse(payload))).toEqual(expect.arrayContaining([
      { type: "getSettings" },
      { type: "setSetting", key: "launchAtLogin", value: true },
      { type: "action", name: "quit" },
    ]));
  });

  it("accepts only the pending save acknowledgement and confines export names", async () => {
    const postMessage = vi.fn();
    vi.stubGlobal("chrome", { webview: { postMessage } });
    vi.stubGlobal("__TOKENTRACKER_LOCAL_EXPORT__", true);
    const filename = "tokentracker-local-synthetic.json";
    const options = { filename, format: "json", content: "{}" };
    await expect(saveLocalUsageExport({ ...options, filename: "../bad.json" })).rejects.toMatchObject({ code: "invalid_export" });
    expect(postMessage).not.toHaveBeenCalled();
    const pending = saveLocalUsageExport(options);
    const { requestId } = JSON.parse(postMessage.mock.calls[0][0]);
    const event = detail => window.dispatchEvent(new CustomEvent("tokentracker:local-export-result", { detail }));
    event({ requestId: "other", saved: false });
    event({ requestId, saved: true, filename: "tokentracker-local-synthetic-1.json" });
    await expect(pending).resolves.toEqual({ saved: true, filename: "tokentracker-local-synthetic-1.json" });
  });
});
