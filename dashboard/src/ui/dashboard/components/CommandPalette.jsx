import React, { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Search } from "lucide-react";
import { copy } from "../../../lib/copy";

export function CommandPalette({ pages }) {
  const dialog = useRef(null);
  const search = useRef(null);
  const navigate = useNavigate();
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const filtered = pages.filter(([, key]) => copy(key).toLowerCase().includes(query.trim().toLowerCase()));

  const toggle = useCallback(() => {
    const node = dialog.current;
    if (node.open) return node.close();
    setQuery("");
    setActive(0);
    node.showModal();
    search.current.focus();
  }, []);

  useEffect(() => {
    function shortcut(event) {
      if (event.ctrlKey && !event.altKey && !event.repeat && event.key.toLowerCase() === "k") {
        event.preventDefault();
        toggle();
      }
    }
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  }, [toggle]);

  function go(page) {
    if (!page) return;
    dialog.current.close();
    navigate(page[0]);
  }

  function keyDown(event) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Enter") go(filtered[active]);
    else if (event.key === "Escape") dialog.current.close();
    else if (event.key === "ArrowUp") setActive(Math.max(0, active - 1));
    else if (event.key === "ArrowDown") setActive(Math.min(active + 1, Math.max(0, filtered.length - 1)));
    else return;
    event.preventDefault();
    event.stopPropagation();
  }

  return (
    <>
      <button type="button" onClick={toggle} aria-label={copy("cmdk.open_aria")} aria-keyshortcuts="Control+k"
        className="ml-auto hidden items-center gap-2 rounded-md border border-oai-gray-200 px-2 py-1 text-xs text-oai-gray-600 sm:inline-flex dark:border-oai-gray-700 dark:text-oai-gray-300">
        <Search size={14} aria-hidden /><kbd>Ctrl K</kbd>
      </button>
      <dialog ref={dialog} aria-label={copy("cmdk.open_aria")}
        onClick={event => { if (event.target === dialog.current) dialog.current.close(); }}
        className="mx-auto mt-[16vh] w-full max-w-lg rounded-xl border border-oai-gray-200 bg-white p-0 text-oai-black shadow-xl backdrop:bg-black/40 dark:border-oai-gray-700 dark:bg-oai-gray-900 dark:text-white">
        <input ref={search} role="combobox" aria-label={copy("cmdk.placeholder")} placeholder={copy("cmdk.placeholder")}
          aria-controls="cmdk-listbox" aria-expanded="true" aria-activedescendant={filtered[active] ? "cmdk-" + active : undefined}
          value={query} onChange={event => { setQuery(event.target.value); setActive(0); }} onKeyDown={keyDown}
          className="h-12 w-full border-b border-oai-gray-200 bg-transparent px-4 text-sm outline-none dark:border-oai-gray-700" />
        <div id="cmdk-listbox" role="listbox" aria-label={copy("nav.nav_label")} className="p-1.5 text-sm">
          {filtered.map(([path, key, Icon], i) => (
            <button key={path} id={"cmdk-" + i} type="button" role="option" aria-selected={i === active}
              onClick={() => go(filtered[i])} onMouseMove={() => setActive(i)} tabIndex={-1}
              className="flex w-full items-center gap-3 rounded-md p-3 text-left aria-selected:bg-oai-gray-100 dark:aria-selected:bg-oai-gray-800">
              <Icon size={16} aria-hidden />{copy(key)}
            </button>
          ))}
          {!filtered.length && <p className="p-3">{copy("cmdk.empty")}</p>}
        </div>
      </dialog>
    </>
  );
}
