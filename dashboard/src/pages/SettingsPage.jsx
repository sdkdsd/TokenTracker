import React from "react";
import { FolderOpen, FlaskConical, Monitor, Palette, HardDrive, Database } from "lucide-react";
import { useSearchParams } from "react-router-dom";
import { AppearanceSection } from "../components/settings/AppearanceSection.jsx";
import { LabsSection } from "../components/settings/LabsSection.jsx";
import { LocalModelsSection } from "../components/settings/LocalModelsSection.jsx";
import { LocalDataSection } from "../components/settings/LocalDataSection.jsx";
import { ScanRootsSection } from "../components/settings/ScanRootsSection.jsx";
import { SectionCard, SettingsRow, ToggleSwitch } from "../components/settings/Controls.jsx";
import { useNativeSettings } from "../hooks/use-native-settings.js";
import { cn } from "../lib/cn";
import { copy } from "../lib/copy";
import { Button } from "../ui/components/Button.jsx";

export function SettingsPage() {
  const { available, settings, setSetting, runAction } = useNativeSettings();
  const [searchParams, setSearchParams] = useSearchParams();
  const sections = [
    { id: "appearance", label: copy("settings.section.appearance"), Icon: Palette, content: <AppearanceSection /> },
    ...(available ? [{
      id: "native-app", label: copy("local.windows"), Icon: Monitor,
      content: (
        <SectionCard title={copy("local.windows")}>
          <SettingsRow
            label={copy("settings.menubar.launchAtLogin")}
            control={
              <ToggleSwitch
                checked={Boolean(settings?.launchAtLogin)}
                disabled={!settings?.launchAtLoginSupported}
                onChange={() => setSetting("launchAtLogin", !settings.launchAtLogin)}
                ariaLabel={copy("settings.menubar.launchAtLogin")}
              />
            }
          />
          {[
            ["launchSilently", "settings.menubar.silentStart"],
            ["quitOnClose", "settings.menubar.quitOnClose"],
          ].map(([key, label]) => settings?.[key + "Supported"] === true && (
            <SettingsRow key={key} label={copy(label)} hint={copy(label + "Hint")}
              control={
                <ToggleSwitch
                  checked={settings[key] === true}
                  onChange={() => setSetting(key, !settings[key])}
                  ariaLabel={copy(label)}
                />
              }
            />
          ))}
          <SettingsRow label={copy("shared.app_name")} hint={settings?.version}
            control={<Button variant="secondary" onClick={() => runAction("quit")}>{copy("local.quit")}</Button>} />
        </SectionCard>
      )
    }] : []),
    { id: "paths", label: copy("local.paths"), Icon: FolderOpen, content: <ScanRootsSection /> },
    { id: "local-models", label: copy("local.models"), Icon: Database, content: <LocalModelsSection /> },
    { id: "local-data", label: copy("settings.local_data.title"), Icon: HardDrive, content: <LocalDataSection /> },
    { id: "labs", label: copy("settings.section.labs"), Icon: FlaskConical, content: <LabsSection /> },
  ];
  const activeSection = sections.find(s => s.id === searchParams.get("section"))?.id || "appearance";
  // Open panels lazily and preserve unsaved path edits and import previews.
  const [visited, setVisited] = React.useState(() => new Set([activeSection]));
  React.useEffect(() => {
    setVisited(previous => previous.has(activeSection) ? previous : new Set([...previous, activeSection]));
  }, [activeSection]);
  const selectSection = section => {
    const next = new URLSearchParams(searchParams);
    next.set("section", section);
    setSearchParams(next, { replace: true });
  };
  const sectionGroups = [{ id: "app", label: copy("settings.nav.group.app"), sections }];

  return (
    <div className="flex flex-1 flex-col font-oai text-oai-black antialiased dark:text-oai-white">
      <main className="flex-1 pb-12 pt-8 sm:pb-16 sm:pt-10">
        <div className="mx-auto w-full max-w-5xl px-4 sm:px-6">
          <div className="mb-7 max-w-2xl">
            <h1 className="text-3xl font-semibold tracking-tight text-oai-black dark:text-white sm:text-4xl">
              {copy("settings.page.title")}
            </h1>
            <p className="mt-2 text-sm leading-6 text-oai-gray-500 dark:text-oai-gray-400 sm:text-base">
              {copy("settings.page.subtitle")}
            </p>
          </div>

          <div className="tt-settings-sections grid min-w-0 gap-6 md:grid-cols-[11rem_minmax(0,1fr)] md:gap-8">
            <aside className="min-w-0 rounded-xl border border-oai-gray-200 bg-oai-gray-50/70 p-2 dark:border-oai-gray-800 dark:bg-oai-gray-900/60 md:border-0 md:bg-transparent md:p-0 md:dark:bg-transparent">
              <nav
                aria-label={copy("settings.page.title")}
                className="flex gap-1 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden md:sticky md:top-6 md:flex-col md:gap-4 md:overflow-visible"
              >
                {sectionGroups.map(({ id: groupId, label: groupLabel, sections: groupSections }) => (
                  <div key={groupId} className="flex shrink-0 gap-1 md:block">
                    <div className="hidden px-3 pb-1 text-[10px] font-semibold uppercase tracking-[0.16em] text-oai-gray-400 dark:text-oai-gray-500 md:block">
                      {groupLabel}
                    </div>
                    <div className="flex gap-1 md:flex-col">
                      {groupSections.map(({ id, label, Icon }) => {
                        const active = activeSection === id;
                        return (
                          <button
                            key={id}
                            id={`settings-nav-${id}`}
                            type="button"
                            aria-current={active ? "page" : undefined}
                            aria-controls={`settings-panel-${id}`}
                            onClick={() => selectSection(id)}
                            className={cn(
                              "inline-flex min-h-10 min-w-max shrink-0 items-center gap-1.5 rounded-md px-2 py-2 text-left text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-oai-brand-500 md:w-full md:min-w-0 md:gap-2 md:px-3",
                              active
                                ? "bg-oai-gray-100 text-oai-black dark:bg-oai-gray-800 dark:text-white"
                                : "text-oai-gray-500 hover:bg-oai-gray-50 hover:text-oai-gray-900 dark:text-oai-gray-400 dark:hover:bg-oai-gray-900 dark:hover:text-oai-gray-200",
                            )}
                          >
                            <Icon
                              className={cn(
                                "h-4 w-4 shrink-0",
                                active ? "text-oai-black dark:text-white" : "text-oai-gray-400 dark:text-oai-gray-500",
                              )}
                              aria-hidden
                            />
                            <span className="truncate">{label}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </nav>
            </aside>

            <div className="min-w-0">
              {sections.map(({ id, label, content }) => (
                <section
                  key={id}
                  id={`settings-panel-${id}`}
                  aria-labelledby={`settings-nav-${id}`}
                  aria-label={label}
                  data-settings-panel={id}
                  hidden={activeSection !== id}
                >
                  {(activeSection === id || visited.has(id)) && content}
                </section>
              ))}

            </div>
          </div>
        </div>
      </main>
    </div>
  );
}
