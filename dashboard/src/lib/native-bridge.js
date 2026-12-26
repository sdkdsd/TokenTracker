// Module-level cache for native system appearance.
// An always-on listener (installed at module load) keeps this fresh,
// so React components don't depend on lifecycle ordering to receive
// `native:systemAppearanceChanged` events.
let nativeSystemDark = null; // null = unknown, true/false = native push received
const nativeSystemListeners = new Set();

if (typeof window !== "undefined") {
  window.addEventListener("native:systemAppearanceChanged", (event) => {
    const d = event?.detail?.isDark;
    if (typeof d !== "boolean") return;
    nativeSystemDark = d;
    // Defensive: also write .dark directly so the page reflects the change
    // even before React re-renders — but only when the dashboard follows the
    // system. When the user pinned light/dark, the push merely refreshes the
    // cache; writing the class here would hijack the pinned theme and React
    // would never revert it (resolvedTheme does not change).
    try {
      const theme = localStorage.getItem("tokentracker-theme") || "system";
      if (theme === "system") {
        const root = document.documentElement;
        if (d) root.classList.add("dark");
        else root.classList.remove("dark");
      }
    } catch { /* ignore */ }
    nativeSystemListeners.forEach((cb) => {
      try { cb(d); } catch { /* ignore listener errors */ }
    });
  });
}

/** Latest system appearance pushed by native, or null if none yet. */
export function getCachedNativeSystemDark() {
  return nativeSystemDark;
}

/** Subscribe to native system appearance changes. Returns unsubscribe fn. */
export function subscribeNativeSystemAppearance(callback) {
  nativeSystemListeners.add(callback);
  return () => nativeSystemListeners.delete(callback);
}

export function isNativeWindowsApp() {
  return typeof window !== "undefined" && typeof window.chrome?.webview?.postMessage === "function";
}

export const isNativeApp = isNativeWindowsApp;
export const isBridgeAvailable = isNativeWindowsApp;

function post(message) {
  if (!isNativeWindowsApp()) return false;
  try {
    window.chrome.webview.postMessage(JSON.stringify(message));
    return true;
  } catch {
    return false;
  }
}

const LOCAL_EXPORT_EVENT = "tokentracker:local-export-result";
const LOCAL_EXPORT_MAX_BYTES = 5 * 1024 * 1024;

function localExportError(code) {
  const error = new Error(code);
  error.code = code;
  return error;
}

/** Native saves acknowledge the actual write. Browser callers use their Blob fallback. */
export function saveLocalUsageExport({ filename, content, format, signal }) {
  if (!isNativeWindowsApp()) return Promise.resolve(null);
  if (signal?.aborted) return Promise.reject(new DOMException("Aborted", "AbortError"));
  if (format !== "json" || typeof filename !== "string"
    || !/^tokentracker-local-[A-Za-z0-9][A-Za-z0-9_-]{0,150}\.json$/.test(filename)
    || typeof content !== "string" || !content || content.includes("\0")
    || new TextEncoder().encode(content).byteLength > LOCAL_EXPORT_MAX_BYTES) {
    return Promise.reject(localExportError("invalid_export"));
  }
  if (window.__TOKENTRACKER_LOCAL_EXPORT__ !== true) {
    return Promise.reject(localExportError("unsupported"));
  }
  const requestId = crypto.randomUUID();
  const stem = filename.slice(0, -(format.length + 1));
  const payload = { type: "saveLocalUsageExport", requestId, filename, content, format };
  return new Promise((resolve, reject) => {
    let settled = false;
    let timer;
    const finish = (error, result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      window.removeEventListener(LOCAL_EXPORT_EVENT, receive);
      signal?.removeEventListener("abort", abort);
      if (error) reject(error);
      else resolve(result);
    };
    const abort = () => finish(new DOMException("Aborted", "AbortError"));
    const acknowledge = (detail) => {
      if (!detail || detail.requestId !== requestId) return;
      const savedName = detail.filename;
      const collisionName = typeof savedName === "string" && savedName.startsWith(`${stem}-`)
        && /^-[1-9]\d{0,2}\.(csv|json)$/.test(savedName.slice(stem.length)) && savedName.endsWith(`.${format}`);
      if (detail.saved === true && (savedName === filename || collisionName)) {
        finish(null, { saved: true, filename: detail.filename });
      } else {
        const code = ["invalid_export", "forbidden_source", "save_failed", "unsupported"]
          .includes(detail.errorCode) ? detail.errorCode : "save_failed";
        finish(localExportError(code));
      }
    };
    const receive = (event) => acknowledge(event.detail);
    window.addEventListener(LOCAL_EXPORT_EVENT, receive);
    signal?.addEventListener("abort", abort, { once: true });
    timer = setTimeout(() => finish(localExportError("save_timeout")), 15000);
    if (signal?.aborted) { abort(); return; }
    if (!post(payload)) finish(localExportError("save_failed"));
  });
}

export function requestNativeSettings() {
  return post({ type: "getSettings" });
}

export function setNativeSetting(key, value) {
  return post({ type: "setSetting", key, value });
}

export function nativeAction(name) {
  return post({ type: "action", name });
}

export function requestNativeSystemAppearance() {
  return post({ type: "getSystemAppearance" });
}

/**
 * Subscribe to native settings updates. Returns an unsubscribe function.
 * The handler is invoked with the settings object (`detail` of the CustomEvent).
 */
export function onNativeSettings(handler) {
  if (typeof window === "undefined") return () => {};
  const listener = (event) => {
    if (event && event.detail && typeof event.detail === "object") {
      handler(event.detail);
    }
  };
  window.addEventListener("native:settings", listener);
  return () => window.removeEventListener("native:settings", listener);
}
