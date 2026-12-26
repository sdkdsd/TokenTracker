import React, { createContext, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  getCachedNativeSystemDark,
  isNativeWindowsApp,
  requestNativeSystemAppearance,
  subscribeNativeSystemAppearance,
} from "../../lib/native-bridge.js";

import { safeGetItem, safeSetItem } from "../../lib/safe-browser";

const THEME_STORAGE_KEY = "tokentracker-theme";
const APPEARANCE_KEY = "tokentracker-appearance";

/**
 * @typedef {"light" | "dark" | "system"} Theme
 * @typedef {{ appearance: "glass" | "classic", setAppearance: (value: "classic" | "glass") => void, theme: Theme, setTheme: (theme: Theme) => void, toggleTheme: () => void, resolvedTheme: "light" | "dark" }} ThemeContextValue
 */

/** @type {React.Context<ThemeContextValue | null>} */
export const ThemeContext = createContext(null);

/**
 * Get initial theme from localStorage or default to "system"
 * @returns {Theme}
 */
function getInitialTheme() {
  if (typeof window === "undefined") return "system";
  try {
    const stored = localStorage.getItem(THEME_STORAGE_KEY);
    if (stored === "light" || stored === "dark" || stored === "system") {
      return stored;
    }
  } catch {
    // Ignore localStorage errors (e.g., private mode)
  }
  return "system";
}

/**
 * Get system preferred theme
 * @returns {"light" | "dark"}
 */
function getSystemTheme() {
  if (typeof window === "undefined") return "light";
  return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

/**
 * Apply theme class to document element
 * @param {"light" | "dark"} resolvedTheme
 */
function applyThemeToDOM(resolvedTheme) {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  if (resolvedTheme === "dark") {
    root.classList.add("dark");
  } else {
    root.classList.remove("dark");
  }
}

/**
 * ThemeProvider - Manages theme state and syncs with DOM/localStorage
 * @param {{ children: React.ReactNode }} props
 */
export function ThemeProvider({ children }) {
  const [theme, setThemeState] = useState(getInitialTheme);
  // Retain the local edition's classic default. Use the upstream preference
  // when present, including after a Windows WebView2 profile migration.
  const [appearance, applyAppearance] = useState(() =>
    safeGetItem(APPEARANCE_KEY) === "glass" ? "glass" : "classic");
  const setAppearance = useCallback(value => {
    const next = value === "glass" ? "glass" : "classic";
    applyAppearance(next);
    safeSetItem(APPEARANCE_KEY, next);
  }, []);
  useLayoutEffect(() => {
    document.documentElement.dataset.appearance = appearance;
  }, [appearance]);
  const [resolvedTheme, setResolvedTheme] = useState(() => {
    if (theme !== "system") return theme;
    if (isNativeWindowsApp()) {
      // 优先用原生缓存（模块加载时已挂上 always-on listener）
      const cached = getCachedNativeSystemDark();
      if (typeof cached === "boolean") return cached ? "dark" : "light";
    }
    return getSystemTheme();
  });

  const themeRef = useRef(theme);
  useEffect(() => {
    themeRef.current = theme;
  }, [theme]);

  // Apply theme to DOM whenever resolvedTheme changes
  useEffect(() => {
    applyThemeToDOM(resolvedTheme);
  }, [resolvedTheme]);

  // theme 切换时先同步 resolved（避免 native push 还没到时停留在旧值一帧）
  useLayoutEffect(() => {
    if (theme === "system") {
      if (isNativeWindowsApp()) {
        // 用模块级缓存立即得到当前系统外观；缓存空时再用 matchMedia 兜底
        const cached = getCachedNativeSystemDark();
        if (typeof cached === "boolean") {
          setResolvedTheme(cached ? "dark" : "light");
        } else {
          setResolvedTheme(getSystemTheme());
        }
        // 主动请求一次最新值以刷新缓存
        requestNativeSystemAppearance();
        return;
      }
      setResolvedTheme(getSystemTheme());
    } else {
      setResolvedTheme(theme);
    }
  }, [theme]);

  // 始终订阅原生 system appearance（不依赖 theme），缓存随时更新；只有处于 system 模式时才反映到 React state
  useEffect(() => {
    if (!isNativeWindowsApp()) return;
    const unsubscribe = subscribeNativeSystemAppearance((isDark) => {
      if (themeRef.current === "system") {
        setResolvedTheme(isDark ? "dark" : "light");
      } else {
        // Pinned theme: a native push may still have written the `.dark` class
        // directly. resolvedTheme does not change, so the applyThemeToDOM
        // effect will not re-run — re-assert the pinned theme explicitly.
        applyThemeToDOM(themeRef.current);
      }
    });
    return unsubscribe;
  }, []);

  useEffect(() => {
    if (typeof window === "undefined") return;
    if (theme !== "system") return;
    if (isNativeWindowsApp()) return;

    const mediaQuery = window.matchMedia("(prefers-color-scheme: dark)");

    const handleChange = (e) => {
      const newResolved = e.matches ? "dark" : "light";
      setResolvedTheme(newResolved);
    };

    // Modern API
    if (mediaQuery.addEventListener) {
      mediaQuery.addEventListener("change", handleChange);
      return () => mediaQuery.removeEventListener("change", handleChange);
    }
    // Legacy API (older Safari)
    mediaQuery.addListener(handleChange);
    return () => mediaQuery.removeListener(handleChange);
  }, [theme]);

  const setTheme = useCallback((newTheme) => {
    setThemeState(newTheme);
    safeSetItem(THEME_STORAGE_KEY, newTheme);
  }, []);

  const toggleTheme = useCallback(() => {
    setTheme(resolvedTheme === "dark" ? "light" : "dark");
  }, [resolvedTheme, setTheme]);

  const contextValue = useMemo(
    () => ({
      theme,
      setTheme,
      toggleTheme,
      resolvedTheme,
      appearance,
      setAppearance,
    }),
    [theme, setTheme, toggleTheme, resolvedTheme, appearance, setAppearance]
  );

  return (
    <ThemeContext.Provider value={contextValue}>
      {children}
    </ThemeContext.Provider>
  );
}
