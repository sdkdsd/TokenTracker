import React from "react";
import { MemoryRouter } from "react-router-dom";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import App from "./App";
import { LocaleProvider } from "./ui/foundation/LocaleProvider";

vi.mock("./pages/DashboardPage.jsx", () => ({ DashboardPage: () => <main>Usage view</main> }));
vi.mock("./pages/SessionsPage.jsx", () => ({ SessionsPage: () => <main>Sessions view</main> }));
vi.mock("./pages/SettingsPage.jsx", () => ({ SettingsPage: () => <main>Settings view</main> }));

afterEach(() => vi.unstubAllGlobals());

it("restricts navigation and Ctrl+K search to the three local pages", async () => {
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  const { container } = render(<MemoryRouter><LocaleProvider><App /></LocaleProvider></MemoryRouter>);
  expect(await screen.findByText("Usage view")).toBeVisible();
  const navigation = screen.getByRole("navigation");
  expect(within(navigation).getAllByRole("link").map(a => a.getAttribute("href"))).toEqual(["/", "/sessions", "/settings"]);

  // jsdom has HTMLDialogElement, but lacks its native top-layer methods.
  const dialog = container.querySelector("dialog");
  dialog.showModal = () => { dialog.open = true; };
  dialog.close = () => { dialog.open = false; };
  fireEvent.keyDown(window, { key: "k", ctrlKey: true });
  const input = within(dialog).getByRole("combobox");
  expect(input).toHaveFocus();
  expect(within(dialog).getAllByRole("option")).toHaveLength(3);
  fireEvent.keyDown(input, { key: "ArrowDown" });
  fireEvent.keyDown(input, { key: "Enter" });
  expect(await screen.findByText("Sessions view")).toBeVisible();
  expect(dialog.open).toBe(false);
  fireEvent.keyDown(window, { key: "K", ctrlKey: true });
  fireEvent.change(input, { target: { value: "setti" } });
  expect(within(dialog).getAllByRole("option")).toHaveLength(1);
  fireEvent.keyDown(input, { key: "Enter" });
  expect(await screen.findByText("Settings view")).toBeVisible();
  fireEvent.keyDown(window, { key: "k", ctrlKey: true });
  fireEvent.keyDown(input, { key: "Escape" });
  expect(dialog.open).toBe(false);
  expect(fetch).not.toHaveBeenCalled();
});
