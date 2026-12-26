import React from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import { SettingsPage } from "./SettingsPage";
import { clearLocalApiAuthToken } from "../lib/local-api-auth";
import { saveLocalUsageExport } from "../lib/native-bridge";
import { setCopyLocale } from "../lib/copy";
import { EN_LOCALE, getInitialLocalePreference } from "../lib/locale";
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
    setCopyLocale(EN_LOCALE);
    clearLocalApiAuthToken();
    vi.unstubAllGlobals();
    document.documentElement.classList.remove("dark");
    delete document.documentElement.dataset.appearance;
  });

  it("keeps classic controls by default and restores the selected appearance without changing the theme", () => {
    localStorage.setItem("tokentracker-theme", "dark");
    const first = renderSettings("appearance");
    expect(document.documentElement.dataset.appearance).toBe("classic");
    fireEvent.click(screen.getByRole("switch", { name: "Liquid Glass" }));
    expect(localStorage.getItem("tokentracker-appearance")).toBe("glass");
    first.unmount();
    renderSettings("appearance");
    expect(document.documentElement.dataset.appearance).toBe("glass");
    expect(document.documentElement).toHaveClass("dark");
    fireEvent.click(screen.getByRole("switch", { name: "Liquid Glass" }));
    expect(localStorage.getItem("tokentracker-appearance")).toBe("classic");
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

  it("selects French from the language menu and restores it on reopening settings", async () => {
    const { unmount } = renderSettings("appearance");
    fireEvent.click(screen.getByRole("combobox", { name: "Language" }));
    const french = await screen.findByRole("option", { name: "French" });
    fireEvent.pointerDown(french, { pointerType: "mouse" });
    fireEvent.click(french);
    expect(getInitialLocalePreference()).toBe("fr");
    expect(document.documentElement.lang).toBe("fr");
    expect(screen.getByRole("combobox", { name: "Langue" })).toHaveTextContent("Français");
    unmount();
    renderSettings("appearance");
    expect(screen.getByRole("combobox", { name: "Langue" })).toHaveTextContent("Français");
  });

  it("chooses the opening period and keeps it across remounts", () => {
    const { unmount } = renderSettings("appearance");
    expect(screen.getByRole("button", { name: "Month" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(screen.getByRole("button", { name: "Week" }));
    expect(localStorage.getItem("tt.overviewPeriod")).toBe("week");
    unmount();
    renderSettings("appearance");
    expect(screen.getByRole("button", { name: "Week" })).toHaveAttribute("aria-pressed", "true");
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

  it("preserves Claude profiles and submits the split flag when toggled", async () => {
    const paths = { codex: [], claude: ["~/work"] };
    const data = claude => new Response(JSON.stringify({ ...paths, splitScanRoots: { claude } }));
    const fetch = vi.fn()
      .mockResolvedValueOnce(new Response('{"token":"local-only"}'))
      .mockResolvedValueOnce(data(true)).mockResolvedValueOnce(data(false));
    vi.stubGlobal("fetch", fetch);
    renderSettings("paths");
    await screen.findByDisplayValue("~/work");
    const split = screen.getByRole("switch", { name: "Separate Claude Code profiles" });
    expect(split).toBeChecked();
    fireEvent.click(split);
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await screen.findByText(/Saved. Refresh usage/);
    expect(split).not.toBeChecked();
    expect(JSON.parse(fetch.mock.calls[2][1].body)).toEqual({ ...paths, splitScanRoots: { claude: false } });
  });

  it("keeps optional usage sources off until explicitly saved to the local API", async () => {
    const response = (doubao, ollama) => new Response(JSON.stringify({ doubao, ollama, ignored: true }));
    const fetch = vi.fn()
      .mockResolvedValueOnce(new Response('{"token":"local-only"}'))
      .mockResolvedValueOnce(response(false, false)).mockResolvedValueOnce(response(true, false));
    vi.stubGlobal("fetch", fetch);
    renderSettings("local-models");
    const doubao = screen.getByRole("switch", { name: "Doubao sessions and usage" });
    const ollama = screen.getByRole("switch", { name: "Record Ollama usage" });
    await waitFor(() => expect(doubao).toBeEnabled());
    expect(doubao).not.toBeChecked();
    expect(ollama).not.toBeChecked();
    fireEvent.click(doubao);
    fireEvent.click(ollama);
    fireEvent.click(ollama);
    expect(fetch).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await screen.findByText(/Saved. Refresh to scan Doubao/);
    expect(fetch.mock.calls[2]).toEqual(["/api/local-models", expect.objectContaining({
      body: JSON.stringify({ doubao: true, ollama: false }),
      method: "POST",
      headers: expect.objectContaining({ "x-tokentracker-local-auth": "local-only" }),
    })]);
  });

  it("disables optional sources if their configuration cannot be read safely", async () => {
    vi.stubGlobal("fetch", vi.fn()
      .mockResolvedValueOnce(new Response('{"token":"local-only"}'))
      .mockResolvedValueOnce(new Response('{"doubao":true}')));
    renderSettings("local-models");
    await screen.findByText(/Could not read or save/);
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
    expect(screen.getByRole("switch", { name: "Doubao sessions and usage" })).toBeDisabled();
  });

  it("uses the WebView2 API to request settings, change startup and quit", async () => {
    const postMessage = vi.fn();
    vi.stubGlobal("chrome", { webview: { postMessage } });
    renderSettings("native-app");
    const startup = screen.getByRole("switch", { name: "Launch at login" });
    expect(startup).toBeDisabled();
    expect(screen.queryByRole("switch", { name: "Quit when closing the dashboard" })).toBeNull();
    act(() => window.dispatchEvent(new CustomEvent("native:settings", {
      detail: { launchAtLoginSupported: true, launchAtLogin: false, version: "1.0",
        launchSilentlySupported: true, launchSilently: true, quitOnCloseSupported: true, quitOnClose: false },
    })));
    const silent = screen.getByRole("switch", { name: "Start in the tray" });
    const quit = screen.getByRole("switch", { name: "Quit when closing the dashboard" });
    expect(silent).toBeChecked();
    expect(quit).not.toBeChecked();
    fireEvent.click(silent);
    fireEvent.click(quit);
    expect(silent).not.toBeChecked();
    expect(quit).toBeChecked();
    fireEvent.click(startup);
    await waitFor(() => expect(startup).toBeChecked());
    fireEvent.click(screen.getByRole("button", { name: "Quit Token Tracker" }));
    expect(postMessage.mock.calls.map(([payload]) => JSON.parse(payload))).toEqual(expect.arrayContaining([
      { type: "getSettings" },
      { type: "setSetting", key: "launchAtLogin", value: true },
      { type: "setSetting", key: "launchSilently", value: false },
      { type: "setSetting", key: "quitOnClose", value: true },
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
