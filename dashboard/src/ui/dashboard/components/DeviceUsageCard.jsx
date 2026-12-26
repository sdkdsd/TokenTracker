import React, { useMemo } from "react";
import { Laptop, Monitor, MonitorSmartphone } from "lucide-react";
import { Card } from "../../components";
import { copy } from "../../../lib/copy";
import { useTokenFormat } from "../../../hooks/useTokenFormat.js";
import { formatDeviceLabel } from "../../../lib/device-label";
import { formatProviderDisplayName } from "../../../lib/provider-display";
import { ProviderIcon } from "./ProviderIcon";

const DOT_DIVIDER = " · ";
const PCT_SIGN = "%";

// Platform → icon. device.platform comes from tokentracker_devices (e.g.
// "darwin", "win32"/"windows", "linux", "web"); fall back to a generic monitor.
function PlatformIcon({ platform, className }) {
  const p = String(platform || "").toLowerCase();
  if (p.includes("darwin") || p.includes("mac")) return <Laptop className={className} aria-hidden />;
  if (p.includes("win")) return <Monitor className={className} aria-hidden />;
  if (p.includes("linux")) return <Monitor className={className} aria-hidden />;
  return <MonitorSmartphone className={className} aria-hidden />;
}

function isCurrentDevice(device, currentDeviceId) {
  return currentDeviceId === device?.id || device?.isCurrent === true;
}

export function DeviceUsageCard({ devices = [], accountSources = [], currentDeviceId = "", selectedDeviceId = "", onSelectDevice }) {
  const { formatTokens, formatTokensTooltip } = useTokenFormat();
  const canSelect = typeof onSelectDevice === "function";
  const anySelected = Boolean(selectedDeviceId);

  // Denominator spans devices AND account-level sources so the card total
  // matches the dashboard total (account-level usage has no device attribution
  // and is listed as its own row rather than folded into a device).
  const total =
    devices.reduce((sum, d) => sum + (Number(d.total_tokens) || 0), 0) +
    accountSources.reduce((sum, s) => sum + (Number(s.total_tokens) || 0), 0);
  // Rank heaviest-first so the dominant device leads the breakdown. Devices
  // idle in the selected range (0 tokens — typically stale duplicate
  // registrations) are noise, not distribution — hide them.
  const ranked = useMemo(
    () =>
      devices
        .filter((d) => (Number(d.total_tokens) || 0) > 0 || d.id === selectedDeviceId)
        .sort((a, b) => (Number(b.total_tokens) || 0) - (Number(a.total_tokens) || 0)),
    [devices, selectedDeviceId],
  );

  const accountRows = accountSources.filter((s) => (Number(s.total_tokens) || 0) > 0);

  // Empty state (defensive: today the card is only mounted with >= 2 devices).
  if (ranked.length === 0 && accountRows.length === 0) {
    return (
      <Card bodyClassName="!px-3 !py-3.5">
        <div className="flex items-center justify-between gap-2 mb-2 px-2">
          <div className="text-sm font-medium text-oai-gray-500 dark:text-oai-gray-300 uppercase tracking-wide px-2">
            {copy("dashboard.device_card.title")}
          </div>
        </div>
        <div className="flex flex-col items-center justify-center py-6 text-center">
          <MonitorSmartphone className="h-7 w-7 text-oai-gray-300 dark:text-oai-gray-600 mb-2 stroke-[1.5]" />
          <p className="text-[11px] text-oai-gray-500 dark:text-oai-gray-400 font-medium">
            {copy("dashboard.device_card.empty")}
          </p>
        </div>
      </Card>
    );
  }

  return (
    <Card bodyClassName="!px-3 !py-3.5">
      {/* Header styled to match the other cards' titles. */}
      <div className="flex items-center justify-between gap-2 mb-2 px-2">
        <div className="text-sm font-medium text-oai-gray-500 dark:text-oai-gray-300 uppercase tracking-wide">
          {copy("dashboard.device_card.title")}
        </div>
        {canSelect && anySelected && (
          <button
            type="button"
            onClick={() => onSelectDevice("")}
            className="text-xs text-oai-gray-400 hover:text-oai-brand focus:outline-none transition-colors"
          >
            {copy("dashboard.device_card.clear")}
          </button>
        )}
      </div>

      <div className="space-y-[2px]">
        {ranked.map((d) => {
          const tokens = Number(d.total_tokens) || 0;
          const percent = total > 0 ? ((tokens / total) * 100).toFixed(1) : "0.0";
          const isSelected = selectedDeviceId === d.id;
          const name = formatDeviceLabel(d) || copy("dashboard.device_card.unnamed");

          const fillClass = isSelected
            ? "bg-oai-brand"
            : anySelected
              ? "bg-oai-gray-300 dark:bg-oai-gray-600"
              : "bg-oai-brand/50";

          // While filtering, fade unselected rows so the active device stands out.
          const itemOpacity = anySelected && !isSelected
            ? "opacity-40 hover:opacity-80"
            : "opacity-100";

          return (
            <div key={d.id} className="group relative">
                  <button
                    type="button"
                    aria-pressed={isSelected}
                    aria-label={`${copy("dashboard.device_filter.aria")}: ${name}${isCurrentDevice(d, currentDeviceId) ? ` (${copy("dashboard.device_card.current")})` : ""}`}
                    onClick={() => onSelectDevice?.(isSelected ? "" : d.id)}
                    className={`w-full text-left rounded-md px-2 py-1.5 transition-all duration-200 focus:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-oai-brand/50 ${itemOpacity} ${
                      isSelected
                        ? "bg-oai-gray-100/70 dark:bg-oai-gray-800/80 text-oai-black dark:text-oai-white"
                        : "bg-transparent hover:bg-oai-gray-50 dark:hover:bg-oai-gray-800/40 text-oai-black dark:text-oai-white"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0 flex-1">
                        <PlatformIcon
                          platform={d.platform}
                          className="h-3.5 w-3.5 shrink-0 text-oai-gray-500 dark:text-oai-gray-400"
                        />
                        <span className="block truncate text-[13px] font-medium text-oai-black dark:text-oai-white" title={name}>
                          {name}
                        </span>
                        {isCurrentDevice(d, currentDeviceId) && (
                          <span className="shrink-0 rounded-full bg-oai-brand/10 px-1.5 py-0.5 text-[10px] font-medium text-oai-brand">
                            {copy("dashboard.device_card.current")}
                          </span>
                        )}
                        {d.imported_at && <span className="shrink-0 whitespace-nowrap text-xs text-oai-gray-500"
                          title={copy("settings.local_data.snapshot_time", { time: new Date(d.exported_at).toLocaleString() })}>
                          {copy("settings.local_data.imported_label")}
                        </span>}
                      </div>
                      <span
                        title={formatTokensTooltip(tokens)}
                        className={`shrink-0 text-[13px] font-semibold tabular-nums text-oai-black dark:text-oai-white transition-opacity duration-150`}
                      >
                        {formatTokens(tokens)}
                        <span className="text-oai-gray-400 dark:text-oai-gray-500 font-normal">
                          {DOT_DIVIDER}
                          {percent}
                          {PCT_SIGN}
                        </span>
                      </span>
                    </div>

                    {/* Row 2: usage bar. */}
                    <div className="mt-1.5 h-[2px] bg-oai-gray-100 dark:bg-oai-gray-800 rounded-full overflow-hidden">
                      <div
                        className={`h-full rounded-full transition-[width,background-color] duration-700 ease-out ${fillClass}`}
                        style={{ width: `${percent}%` }}
                      />
                    </div>
                  </button>
            </div>
          );
        })}

        {accountRows.map((s) => {
          const tokens = Number(s.total_tokens) || 0;
          const percent = total > 0 ? ((tokens / total) * 100).toFixed(1) : "0.0";
          const rowOpacity = anySelected ? "opacity-40" : "opacity-100";
          return (
            <div
              key={`account-${s.source}`}
              className={`rounded-md px-2 py-1.5 transition-all duration-200 ${rowOpacity}`}
              title={copy("local.unassigned_tip")}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0 flex-1">
                  <span className="h-3.5 w-3.5 shrink-0 flex items-center justify-center">
                    <ProviderIcon provider={s.source} size={14} />
                  </span>
                  <span className="block truncate text-[13px] font-medium text-oai-black dark:text-oai-white">
                    {formatProviderDisplayName(s.source)}
                  </span>
                  <span className="shrink-0 text-[10px] uppercase tracking-wide text-oai-gray-400 dark:text-oai-gray-500">
                    {copy("local.unassigned")}
                  </span>
                </div>
                <span
                  title={formatTokensTooltip(tokens)}
                  className="shrink-0 text-[13px] font-semibold tabular-nums text-oai-black dark:text-oai-white"
                >
                  {formatTokens(tokens)}
                  <span className="text-oai-gray-400 dark:text-oai-gray-500 font-normal">
                    {DOT_DIVIDER}
                    {percent}
                    {PCT_SIGN}
                  </span>
                </span>
              </div>
              <div className="mt-1.5 h-[2px] bg-oai-gray-100 dark:bg-oai-gray-800 rounded-full overflow-hidden">
                <div
                  className={`h-full rounded-full transition-[width,background-color] duration-700 ease-out ${
                    anySelected ? "bg-oai-gray-300 dark:bg-oai-gray-600" : "bg-oai-brand/50"
                  }`}
                  style={{ width: `${percent}%` }}
                />
              </div>
            </div>
          );
        })}
      </div>
    </Card>
  );
}
