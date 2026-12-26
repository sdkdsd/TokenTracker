import React, { lazy, Suspense, useEffect } from "react";
import { NavLink, Route, Routes, useLocation } from "react-router-dom";
import { ChartNoAxesColumn, MessagesSquare, Settings } from "lucide-react";
import { CommandPalette } from "./ui/dashboard/components/CommandPalette.jsx";
import { ErrorBoundary } from "./components/ErrorBoundary.jsx";
import { useLocale } from "./hooks/useLocale.js";
import { copy } from "./lib/copy";
import { ThemeProvider } from "./ui/foundation/ThemeProvider.jsx";
import { ToastProvider } from "./ui/components/Toast.jsx";

const DashboardPage = lazy(() => import("./pages/DashboardPage.jsx").then(m => ({ default: m.DashboardPage })));
const SessionsPage = lazy(() => import("./pages/SessionsPage.jsx").then(m => ({ default: m.SessionsPage })));
const SettingsPage = lazy(() => import("./pages/SettingsPage.jsx").then(m => ({ default: m.SettingsPage })));
const pages = [
  ["/", "nav.usage", ChartNoAxesColumn],
  ["/sessions", "nav.sessions", MessagesSquare],
  ["/settings", "nav.settings", Settings],
];

export default function App() {
  const { resolvedLocale } = useLocale();
  const { pathname } = useLocation();
  const usage = pathname === "/dashboard";
  useEffect(() => {
    window.scrollTo(0, 0);
    const page = pages.find(([path]) => path === pathname) || pages[0];
    document.title = copy(page[1]) + " · Token Tracker";
  }, [pathname, resolvedLocale]);

  return (
    <ThemeProvider>
      <ToastProvider>
        <div className="min-h-screen bg-oai-gray-50/40 text-oai-black dark:bg-oai-gray-950 dark:text-white">
          <header className="border-b border-oai-gray-200 bg-white dark:border-oai-gray-800 dark:bg-oai-gray-900">
            <div className="mx-auto flex max-w-[1600px] items-center gap-4 px-4 py-3 sm:gap-8 sm:px-6">
              <div className="flex shrink-0 items-center gap-2 text-base font-semibold">
                <img src="/app-icon.png" width={28} height={28} className="rounded-md" alt="" />
                <span className="hidden sm:inline">{copy("shared.app_name")}</span>
              </div>
              <nav aria-label={copy("nav.nav_label")} className="flex items-center gap-1">
                {pages.map(([path, key, Icon]) => (
                  <NavLink key={path} to={path} end className={({ isActive }) =>
                    "inline-flex items-center gap-2 rounded-lg px-2 py-2 text-sm font-medium sm:px-3 " +
                    (isActive || (path === "/" && usage)
                      ? "bg-oai-gray-100 text-oai-black dark:bg-oai-gray-800 dark:text-white"
                      : "text-oai-gray-600 hover:bg-oai-gray-50 dark:text-oai-gray-300 dark:hover:bg-oai-gray-800")
                  }>
                    <Icon size={16} className="hidden sm:block" aria-hidden />{copy(key)}
                  </NavLink>
                ))}
              </nav>
              <CommandPalette pages={pages} />
            </div>
          </header>
          <div className="mx-auto flex max-w-[1600px] flex-col">
            <ErrorBoundary key={pathname}>
              <Suspense fallback={<div role="status" className="p-6 text-sm">{copy("trend.zoom.loading")}</div>}>
                <Routes>
                  <Route path="/" element={<DashboardPage />} />
                  <Route path="/dashboard" element={<DashboardPage />} />
                  <Route path="/sessions" element={<SessionsPage />} />
                  <Route path="/settings" element={<SettingsPage />} />
                  <Route path="*" element={<a className="p-6 underline" href="/">{copy("nav.usage")}</a>} />
                </Routes>
              </Suspense>
            </ErrorBoundary>
          </div>
        </div>
      </ToastProvider>
    </ThemeProvider>
  );
}
