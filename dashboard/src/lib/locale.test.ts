import { describe, expect, it } from "vitest";
import copyRegistry from "virtual:tokentracker-copy-registry";
import frCore from "../content/i18n/fr/core.json";
import frDashboard from "../content/i18n/fr/dashboard.json";
import { copy, getCopyLocale, setCopyLocale } from "./copy";
import {
  DE_LOCALE,
  EN_LOCALE,
  FR_LOCALE,
  JA_LOCALE,
  KO_LOCALE,
  ZH_CN_LOCALE,
  ZH_TW_LOCALE,
  normalizeResolvedLocale,
  resolvePreferredLocale,
  SYSTEM_LOCALE,
} from "./locale";

describe("resolvePreferredLocale (system / Default)", () => {
  it("uses Simplified Chinese when the primary preferred language is a Simplified zh tag", () => {
    expect(resolvePreferredLocale(SYSTEM_LOCALE, ["zh-Hans-CN", "en-US"])).toBe(ZH_CN_LOCALE);
    expect(resolvePreferredLocale(SYSTEM_LOCALE, ["zh"])).toBe(ZH_CN_LOCALE);
    expect(resolvePreferredLocale(SYSTEM_LOCALE, ["zh-CN"])).toBe(ZH_CN_LOCALE);
    expect(resolvePreferredLocale(SYSTEM_LOCALE, ["zh-SG"])).toBe(ZH_CN_LOCALE);
  });

  it("uses Traditional Chinese for Hant script or Taiwan/Hong Kong/Macau regions", () => {
    expect(resolvePreferredLocale(SYSTEM_LOCALE, ["zh-TW"])).toBe(ZH_TW_LOCALE);
    expect(resolvePreferredLocale(SYSTEM_LOCALE, ["zh-Hant"])).toBe(ZH_TW_LOCALE);
    expect(resolvePreferredLocale(SYSTEM_LOCALE, ["zh-Hant-HK", "en-US"])).toBe(ZH_TW_LOCALE);
    expect(resolvePreferredLocale(SYSTEM_LOCALE, ["zh-MO"])).toBe(ZH_TW_LOCALE);
  });

  it("uses English when the primary preferred language is en, even if zh is in the list (issue #54)", () => {
    expect(resolvePreferredLocale(SYSTEM_LOCALE, ["en-US", "zh-Hans-CN"])).toBe(EN_LOCALE);
    expect(resolvePreferredLocale(SYSTEM_LOCALE, ["en", "zh-Hans", "ja"])).toBe(EN_LOCALE);
    expect(resolvePreferredLocale(SYSTEM_LOCALE, ["en-GB", "zh-CN", "fr-FR"])).toBe(EN_LOCALE);
  });

  it("falls back to English when languages list is empty", () => {
    expect(resolvePreferredLocale(SYSTEM_LOCALE, [])).toBe(EN_LOCALE);
  });

  it("uses Japanese, Korean, or German when the primary preferred language is ja/ko/de", () => {
    expect(resolvePreferredLocale(SYSTEM_LOCALE, ["ja-JP", "en-US"])).toBe(JA_LOCALE);
    expect(resolvePreferredLocale(SYSTEM_LOCALE, ["ja"])).toBe(JA_LOCALE);
    expect(resolvePreferredLocale(SYSTEM_LOCALE, ["ko-KR"])).toBe(KO_LOCALE);
    expect(resolvePreferredLocale(SYSTEM_LOCALE, ["ko"])).toBe(KO_LOCALE);
    expect(resolvePreferredLocale(SYSTEM_LOCALE, ["de-DE", "en-US"])).toBe(DE_LOCALE);
    expect(resolvePreferredLocale(SYSTEM_LOCALE, ["de"])).toBe(DE_LOCALE);
    expect(resolvePreferredLocale(SYSTEM_LOCALE, ["de-AT"])).toBe(DE_LOCALE);
  });

  it("recognizes French regional variants and explicit French preferences", () => {
    expect(resolvePreferredLocale(SYSTEM_LOCALE, ["fr-FR", "en-US"])).toBe(FR_LOCALE);
    expect(resolvePreferredLocale(SYSTEM_LOCALE, ["fr_CA"])).toBe(FR_LOCALE);
    expect(resolvePreferredLocale(FR_LOCALE, ["ja-JP"])).toBe(FR_LOCALE);
    expect(normalizeResolvedLocale(" FR-BE ")).toBe(FR_LOCALE);
  });

  it("uses English for any other unsupported primary language", () => {
    expect(resolvePreferredLocale(SYSTEM_LOCALE, ["francais", "fr-FR"])).toBe(EN_LOCALE);
    expect(resolvePreferredLocale(SYSTEM_LOCALE, ["it-IT"])).toBe(EN_LOCALE);
  });

  it("ignores empty/whitespace primary entry and treats next as primary", () => {
    expect(resolvePreferredLocale(SYSTEM_LOCALE, ["", "zh-CN"])).toBe(ZH_CN_LOCALE);
    expect(resolvePreferredLocale(SYSTEM_LOCALE, ["   ", "en-US"])).toBe(EN_LOCALE);
  });

  it("respects explicit non-system preferences without consulting the languages list", () => {
    expect(resolvePreferredLocale("en", ["zh-CN"])).toBe(EN_LOCALE);
    expect(resolvePreferredLocale("zh-CN", ["en-US"])).toBe(ZH_CN_LOCALE);
    expect(resolvePreferredLocale("zh-TW", ["en-US"])).toBe(ZH_TW_LOCALE);
  });
});

describe("normalizeResolvedLocale", () => {
  it("keeps Simplified and Traditional Chinese distinct", () => {
    expect(normalizeResolvedLocale("zh-CN")).toBe(ZH_CN_LOCALE);
    expect(normalizeResolvedLocale("zh-TW")).toBe(ZH_TW_LOCALE);
    expect(normalizeResolvedLocale("zh-Hant")).toBe(ZH_TW_LOCALE);
    expect(normalizeResolvedLocale("zh")).toBe(ZH_CN_LOCALE);
    expect(normalizeResolvedLocale("ja-JP")).toBe(JA_LOCALE);
    expect(normalizeResolvedLocale("ko")).toBe(KO_LOCALE);
    expect(normalizeResolvedLocale("de-DE")).toBe(DE_LOCALE);
    expect(normalizeResolvedLocale("de")).toBe(DE_LOCALE);
    expect(normalizeResolvedLocale("en")).toBe(EN_LOCALE);
    expect(normalizeResolvedLocale(null)).toBe(EN_LOCALE);
  });
});

describe("French on the local dashboard", () => {
  it("translates exactly the local registry and preserves each interpolation field", () => {
    const translations = { ...frCore, ...frDashboard };
    const fields = (value: string) => [...new Set(value.match(/\{\{\w+\}\}/g))].sort();
    expect(Object.keys(translations).sort()).toEqual(Object.keys(copyRegistry).sort());
    for (const [key, text] of Object.entries(translations)) {
      expect(text.trim(), key).not.toBe("");
      expect(fields(text), key).toEqual(fields(copyRegistry[key]));
    }
  });

  it("uses French for sessions, timing, local sources and offline error recovery", () => {
    const previous = getCopyLocale();
    try {
      setCopyLocale("fr-CA");
      expect(copy("sessions.page.refresh")).toBe("Actualiser les sessions");
      expect(copy("speed.basis", { tokens: 60, seconds: 3 })).toBe("60 tokens de sortie en 3 s");
      expect(copy("usage.precision.estimated")).toBe("Tokens estimés");
      expect(copy("local.doubao")).toContain("Sessions");
      expect(copy("dashboard.sync.qoder_unreadable")).toContain("droits d’accès");
      expect(copy("dashboard.sync.cursor_export_failed")).toContain("paramètres locaux de Cursor");
    } finally {
      setCopyLocale(previous);
    }
  });
});
