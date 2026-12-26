import { useMemo } from "react";
import { buildShareCardData, type ShareCardData } from "./build-share-card-data";

type ShareInput = Omit<Parameters<typeof buildShareCardData>[0], "capturedAt">;

export function useShareCardData({
  handle, startDate, activeDays, summary, topModels, period, periodFrom, periodTo,
  heatmap, currency, exchangeRate, costLabel, trendRows, today, timeWindow,
}: ShareInput): ShareCardData {
  return useMemo(
    () => buildShareCardData({
      handle, startDate, activeDays, summary, topModels,
      period, periodFrom, periodTo, heatmap, currency, exchangeRate, costLabel, trendRows, today, timeWindow,
    }),
    [handle, startDate, activeDays, summary, topModels, period, periodFrom,
      periodTo, heatmap, currency, exchangeRate, costLabel, trendRows, today, timeWindow],
  );
}
