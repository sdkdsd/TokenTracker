import React, { createContext, useCallback, useMemo, useState } from "react";
import {
  CURRENCY_USD, getCurrencySymbol, getInitialCurrency, getInitialExchangeRates,
  getRateFor, isValidRate, normalizeCurrency, persistCurrency,
} from "../../lib/currency";
import { safeGetItem, safeSetItem } from "../../lib/safe-browser";

export const CurrencyContext = createContext(null);

// Leave the previously cached rates untouched. A manual rate is scoped to one
// currency so changing EUR cannot mark an old CNY rate as current.
function loadManualRate(code) {
  const rate = Number(safeGetItem("tokentracker-rate-" + code));
  return isValidRate(rate) ? rate : null;
}

export function CurrencyProvider({ children }) {
  const [currency, setCurrencyState] = useState(getInitialCurrency);
  const initial = useMemo(() => getInitialExchangeRates(), []);
  const [manual, setManual] = useState(() => loadManualRate(currency));
  const setCurrency = useCallback(value => {
    const next = normalizeCurrency(value);
    setCurrencyState(next);
    persistCurrency(next);
    setManual(loadManualRate(next));
  }, []);
  const setRate = useCallback(rate => {
    if (currency === CURRENCY_USD || !isValidRate(rate)) return;
    setManual(rate);
    safeSetItem("tokentracker-rate-" + currency, String(rate));
  }, [currency]);

  const value = useMemo(() => ({
    currency,
    rate: manual ?? getRateFor(initial.rates, currency),
    symbol: getCurrencySymbol(currency),
    rates: manual ? { ...initial.rates, [currency]: manual } : initial.rates,
    rateSource: manual ? "manual" : initial.source,
    rateFetchedAt: manual ? null : initial.fetchedAt,
    setCurrency, setRate,
  }), [currency, initial, manual, setCurrency, setRate]);

  return <CurrencyContext.Provider value={value}>{children}</CurrencyContext.Provider>;
}
