import React, { useCallback } from "react";

import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import {
  SortableContext,
  sortableKeyboardCoordinates,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { Shell } from "../../components";
import { CostAnalysisModal } from "../components/CostAnalysisModal.jsx";
import { DataDetails } from "../components/DataDetails.jsx";
import { StatsPanel } from "../components/StatsPanel.jsx";
import { UsageOverview } from "../components/UsageOverview.jsx";
import { TrendMonitor } from "../components/TrendMonitor.jsx";
import { SortableCard } from "../components/SortableCard.jsx";
import { FadeIn } from "../../foundation/FadeIn.jsx";
import { QualityPerDollarCard } from "../components/QualityPerDollarCard.jsx";
import { SessionInsightsCard } from "../components/SessionInsightsCard.jsx";
import { GenerationSpeedCard } from "../components/GenerationSpeedCard.jsx";

// Entrance stagger timing — computed from each column's *rendered* index so
// the waterfall still looks right after a user drags cards into a new order.
const STEP = 0.06;
const D_LEFT_BASE = 0.11;
const D_RIGHT_BASE = 0.05;

export function DashboardView(props) {

  const {
    copy,
    onOpenShare,
    screenshotMode,
    identityStartDate,
    activeDays,
    projectUsageEntries,
    projectUsageLimit,
    setProjectUsageLimit,
    projectDetailQuery,
    topModels,
    trendRowsForDisplay,
    trendFromForDisplay,
    trendToForDisplay,
    trendZoomConfig,
    usageFrom,
    usageTo,
    period,
    trendTimeZoneLabel,
    activityHeatmapBlock,
    periodsForDisplay,
    setSelectedPeriod,
    customFrom,
    customTo,
    onCustomRangeApply,
    customRangeOpen,
    onCustomRangeOpenChange,
    summaryLabel,
    summaryValue,
    summaryFullValue,
    hasSummary,
    summaryLoading,
    providersLoading,
    onToggleSummaryFormat,
    summaryCostValue,
    summaryConversationsValue,
    rollingUsage,
    costInfoEnabled,
    openCostModal,
    costModalOpen,
    closeCostModal,
    refreshAll,
    usageLoadingState,
    announceUsageLoading,
    fleetData,
    hasDetailsActual,
    dailyEmptyPrefix,
    installSyncCmd,
    dailyEmptySuffix,
    detailsColumns,
    ariaSortFor,
    toggleSort,
    sortIconFor,
    pagedDetails,
    dailyBreakdownRows,
    dailyBreakdownColumns,
    dailyBreakdownAriaSortFor,
    dailyBreakdownSortIconFor,
    dailyBreakdownDateKey,
    detailsDateKey,
    renderDetailDate,
    renderDailyBreakdownDate,
    renderDetailCell,
    DETAILS_PAGED_PERIODS,
    detailsPageCount,
    detailsPage,
    setDetailsPage,
    deviceOptions,
    selectedDevice,
    onDeviceChange,
    deviceUsageBlock,
    localHistoryOnly,
    localHistoryRevision,
    leftCardOrder,
    onLeftReorder,
    rightCardOrder,
    onRightReorder,
  } = props;

  // Header 和 Footer 已简化
  const header = null;
  const footer = null;

  // Ignore removed promotional cards in older saved layouts before registering sortable items.
  const leftVisible = {
    statsPanel: true,
    activityHeatmap: Boolean(activityHeatmapBlock),
    deviceUsage: Boolean(deviceUsageBlock),
    trendMonitor: !screenshotMode,
    qualityPerDollar: !screenshotMode,
    sessionInsights: !screenshotMode,
  };
  const visibleLeftOrder = (leftCardOrder || []).filter(
    (id) => leftVisible[id],
  );

  const rightVisible = {
    usageOverview: true,
    generationSpeed: !screenshotMode,
    dataDetails: !screenshotMode,
  };
  const visibleRightOrder = (rightCardOrder || []).filter(
    (id) => rightVisible[id],
  );

  function renderLeftCard(id, delay) {
    switch (id) {
      case "statsPanel": {
        return (
          <FadeIn delay={delay}>
            <StatsPanel
              title={copy("dashboard.identity.title")}
              subtitle={copy("dashboard.identity.subtitle")}
              period={period}
              startDate={identityStartDate ?? copy("identity_card.rank_placeholder")}
              streakDays={activeDays}
              periodConversations={summaryConversationsValue}
              rolling={rollingUsage}
              topModels={topModels}
            />
          </FadeIn>
        );
      }
      case "activityHeatmap": {
        return <FadeIn delay={delay}>{activityHeatmapBlock}</FadeIn>;
      }
      case "deviceUsage": {
        return <FadeIn delay={delay}>{deviceUsageBlock}</FadeIn>;
      }
      case "trendMonitor": {
        return (
          <FadeIn delay={delay}>
            <TrendMonitor
              rows={trendRowsForDisplay}
              from={trendFromForDisplay}
              to={trendToForDisplay}
              period={period}
              timeZoneLabel={trendTimeZoneLabel}
              showTimeZoneLabel={false}
              zoomConfig={trendZoomConfig}
              yearRows={props.trendYearRows}
              onSessionDrilldown={props.onSessionDrilldown}
            />
          </FadeIn>
        );
      }
      case "qualityPerDollar": {
        return (
          <QualityPerDollarCard
            from={usageFrom}
            to={usageTo}
            deviceId={selectedDevice}
          />
        );
      }
      case "sessionInsights": {
        return <SessionInsightsCard from={usageFrom} to={usageTo} />;
      }
      default: {
        return null;
      }
    }
  }

  function renderRightCard(id, delay) {
    switch (id) {
      case "usageOverview": {
        return (
          <FadeIn delay={delay}>
            <UsageOverview
              period={period}
              periods={periodsForDisplay}
              onPeriodChange={setSelectedPeriod}
              summaryLabel={summaryLabel}
              summaryValue={summaryValue}
              summaryFullValue={summaryFullValue}
              hasSummary={hasSummary}
              summaryLoading={summaryLoading}
              providersLoading={providersLoading}
              onToggleSummaryFormat={hasSummary ? onToggleSummaryFormat : null}
              summaryCostValue={summaryCostValue}
              onCostInfo={costInfoEnabled ? openCostModal : null}
              fleetData={fleetData}
              onRefresh={screenshotMode ? null : refreshAll}
              loading={usageLoadingState}
              announceLoading={announceUsageLoading}
              onOpenShare={screenshotMode ? null : onOpenShare}
              customFrom={customFrom}
              customTo={customTo}
              allowTimes
              customTimes={props.customTimes}
              timeWindow={projectDetailQuery?.timeWindow}
              profileOptions={props.profileOptions}
              selectedProfile={props.selectedProfile}
              onProfileChange={props.onProfileChange}
              onCustomRangeApply={onCustomRangeApply}
              customRangeOpen={customRangeOpen}
              onCustomRangeOpenChange={onCustomRangeOpenChange}
              from={usageFrom}
              to={usageTo}
              deviceOptions={deviceOptions}
              selectedDevice={selectedDevice}
              dataRevision={localHistoryRevision}
              onDeviceChange={onDeviceChange}
            />
          </FadeIn>
        );
      }
      case "generationSpeed": {
        return (
          <FadeIn delay={delay}>
            <GenerationSpeedCard from={usageFrom} to={usageTo} device={selectedDevice}
              profile={props.selectedProfile} timeWindow={projectDetailQuery?.timeWindow}
              revision={String(props.revision) + "-" + localHistoryRevision} fleetData={fleetData} />
          </FadeIn>
        );
      }
      case "dataDetails": {
        return (
          <FadeIn delay={delay}>
            <DataDetails
              projectEntries={projectUsageEntries}
              projectLimit={projectUsageLimit}
              onProjectLimitChange={setProjectUsageLimit}
              projectDetailQuery={projectDetailQuery}
              fleetData={fleetData}
              canTimeModels={!screenshotMode}
              copy={copy}
              hasDetailsActual={hasDetailsActual}
              dailyEmptyPrefix={dailyEmptyPrefix}
              installSyncCmd={installSyncCmd}
              dailyEmptySuffix={dailyEmptySuffix}
              detailsColumns={detailsColumns}
              ariaSortFor={ariaSortFor}
              toggleSort={toggleSort}
              sortIconFor={sortIconFor}
              pagedDetails={pagedDetails}
              dailyBreakdownRows={dailyBreakdownRows}
              dailyBreakdownColumns={dailyBreakdownColumns}
              dailyBreakdownAriaSortFor={dailyBreakdownAriaSortFor}
              dailyBreakdownSortIconFor={dailyBreakdownSortIconFor}
              dailyBreakdownDateKey={dailyBreakdownDateKey}
              detailsDateKey={detailsDateKey}
              renderDetailDate={renderDetailDate}
              renderDailyBreakdownDate={renderDailyBreakdownDate}
              renderDetailCell={renderDetailCell}
              DETAILS_PAGED_PERIODS={DETAILS_PAGED_PERIODS}
              period={period}
              detailsPageCount={detailsPageCount}
              detailsPage={detailsPage}
              setDetailsPage={setDetailsPage}
            />
          </FadeIn>
        );
      }
      default: {
        return null;
      }
    }
  }

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const handleLeftDragEnd = useCallback(
    (event) => {
      const { active, over } = event;
      if (!over || active.id === over.id) return;
      onLeftReorder?.(String(active.id), String(over.id));
    },
    [onLeftReorder],
  );

  const handleRightDragEnd = useCallback(
    (event) => {
      const { active, over } = event;
      if (!over || active.id === over.id) return;
      onRightReorder?.(String(active.id), String(over.id));
    },
    [onRightReorder],
  );

  function renderSortableColumn(order, renderCard, baseDelay, onDragEnd) {
    if (screenshotMode) {
      return (
        <>
          {order.map((id, i) => (
            <React.Fragment key={id}>{renderCard(id, baseDelay + STEP * i)}</React.Fragment>
          ))}
        </>
      );
    }
    return (
      <DndContext sensors={sensors} onDragEnd={onDragEnd}>
        <SortableContext items={order} strategy={verticalListSortingStrategy}>
          {order.map((id, i) => (
            <SortableCard key={id} id={id}>
              {renderCard(id, baseDelay + STEP * i)}
            </SortableCard>
          ))}
        </SortableContext>
      </DndContext>
    );
  }

  const leftColumnContent = renderSortableColumn(
    visibleLeftOrder,
    renderLeftCard,
    D_LEFT_BASE,
    handleLeftDragEnd,
  );
  const rightColumnContent = renderSortableColumn(
    visibleRightOrder,
    renderRightCard,
    D_RIGHT_BASE,
    handleRightDragEnd,
  );

  return (
    <>
      <Shell
        bare={!screenshotMode}
        hideHeader={screenshotMode}
        header={header}
        footer={!screenshotMode ? footer : null}
        className={screenshotMode ? "screenshot-mode" : ""}
      >
            {localHistoryOnly && <p className="mb-3 text-xs text-oai-gray-500 dark:text-oai-gray-400">{copy("settings.local_data.local_history_only")}</p>}
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
              <div className="lg:col-span-4 flex flex-col gap-4 min-w-0 order-2 lg:order-1">
                {leftColumnContent}
              </div>

              <div className="lg:col-span-8 flex flex-col gap-4 min-w-0 order-1 lg:order-2">
                {rightColumnContent}
              </div>
            </div>
      </Shell>
      <CostAnalysisModal isOpen={costModalOpen} onClose={closeCostModal} fleetData={fleetData} />
    </>
  );
}
