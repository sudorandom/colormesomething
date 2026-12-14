import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import enMessages from '../locales/en.json';

export const SUPPORTED_LOCALES = ['en', 'da', 'es', 'de', 'fr'] as const;
export type SupportedLocale = (typeof SUPPORTED_LOCALES)[number];
export type ActiveLocale = SupportedLocale | 'pseudo';
export type LanguagePreference = 'system' | ActiveLocale;

export const LOCALE_META: ReadonlyArray<{
  code: SupportedLocale;
  nativeName: string;
  englishName: string;
}> = [
  { code: 'en', nativeName: 'English', englishName: 'English' },
  { code: 'da', nativeName: 'Dansk', englishName: 'Danish' },
  { code: 'es', nativeName: 'Español', englishName: 'Spanish' },
  { code: 'de', nativeName: 'Deutsch', englishName: 'German' },
  { code: 'fr', nativeName: 'Français', englishName: 'French' },
];

export const LANGUAGE_STORAGE_KEY = 'cms.language.v1';

type LeafKeys<T, Prefix extends string = ''> = T extends string
  ? Prefix
  : {
      [K in keyof T & string]: LeafKeys<T[K], Prefix extends '' ? K : `${Prefix}.${K}`>;
    }[keyof T & string];

export type MessageKey = LeafKeys<typeof enMessages>;

type StripPluralSuffix<K extends string> = K extends `${infer Base}_one` ? Base : never;
export type PluralBaseKey = StripPluralSuffix<MessageKey>;

export type TranslationParams = Record<string, string | number>;
export type MessageDict = Record<string, string>;

function flattenMessages(obj: Record<string, unknown>, prefix = '', out: MessageDict = {}): MessageDict {
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (typeof v === 'string') {
      out[key] = v;
    } else if (v && typeof v === 'object' && !Array.isArray(v)) {
      flattenMessages(v as Record<string, unknown>, key, out);
    }
  }
  return out;
}

export const EN_FLAT: Readonly<MessageDict> = flattenMessages(
  enMessages as unknown as Record<string, unknown>,
);

const LOADED_DICTS = new Map<SupportedLocale, Readonly<MessageDict>>([['en', EN_FLAT]]);

const LOCALE_LOADERS: Record<Exclude<SupportedLocale, 'en'>, () => Promise<{ default: Record<string, unknown> }>> = {
  da: () => import('../locales/da.json'),
  es: () => import('../locales/es.json'),
  de: () => import('../locales/de.json'),
  fr: () => import('../locales/fr.json'),
};

const PSEUDO_MAP: Record<string, string> = {
  a: 'å',
  b: 'ƀ',
  c: 'ç',
  d: 'ð',
  e: 'é',
  f: 'ƒ',
  g: 'ĝ',
  h: 'ĥ',
  i: 'î',
  j: 'ĵ',
  k: 'ķ',
  l: 'ļ',
  m: 'ɱ',
  n: 'ñ',
  o: 'ö',
  p: 'þ',
  q: 'ǫ',
  r: 'ŕ',
  s: 'š',
  t: 'ţ',
  u: 'ü',
  v: 'ṽ',
  w: 'ŵ',
  x: 'ẋ',
  y: 'ý',
  z: 'ž',
  A: 'Å',
  B: 'Ɓ',
  C: 'Ç',
  D: 'Ð',
  E: 'É',
  F: 'Ƒ',
  G: 'Ĝ',
  H: 'Ĥ',
  I: 'Î',
  J: 'Ĵ',
  K: 'Ķ',
  L: 'Ļ',
  M: 'Ɱ',
  N: 'Ñ',
  O: 'Ö',
  P: 'Þ',
  Q: 'Ǫ',
  R: 'Ŕ',
  S: 'Š',
  T: 'Ţ',
  U: 'Ü',
  V: 'Ṽ',
  W: 'Ŵ',
  X: 'Ẍ',
  Y: 'Ý',
  Z: 'Ž',
};

/**
 * Pseudo-localization transform for layout-expansion & hardcoded-string testing (`?lang=pseudo`).
 * Preserves `{placeholders}` verbatim and expands length ~30% inside `[...]`.
 */
export function pseudoLocalize(text: string): string {
  const transformed = text.replace(/(\{[a-zA-Z0-9_]+\})|([a-zA-Z])/g, (_match, placeholder, ch) => {
    if (placeholder) return placeholder;
    return PSEUDO_MAP[ch] ?? ch;
  });
  const padLen = Math.max(2, Math.min(12, Math.round(text.length * 0.25)));
  const pad = '·'.repeat(padLen);
  return `[${transformed} ${pad}]`;
}

export function isSupportedLocale(value: string | null | undefined): value is SupportedLocale {
  if (!value) return false;
  return (SUPPORTED_LOCALES as readonly string[]).includes(value);
}

/**
 * Best-fit BCP-47 locale matching against our supported languages.
 * Examples: `da-DK` -> `da`, `es-419` -> `es`, `nb-NO` -> `da`? No, falls back cleanly to `en`.
 */
export function matchSupportedLocale(candidates: readonly string[]): SupportedLocale {
  for (const raw of candidates) {
    const normalized = raw.trim().toLowerCase().replace(/_/g, '-');
    if (!normalized) continue;
    if (isSupportedLocale(normalized)) return normalized;
    const base = normalized.split('-')[0];
    if (isSupportedLocale(base)) return base;
  }
  return 'en';
}

export function detectSystemLocale(): SupportedLocale {
  if (typeof navigator === 'undefined') return 'en';
  const langs: string[] = [];
  if (Array.isArray(navigator.languages)) langs.push(...navigator.languages);
  if (typeof navigator.language === 'string') langs.push(navigator.language);
  return matchSupportedLocale(langs);
}

export function readUrlLocaleOverride(): ActiveLocale | null {
  if (typeof window === 'undefined') return null;
  try {
    const params = new URLSearchParams(window.location.search);
    const raw = params.get('lang')?.trim().toLowerCase();
    if (!raw) return null;
    if (raw === 'pseudo') return 'pseudo';
    if (isSupportedLocale(raw)) return raw;
    const base = raw.split('-')[0];
    if (isSupportedLocale(base)) return base;
  } catch {
    // Ignore malformed query strings
  }
  return null;
}

export function readStoredLanguagePreference(): LanguagePreference {
  if (typeof window === 'undefined') return 'system';
  try {
    const raw = window.localStorage.getItem(LANGUAGE_STORAGE_KEY)?.trim().toLowerCase();
    if (!raw || raw === 'system') return 'system';
    if (raw === 'pseudo') return 'pseudo';
    if (isSupportedLocale(raw)) return raw;
  } catch {
    // Ignore storage read errors
  }
  return 'system';
}

export function writeStoredLanguagePreference(pref: LanguagePreference): void {
  if (typeof window === 'undefined') return;
  try {
    if (pref === 'system') {
      window.localStorage.removeItem(LANGUAGE_STORAGE_KEY);
    } else {
      window.localStorage.setItem(LANGUAGE_STORAGE_KEY, pref);
    }
  } catch {
    // Ignore storage write errors
  }
}

export function resolveEffectiveLocale(pref: LanguagePreference): ActiveLocale {
  const urlOverride = readUrlLocaleOverride();
  if (urlOverride) return urlOverride;
  if (pref === 'system') return detectSystemLocale();
  return pref;
}

let activeLocaleState: ActiveLocale = 'en';
const localeListeners = new Set<() => void>();

function notifyLocaleListeners(): void {
  for (const fn of localeListeners) fn();
}

export function getActiveLocale(): ActiveLocale {
  return activeLocaleState;
}

export function getIntlLocale(locale: ActiveLocale = activeLocaleState): string {
  return locale === 'pseudo' ? 'en' : locale;
}

export async function ensureLocaleLoaded(locale: ActiveLocale): Promise<void> {
  if (locale === 'en' || locale === 'pseudo') return;
  if (LOADED_DICTS.has(locale)) return;
  const mod = await LOCALE_LOADERS[locale]();
  LOADED_DICTS.set(locale, flattenMessages(mod.default));
}

export function registerLocaleDict(locale: SupportedLocale, rawDict: Record<string, unknown>): void {
  LOADED_DICTS.set(locale, flattenMessages(rawDict));
}

export function setActiveLocaleSync(locale: ActiveLocale): void {
  activeLocaleState = locale;
  if (typeof document !== 'undefined') {
    document.documentElement.lang = getIntlLocale(locale);
    document.documentElement.dir = 'ltr';
    const pathname = typeof window !== 'undefined' ? window.location.pathname : '/';
    if (!pathname || pathname === '/') {
      document.title = translate('common.pageTitle', undefined, locale);
    }
  }
  notifyLocaleListeners();
}

function interpolate(template: string, params?: TranslationParams): string {
  if (!params) return template;
  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (match, name) => {
    const val = params[name];
    return val === undefined ? match : String(val);
  });
}

export function translate(
  key: MessageKey,
  params?: TranslationParams,
  locale: ActiveLocale = activeLocaleState,
): string {
  if (locale === 'pseudo') {
    const raw = EN_FLAT[key] ?? key;
    return interpolate(pseudoLocalize(raw), params);
  }
  const dict = LOADED_DICTS.get(locale) ?? EN_FLAT;
  const template = dict[key] ?? EN_FLAT[key] ?? key;
  return interpolate(template, params);
}

const pluralRulesCache = new Map<string, Intl.PluralRules>();

function selectPluralCategory(count: number, locale: ActiveLocale): Intl.LDMLPluralRule {
  const intlLocale = getIntlLocale(locale);
  let rules = pluralRulesCache.get(intlLocale);
  if (!rules) {
    try {
      rules = new Intl.PluralRules(intlLocale);
      pluralRulesCache.set(intlLocale, rules);
    } catch {
      return count === 1 ? 'one' : 'other';
    }
  }
  return rules.select(count);
}

export function translatePlural(
  baseKey: PluralBaseKey,
  count: number,
  params?: TranslationParams,
  locale: ActiveLocale = activeLocaleState,
): string {
  const category = selectPluralCategory(count, locale);
  const candidateKey = `${baseKey}_${category}` as MessageKey;
  const fallbackKey = `${baseKey}_other` as MessageKey;
  const mergedParams: TranslationParams = { count: formatLocalizedNumber(count, locale), ...params };
  if (locale === 'pseudo') {
    const raw = EN_FLAT[candidateKey] ?? EN_FLAT[fallbackKey] ?? baseKey;
    return interpolate(pseudoLocalize(raw), mergedParams);
  }
  const dict = LOADED_DICTS.get(locale) ?? EN_FLAT;
  const template = dict[candidateKey] ?? dict[fallbackKey] ?? EN_FLAT[candidateKey] ?? EN_FLAT[fallbackKey] ?? baseKey;
  return interpolate(template, mergedParams);
}

export function formatLocalizedNumber(value: number, locale: ActiveLocale = activeLocaleState): string {
  try {
    return new Intl.NumberFormat(getIntlLocale(locale)).format(value);
  } catch {
    return String(value);
  }
}

export function formatLocalizedDateTime(
  ms: bigint | number,
  locale: ActiveLocale = activeLocaleState,
): string {
  const value = typeof ms === 'bigint' ? Number(ms) : ms;
  if (!Number.isFinite(value) || value <= 0) return translate('common.unknown', undefined, locale);
  try {
    return new Intl.DateTimeFormat(getIntlLocale(locale), {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    }).format(new Date(value));
  } catch {
    return new Date(value).toLocaleString();
  }
}

export function formatLocalizedRelativeTime(
  ms: bigint | number,
  nowMs = Date.now(),
  locale: ActiveLocale = activeLocaleState,
): string {
  const value = typeof ms === 'bigint' ? Number(ms) : ms;
  if (!Number.isFinite(value) || value <= 0) return translate('common.unknown', undefined, locale);
  const diffSec = Math.max(0, Math.floor((nowMs - value) / 1000));
  if (diffSec < 45) return translate('info.justNow', undefined, locale);

  let amount: number;
  let unit: Intl.RelativeTimeFormatUnit;
  if (diffSec < 3600) {
    amount = -Math.max(1, Math.floor(diffSec / 60));
    unit = 'minute';
  } else if (diffSec < 86400) {
    amount = -Math.floor(diffSec / 3600);
    unit = 'hour';
  } else {
    const days = Math.floor(diffSec / 86400);
    if (days < 7) {
      amount = -days;
      unit = 'day';
    } else if (days < 30) {
      amount = -Math.floor(days / 7);
      unit = 'week';
    } else if (days < 365) {
      amount = -Math.floor(days / 30);
      unit = 'month';
    } else {
      amount = -Math.floor(days / 365);
      unit = 'year';
    }
  }

  try {
    const rtf = new Intl.RelativeTimeFormat(getIntlLocale(locale), { style: 'short', numeric: 'always' });
    const formatted = rtf.format(amount, unit);
    return locale === 'pseudo' ? pseudoLocalize(formatted) : formatted;
  } catch {
    const abs = Math.abs(amount);
    return `${abs}${unit[0]} ago`;
  }
}

const BUILTIN_CATEGORY_KEYS: Record<string, MessageKey> = {
  all: 'categories.all',
  daily: 'categories.daily',
  'my-pages': 'categories.myPages',
  animals: 'categories.animals',
  nature: 'categories.nature',
  vehicles: 'categories.vehicles',
  space: 'categories.space',
  food: 'categories.food',
  people: 'categories.people',
  everyday: 'categories.everyday',
  mythical: 'categories.mythical',
  holidays: 'categories.holidays',
  patterns: 'categories.patterns',
  shapes: 'categories.shapes',
  pokemon: 'categories.pokemon',
};

export function translateCategoryLabel(
  categoryId: string,
  fallbackLabel: string,
  locale: ActiveLocale = activeLocaleState,
): string {
  const key = BUILTIN_CATEGORY_KEYS[categoryId];
  if (key) return translate(key, undefined, locale);
  return fallbackLabel;
}

export interface I18nContextValue {
  locale: ActiveLocale;
  preference: LanguagePreference;
  systemLocale: SupportedLocale;
  setPreference: (next: LanguagePreference) => void;
  t: (key: MessageKey, params?: TranslationParams) => string;
  tPlural: (baseKey: PluralBaseKey, count: number, params?: TranslationParams) => string;
  tCategory: (categoryId: string, fallbackLabel: string) => string;
}

const defaultContextValue: I18nContextValue = {
  locale: 'en',
  preference: 'system',
  systemLocale: 'en',
  setPreference: () => {},
  t: (key, params) => translate(key, params, activeLocaleState),
  tPlural: (baseKey, count, params) => translatePlural(baseKey, count, params, activeLocaleState),
  tCategory: (categoryId, fallbackLabel) =>
    translateCategoryLabel(categoryId, fallbackLabel, activeLocaleState),
};

const I18nContext = createContext<I18nContextValue>(defaultContextValue);

export const I18nProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [preference, setPreferenceState] = useState<LanguagePreference>(() =>
    readStoredLanguagePreference(),
  );
  const [systemLocale] = useState<SupportedLocale>(() => detectSystemLocale());
  const [locale, setLocale] = useState<ActiveLocale>(() => {
    const initial = resolveEffectiveLocale(readStoredLanguagePreference());
    if (initial === 'en' || initial === 'pseudo' || LOADED_DICTS.has(initial)) {
      activeLocaleState = initial;
      return initial;
    }
    activeLocaleState = 'en';
    return 'en';
  });
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    let cancelled = false;
    const target = resolveEffectiveLocale(preference);
    if (target === 'en' || target === 'pseudo' || LOADED_DICTS.has(target)) {
      setActiveLocaleSync(target);
      setLocale(target);
      setRevision((r) => r + 1);
      return undefined;
    }
    void ensureLocaleLoaded(target)
      .then(() => {
        if (cancelled) return;
        setActiveLocaleSync(target);
        setLocale(target);
        setRevision((r) => r + 1);
      })
      .catch(() => {
        if (cancelled) return;
        setActiveLocaleSync('en');
        setLocale('en');
      });
    return () => {
      cancelled = true;
    };
  }, [preference]);

  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key === null || e.key === LANGUAGE_STORAGE_KEY) {
        setPreferenceState(readStoredLanguagePreference());
      }
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  const setPreference = useCallback((next: LanguagePreference) => {
    if (typeof window !== 'undefined' && window.location.search) {
      try {
        const url = new URL(window.location.href);
        if (url.searchParams.has('lang')) {
          url.searchParams.delete('lang');
          window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`);
        }
      } catch {
        // Ignore URL rewrite errors
      }
    }
    writeStoredLanguagePreference(next);
    setPreferenceState(next);
  }, []);

  const value = useMemo<I18nContextValue>(
    () => ({
      locale,
      preference,
      systemLocale,
      setPreference,
      t: (key, params) => translate(key, params, locale),
      tPlural: (baseKey, count, params) => translatePlural(baseKey, count, params, locale),
      tCategory: (categoryId, fallbackLabel) => translateCategoryLabel(categoryId, fallbackLabel, locale),
    }),
    // revision triggers consumers when an async locale dictionary lands
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [locale, preference, systemLocale, setPreference, revision],
  );

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
};

export function useI18n(): I18nContextValue {
  return useContext(I18nContext);
}
