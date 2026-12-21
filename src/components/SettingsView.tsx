import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Capacitor } from '@capacitor/core';
import {
  AlertTriangle,
  Archive,
  BookOpen,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ClipboardCopy,
  Database,
  FileSearch,
  FolderHeart,
  FolderOpen,
  Globe,
  HardDrive,
  Layers,
  Monitor,
  Moon,
  PenTool,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Sun,
  Trash2,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { COLORING_SHEETS } from '../types/sheets';
import { formatAppVersionDisplay } from '../lib/appVersion';
import { getRecentAppErrors, reportAppError } from '../lib/errorReporter';
import { formatLocalizedNumber, LOCALE_META, useI18n, type LanguagePreference } from '../lib/i18n';
import { clearLineArtMemoryCache } from '../lib/lineArt';
import {
  getMigrationRunnerSnapshot,
  subscribeMigrationStatus,
  type MigrationRunnerSnapshot,
} from '../lib/migrations';
import { getElementAnchor, type NativeStorageLocation, type PopoverAnchor } from '../lib/nativeBridge';
import {
  deleteUnreadablePngItem,
  getLastUnreadablePngItems,
  type UnreadablePngItem,
} from '../lib/pngStore';
import {
  clearRenderCache,
  inspectRenderCacheStats,
  type RenderCacheStats,
} from '../lib/renderCache';
import {
  getSnapshotPrimerSnapshot,
  subscribeSnapshotPrimerStatus,
  type SnapshotPrimerStatusSnapshot,
} from '../lib/snapshotPrimer';
import {
  deleteCorruptJournalRecord,
  getLastUnreadableJournalItems,
  type UnreadableJournalItem,
} from '../lib/storage';
import type { EdgeSliderSide } from '../lib/studioPrefs';
import type { ThemePreference } from '../lib/theme';

export interface SettingsViewProps {
  savedCount: number;
  customTemplateCount: number;
  customCategoryCount: number;
  themePreference: ThemePreference;
  soundEnabled: boolean;
  pencilOnly: boolean;
  edgeSliderSide?: EdgeSliderSide;
  storageLocation?: NativeStorageLocation | null;
  onChangeTheme: (pref: ThemePreference) => void;
  onToggleSound: () => void;
  onTogglePencilOnly: () => void;
  onChangeEdgeSliderSide?: (side: EdgeSliderSide) => void;
  onExportArchive: (anchor?: PopoverAnchor) => Promise<void> | void;
  onAfterClearCache?: () => void;
  onRunMigrations?: () => void;
  onOpenInspector?: () => void;
  onEraseEverything: () => Promise<void>;
  onClose: () => void;
}

function formatByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 KB';
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb < 10 ? kb.toFixed(1) : Math.round(kb)} KB`;
  const mb = kb / 1024;
  return `${mb < 10 ? mb.toFixed(2) : mb.toFixed(1)} MB`;
}

export const SettingsView: React.FC<SettingsViewProps> = ({
  savedCount,
  customTemplateCount,
  customCategoryCount,
  themePreference,
  soundEnabled,
  pencilOnly,
  edgeSliderSide = 'left',
  storageLocation,
  onChangeTheme,
  onToggleSound,
  onTogglePencilOnly,
  onChangeEdgeSliderSide,
  onExportArchive,
  onAfterClearCache,
  onRunMigrations,
  onOpenInspector,
  onEraseEverything,
  onClose,
}) => {
  const { t, tPlural, locale, preference, setPreference, systemLocale } = useI18n();
  const bodyRef = useRef<HTMLDivElement>(null);

  const [cacheStats, setCacheStats] = useState<RenderCacheStats | null>(null);
  const [cacheLoading, setCacheLoading] = useState(true);
  const [clearingCache, setClearingCache] = useState(false);
  const [cacheClearedMessage, setCacheClearedMessage] = useState<string | null>(null);
  const [exportingBackup, setExportingBackup] = useState(false);

  // Storage Health & Diagnostics state
  const [unreadablePngs, setUnreadablePngs] = useState<UnreadablePngItem[]>(() =>
    getLastUnreadablePngItems(),
  );
  const [unreadableJournals, setUnreadableJournals] = useState<UnreadableJournalItem[]>(() =>
    getLastUnreadableJournalItems(),
  );
  const [removingCorruptKey, setRemovingCorruptKey] = useState<string | null>(null);
  const [corruptError, setCorruptError] = useState<string | null>(null);
  const [diagnosticsCopied, setDiagnosticsCopied] = useState(false);
  const [diagnosticsError, setDiagnosticsError] = useState<string | null>(null);
  const copiedDiagTimerRef = useRef<number | null>(null);
  const [migrationSnapshot, setMigrationSnapshot] = useState<MigrationRunnerSnapshot>(() =>
    getMigrationRunnerSnapshot(),
  );
  const [migrationsExpanded, setMigrationsExpanded] = useState<boolean>(
    () => migrationSnapshot.running || migrationSnapshot.totalPending > 0,
  );
  const [primerSnapshot, setPrimerSnapshot] = useState<SnapshotPrimerStatusSnapshot>(() =>
    getSnapshotPrimerSnapshot(),
  );
  const prevPrimerRunningRef = useRef<boolean>(primerSnapshot.running);

  useEffect(() => {
    setMigrationSnapshot(getMigrationRunnerSnapshot());
    return subscribeMigrationStatus((next) => {
      setMigrationSnapshot(next);
      if (next.running || next.totalPending > 0) {
        setMigrationsExpanded(true);
      }
    });
  }, []);

  // Hidden Advanced / Danger Zone state (2-step confirmation)
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [gauntletStage, setGauntletStage] = useState<0 | 1 | 2>(0);
  // Step 1: Spring-loaded slide to arm
  const [sliderValue, setSliderValue] = useState(0);
  const [sliderLocked, setSliderLocked] = useState(false);
  const [sliderHint, setSliderHint] = useState<string | null>(null);
  // Step 2: Type confirmation phrase + confirm erase
  const [typedPhrase, setTypedPhrase] = useState('');
  const [erasingAll, setErasingAll] = useState(false);
  const [eraseError, setEraseError] = useState<string | null>(null);

  const erasingRef = useRef(false);

  const systemMeta = LOCALE_META.find((m) => m.code === systemLocale);
  const selectValue: LanguagePreference =
    preference === 'system' && locale !== 'pseudo' && locale !== systemLocale
      ? locale
      : preference === 'pseudo'
        ? 'system'
        : preference;

  const expectedPhrase = t('settings.erasePhrase');
  const phraseMatches =
    typedPhrase.trim().toLocaleUpperCase() === expectedPhrase.trim().toLocaleUpperCase();

  const refreshCacheStats = useCallback(async () => {
    setCacheLoading(true);
    try {
      const stats = await inspectRenderCacheStats();
      setCacheStats(stats);
    } catch {
      setCacheStats({
        paintSnapshotCount: 0,
        paintSnapshotBytes: 0,
        lineArtCount: 0,
        lineArtBytes: 0,
        totalBytes: 0,
      });
    } finally {
      setCacheLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshCacheStats();
    setUnreadablePngs(getLastUnreadablePngItems());
    setUnreadableJournals(getLastUnreadableJournalItems());
    return () => {
      if (copiedDiagTimerRef.current !== null) {
        window.clearTimeout(copiedDiagTimerRef.current);
      }
    };
  }, [refreshCacheStats]);

  useEffect(() => {
    setPrimerSnapshot(getSnapshotPrimerSnapshot());
    return subscribeSnapshotPrimerStatus((next) => {
      const wasRunning = prevPrimerRunningRef.current;
      prevPrimerRunningRef.current = next.running;
      setPrimerSnapshot(next);
      if ((wasRunning && !next.running) || next.primedCount > 0) {
        void refreshCacheStats();
      }
    });
  }, [refreshCacheStats]);

  useEffect(() => {
    const el = bodyRef.current;
    el?.focus({ preventScroll: true });

    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target;
      if (
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement ||
        target instanceof HTMLButtonElement ||
        target instanceof HTMLAnchorElement ||
        (target instanceof HTMLElement && target.isContentEditable)
      ) {
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const scroller = bodyRef.current;
      if (!scroller) return;

      const pageStep = Math.max(160, Math.round(scroller.clientHeight * 0.85));
      if (e.key === 'PageDown' || (e.code === 'Space' && !e.shiftKey)) {
        e.preventDefault();
        scroller.scrollBy({ top: pageStep, behavior: 'smooth' });
      } else if (e.key === 'PageUp' || (e.code === 'Space' && e.shiftKey)) {
        e.preventDefault();
        scroller.scrollBy({ top: -pageStep, behavior: 'smooth' });
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        scroller.scrollBy({ top: 72 });
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        scroller.scrollBy({ top: -72 });
      } else if (e.key === 'Home') {
        e.preventDefault();
        scroller.scrollTo({ top: 0, behavior: 'smooth' });
      } else if (e.key === 'End') {
        e.preventDefault();
        scroller.scrollTo({ top: scroller.scrollHeight, behavior: 'smooth' });
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const resetGauntlet = useCallback(() => {
    setGauntletStage(0);
    setSliderValue(0);
    setSliderLocked(false);
    setSliderHint(null);
    setTypedPhrase('');
    setEraseError(null);
  }, []);

  const handleClearCache = useCallback(async () => {
    if (clearingCache) return;
    setClearingCache(true);
    setCacheClearedMessage(null);
    try {
      const result = await clearRenderCache();
      clearLineArtMemoryCache();
      onAfterClearCache?.();
      await refreshCacheStats();
      setCacheClearedMessage(
        result.freedBytes > 0
          ? t('settings.cacheClearedFreed', { size: formatByteSize(result.freedBytes) })
          : t('settings.cacheClearedEmpty'),
      );
    } catch (err) {
      reportAppError('Clear render cache', err);
      setCacheClearedMessage(t('settings.cacheClearFailed'));
    } finally {
      setClearingCache(false);
    }
  }, [clearingCache, onAfterClearCache, refreshCacheStats, t]);

  const handleRemoveUnreadablePng = useCallback(
    async (item: UnreadablePngItem) => {
      const key = `${item.source}:${item.filename}`;
      if (removingCorruptKey) return;
      setRemovingCorruptKey(key);
      setCorruptError(null);
      try {
        await deleteUnreadablePngItem(item);
        setUnreadablePngs(getLastUnreadablePngItems());
      } catch (err) {
        reportAppError('Remove unreadable PNG', err);
        setCorruptError(t('settings.removeCorruptFailed'));
      } finally {
        setRemovingCorruptKey(null);
      }
    },
    [removingCorruptKey, t],
  );

  const handleRemoveUnreadableJournal = useCallback(
    async (item: UnreadableJournalItem) => {
      const key = `journal:${item.id}`;
      if (removingCorruptKey) return;
      setRemovingCorruptKey(key);
      setCorruptError(null);
      try {
        await deleteCorruptJournalRecord(item.id);
        setUnreadableJournals(getLastUnreadableJournalItems());
      } catch (err) {
        reportAppError('Remove unreadable journal record', err);
        setCorruptError(t('settings.removeCorruptFailed'));
      } finally {
        setRemovingCorruptKey(null);
      }
    },
    [removingCorruptKey, t],
  );

  const handleCopyDiagnostics = useCallback(async () => {
    setDiagnosticsError(null);
    try {
      const versionInfo = formatAppVersionDisplay();
      let storageEstimate: { usage?: number; quota?: number } | null = null;
      if (typeof navigator !== 'undefined' && typeof navigator.storage?.estimate === 'function') {
        try {
          const est = await navigator.storage.estimate();
          storageEstimate = { usage: est.usage, quota: est.quota };
        } catch {
          storageEstimate = null;
        }
      }
      const recentErrors = getRecentAppErrors().map((entry) => ({
        at: new Date(entry.timestampMs).toISOString(),
        source: entry.source,
        summary: entry.summary,
      }));
      const report = {
        app: 'Color Me Something',
        version: versionInfo.label,
        commit: versionInfo.commit ?? null,
        timestamp: new Date().toISOString(),
        platform: Capacitor.getPlatform(),
        native: Capacitor.isNativePlatform(),
        locale,
        theme: themePreference,
        userAgent: typeof navigator !== 'undefined' ? navigator.userAgent : null,
        library: {
          savedCount,
          customTemplateCount,
          customCategoryCount,
          storageFolder: storageLocation?.label ?? null,
        },
        storageEstimate,
        renderCache: cacheStats,
        unreadableFiles: {
          pngs: unreadablePngs,
          journals: unreadableJournals,
        },
        migrations: migrationSnapshot,
        snapshotPrimer: primerSnapshot,
        recentErrors,
      };
      const text = JSON.stringify(report, null, 2);
      if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) {
        throw new Error('Clipboard API unavailable');
      }
      await navigator.clipboard.writeText(text);
      setDiagnosticsCopied(true);
      if (copiedDiagTimerRef.current !== null) {
        window.clearTimeout(copiedDiagTimerRef.current);
      }
      copiedDiagTimerRef.current = window.setTimeout(() => {
        setDiagnosticsCopied(false);
        copiedDiagTimerRef.current = null;
      }, 2200);
    } catch (err) {
      reportAppError('Copy diagnostics', err);
      setDiagnosticsError(t('settings.copyDiagnosticsFailed'));
    }
  }, [
    cacheStats,
    customCategoryCount,
    customTemplateCount,
    locale,
    migrationSnapshot,
    primerSnapshot,
    savedCount,
    storageLocation,
    t,
    themePreference,
    unreadableJournals,
    unreadablePngs,
  ]);

  const totalUnreadableCount = unreadablePngs.length + unreadableJournals.length;

  const handleExportClick = useCallback(
    async (anchor?: PopoverAnchor) => {
      if (exportingBackup) return;
      setExportingBackup(true);
      try {
        await onExportArchive(anchor);
      } finally {
        setExportingBackup(false);
      }
    },
    [exportingBackup, onExportArchive],
  );

  const executeEraseEverything = useCallback(async () => {
    if (erasingRef.current) return;
    erasingRef.current = true;
    setErasingAll(true);
    setEraseError(null);
    try {
      await onEraseEverything();
    } catch (err) {
      reportAppError('Erase everything', err);
      erasingRef.current = false;
      setErasingAll(false);
      setEraseError(err instanceof Error ? err.message : t('about.clearFailed'));
    }
  }, [onEraseEverything, t]);

  const handleSliderChange = (nextVal: number) => {
    if (sliderLocked) return;
    setSliderHint(null);
    if (nextVal >= 95) {
      setSliderValue(100);
      setSliderLocked(true);
    } else {
      setSliderValue(nextVal);
    }
  };

  const handleSliderRelease = () => {
    if (sliderLocked) return;
    if (sliderValue < 95 && sliderValue > 0) {
      setSliderValue(0);
      setSliderHint(t('settings.gauntletSliderSnapBack'));
    }
  };

  return (
    <div className="gallery-view settings-view" role="region" aria-label={t('settings.regionAria')}>
      <header className="gallery-header">
        <div className="gallery-header-inner">
          <h1 className="gallery-title">{t('settings.title')}</h1>
          <div className="gallery-header-right">
            <button
              type="button"
              className="gallery-done-btn"
              onClick={onClose}
              aria-label={t('gallery.backToDrawing')}
            >
              {t('common.done')}
            </button>
          </div>
        </div>
      </header>

      <div ref={bodyRef} className="gallery-body" tabIndex={-1}>
        <div className="gallery-inner settings-inner">
          {/* Preferences */}
          <section className="settings-section" aria-labelledby="settings-prefs-heading">
            <h2 id="settings-prefs-heading" className="settings-group-heading">
              {t('settings.preferencesHeading')}
            </h2>
            <div className="settings-group-card">
              <div className="settings-row">
                <div className="settings-row-leading">
                  <span className="settings-row-icon" aria-hidden="true">
                    <Globe size={16} />
                  </span>
                  <div className="settings-row-copy">
                    <label htmlFor="settings-lang-select" className="settings-row-title">
                      {t('common.language')}
                    </label>
                    <span className="settings-row-sub">{t('settings.languageDesc')}</span>
                  </div>
                </div>
                <select
                  id="settings-lang-select"
                  className="settings-select"
                  value={selectValue}
                  onChange={(e) => setPreference(e.target.value as LanguagePreference)}
                  aria-label={t('common.language')}
                >
                  <option value="system">
                    {t('common.systemLanguage', {
                      language: systemMeta?.nativeName ?? 'English',
                    })}
                  </option>
                  {LOCALE_META.map((item) => (
                    <option key={item.code} value={item.code}>
                      {item.nativeName}
                    </option>
                  ))}
                </select>
              </div>

              <div className="settings-row">
                <div className="settings-row-leading">
                  <span className="settings-row-icon" aria-hidden="true">
                    {themePreference === 'dark' ? (
                      <Moon size={16} />
                    ) : themePreference === 'light' ? (
                      <Sun size={16} />
                    ) : (
                      <Monitor size={16} />
                    )}
                  </span>
                  <div className="settings-row-copy">
                    <span className="settings-row-title">{t('settings.appearance')}</span>
                    <span className="settings-row-sub">{t('settings.appearanceDesc')}</span>
                  </div>
                </div>
                <div
                  className="settings-segmented"
                  role="radiogroup"
                  aria-label={t('settings.appearance')}
                >
                  {(
                    [
                      ['system', t('settings.themeSystem')],
                      ['light', t('settings.themeLight')],
                      ['dark', t('settings.themeDark')],
                    ] as const
                  ).map(([val, label]) => (
                    <button
                      key={val}
                      type="button"
                      role="radio"
                      aria-checked={themePreference === val}
                      className={`settings-seg-btn ${themePreference === val ? 'active' : ''}`}
                      onClick={() => onChangeTheme(val)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              <button
                type="button"
                className="settings-row settings-row-btn"
                role="switch"
                aria-checked={soundEnabled}
                onClick={onToggleSound}
              >
                <div className="settings-row-leading">
                  <span className="settings-row-icon" aria-hidden="true">
                    {soundEnabled ? <Volume2 size={16} /> : <VolumeX size={16} />}
                  </span>
                  <div className="settings-row-copy">
                    <span className="settings-row-title">{t('menu.sounds')}</span>
                    <span className="settings-row-sub">{t('settings.soundsDesc')}</span>
                  </div>
                </div>
                <span className={`menu-switch ${soundEnabled ? 'on' : ''}`} aria-hidden="true" />
              </button>

              <button
                type="button"
                className="settings-row settings-row-btn"
                role="switch"
                aria-checked={pencilOnly}
                onClick={onTogglePencilOnly}
              >
                <div className="settings-row-leading">
                  <span className="settings-row-icon" aria-hidden="true">
                    <PenTool size={16} />
                  </span>
                  <div className="settings-row-copy">
                    <span className="settings-row-title">{t('menu.pencilOnly')}</span>
                    <span className="settings-row-sub">{t('settings.pencilOnlyDesc')}</span>
                  </div>
                </div>
                <span className={`menu-switch ${pencilOnly ? 'on' : ''}`} aria-hidden="true" />
              </button>

              {onChangeEdgeSliderSide && (
                <div className="settings-row">
                  <div className="settings-row-leading">
                    <span className="settings-row-icon" aria-hidden="true">
                      <Layers size={16} />
                    </span>
                    <div className="settings-row-copy">
                      <span className="settings-row-title">{t('settings.sliderSide')}</span>
                      <span className="settings-row-sub">{t('settings.sliderSideDesc')}</span>
                    </div>
                  </div>
                  <div
                    className="settings-theme-seg"
                    role="radiogroup"
                    aria-label={t('settings.sliderSide')}
                  >
                    {(['left', 'right'] as const).map((side) => (
                      <button
                        key={side}
                        type="button"
                        role="radio"
                        aria-checked={edgeSliderSide === side}
                        className={`settings-theme-pill ${edgeSliderSide === side ? 'active' : ''}`}
                        onClick={() => onChangeEdgeSliderSide(side)}
                      >
                        {side === 'left' ? t('settings.sliderLeft') : t('settings.sliderRight')}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </section>

          {/* Library & Backup */}
          <section className="settings-section" aria-labelledby="settings-library-heading">
            <h2 id="settings-library-heading" className="settings-group-heading">
              {t('settings.libraryHeading')}
            </h2>
            <div className="settings-group-card">
              <div className="settings-row">
                <div className="settings-row-leading">
                  <span className="settings-row-icon" aria-hidden="true">
                    <FolderHeart size={16} />
                  </span>
                  <div className="settings-row-copy">
                    <span className="settings-row-title">{t('settings.myBookPages')}</span>
                    <span className="settings-row-sub">{t('settings.myBookPagesDesc')}</span>
                  </div>
                </div>
                <span className="settings-row-value">
                  {formatLocalizedNumber(savedCount, locale)}
                </span>
              </div>

              <div className="settings-row">
                <div className="settings-row-leading">
                  <span className="settings-row-icon" aria-hidden="true">
                    <Sparkles size={16} />
                  </span>
                  <div className="settings-row-copy">
                    <span className="settings-row-title">{t('settings.customTemplates')}</span>
                    <span className="settings-row-sub">
                      {customCategoryCount > 0
                        ? tPlural('settings.customCategoriesSub', customCategoryCount)
                        : t('settings.customTemplatesDesc')}
                    </span>
                  </div>
                </div>
                <span className="settings-row-value">
                  {formatLocalizedNumber(customTemplateCount, locale)}
                </span>
              </div>

              <div className="settings-row">
                <div className="settings-row-leading">
                  <span className="settings-row-icon" aria-hidden="true">
                    <BookOpen size={16} />
                  </span>
                  <div className="settings-row-copy">
                    <span className="settings-row-title">{t('settings.catalogPages')}</span>
                    <span className="settings-row-sub">{t('settings.catalogPagesDesc')}</span>
                  </div>
                </div>
                <span className="settings-row-value">
                  {formatLocalizedNumber(COLORING_SHEETS.length, locale)}
                </span>
              </div>

              {storageLocation && (
                <div className="settings-row">
                  <div className="settings-row-leading">
                    <span className="settings-row-icon" aria-hidden="true">
                      <FolderOpen size={16} />
                    </span>
                    <div className="settings-row-copy">
                      <span className="settings-row-title">{t('settings.storageFolder')}</span>
                      <span className="settings-row-sub">{storageLocation.label}</span>
                    </div>
                  </div>
                </div>
              )}

              <div className="settings-row settings-action-row">
                <div className="settings-row-leading">
                  <span className="settings-row-icon accent" aria-hidden="true">
                    <Archive size={16} />
                  </span>
                  <div className="settings-row-copy">
                    <span className="settings-row-title">{t('settings.exportBackupTitle')}</span>
                    <span className="settings-row-sub">{t('settings.exportBackupDesc')}</span>
                  </div>
                </div>
                <button
                  type="button"
                  className="settings-action-btn primary"
                  disabled={exportingBackup || (savedCount === 0 && customTemplateCount === 0)}
                  onClick={(e) => {
                    void handleExportClick(getElementAnchor(e.currentTarget));
                  }}
                >
                  <Archive size={14} aria-hidden="true" />
                  <span>
                    {exportingBackup
                      ? t('settings.exportingBackup')
                      : t('settings.exportBackupBtn')}
                  </span>
                </button>
              </div>
            </div>
          </section>

          {/* Render Cache */}
          <section className="settings-section" aria-labelledby="settings-cache-heading">
            <h2 id="settings-cache-heading" className="settings-group-heading">
              {t('settings.cacheHeading')}
            </h2>
            <div className="settings-group-card">
              <div className="settings-row">
                <div className="settings-row-leading">
                  <span className="settings-row-icon" aria-hidden="true">
                    <Layers size={16} />
                  </span>
                  <div className="settings-row-copy">
                    <span className="settings-row-title">{t('settings.paintSnapshots')}</span>
                    <span className="settings-row-sub">
                      {primerSnapshot.running
                        ? t('settings.paintSnapshotsPriming', {
                            done: formatLocalizedNumber(primerSnapshot.completedCount, locale),
                            total: formatLocalizedNumber(primerSnapshot.totalTargets, locale),
                          })
                        : t('settings.paintSnapshotsDesc')}
                    </span>
                  </div>
                </div>
                <span className="settings-row-value">
                  {cacheLoading || !cacheStats
                    ? '...'
                    : `${formatLocalizedNumber(cacheStats.paintSnapshotCount, locale)} (${formatByteSize(cacheStats.paintSnapshotBytes)})`}
                </span>
              </div>

              <div className="settings-row">
                <div className="settings-row-leading">
                  <span className="settings-row-icon" aria-hidden="true">
                    <Database size={16} />
                  </span>
                  <div className="settings-row-copy">
                    <span className="settings-row-title">{t('settings.lineArtCache')}</span>
                    <span className="settings-row-sub">{t('settings.lineArtCacheDesc')}</span>
                  </div>
                </div>
                <span className="settings-row-value">
                  {cacheLoading || !cacheStats
                    ? '...'
                    : `${formatLocalizedNumber(cacheStats.lineArtCount, locale)} (${formatByteSize(cacheStats.lineArtBytes)})`}
                </span>
              </div>

              <div className="settings-row settings-action-row">
                <div className="settings-row-leading">
                  <span className="settings-row-icon" aria-hidden="true">
                    <HardDrive size={16} />
                  </span>
                  <div className="settings-row-copy">
                    <span className="settings-row-title">
                      {t('settings.clearCacheTitle')}
                      {cacheStats && !cacheLoading && (
                        <span className="settings-inline-size">
                          {formatByteSize(cacheStats.totalBytes)}
                        </span>
                      )}
                    </span>
                    <span className="settings-row-sub">{t('settings.clearCacheDesc')}</span>
                  </div>
                </div>
                <button
                  type="button"
                  className="settings-action-btn"
                  disabled={clearingCache || cacheLoading}
                  onClick={() => {
                    void handleClearCache();
                  }}
                >
                  <span>
                    {clearingCache ? t('settings.clearingCache') : t('settings.clearCacheBtn')}
                  </span>
                </button>
              </div>

              {cacheClearedMessage && (
                <div className="settings-status-banner" role="status">
                  <CheckCircle2 size={15} aria-hidden="true" />
                  <span>{cacheClearedMessage}</span>
                </div>
              )}
            </div>
          </section>

          {/* Storage Health & Diagnostics */}
          <section className="settings-section" aria-labelledby="settings-diagnostics-heading">
            <h2 id="settings-diagnostics-heading" className="settings-group-heading">
              {t('settings.diagnosticsHeading')}
            </h2>
            <div className="settings-group-card">
              <div className="settings-row">
                <div className="settings-row-leading">
                  <span
                    className={`settings-row-icon ${totalUnreadableCount > 0 ? 'warning' : 'healthy'}`}
                    aria-hidden="true"
                  >
                    {totalUnreadableCount > 0 ? (
                      <AlertTriangle size={16} />
                    ) : (
                      <ShieldCheck size={16} />
                    )}
                  </span>
                  <div className="settings-row-copy">
                    <span className="settings-row-title">{t('settings.storageHealthTitle')}</span>
                    <span className="settings-row-sub">
                      {totalUnreadableCount === 0
                        ? t('settings.storageHealthOk')
                        : tPlural('settings.storageHealthIssues', totalUnreadableCount)}
                    </span>
                  </div>
                </div>
                <span
                  className={`settings-health-badge ${totalUnreadableCount > 0 ? 'warning' : 'healthy'}`}
                >
                  {totalUnreadableCount === 0
                    ? t('settings.storageHealthOkBadge')
                    : formatLocalizedNumber(totalUnreadableCount, locale)}
                </span>
              </div>

              {totalUnreadableCount > 0 && (
                <div className="settings-corrupt-list" role="list">
                  {unreadablePngs.map((item) => {
                    const key = `${item.source}:${item.filename}`;
                    return (
                      <div key={key} className="settings-corrupt-item" role="listitem">
                        <div className="settings-corrupt-info">
                          <code className="settings-corrupt-name">{item.filename}</code>
                          <span className="settings-corrupt-meta">
                            {item.source.toUpperCase()}
                            {item.byteSize > 0 ? ` · ${formatByteSize(item.byteSize)}` : ''} ·{' '}
                            {item.reason}
                          </span>
                        </div>
                        <button
                          type="button"
                          className="settings-action-btn danger-outline settings-corrupt-remove"
                          disabled={removingCorruptKey !== null}
                          onClick={() => {
                            void handleRemoveUnreadablePng(item);
                          }}
                        >
                          <Trash2 size={13} aria-hidden="true" />
                          <span>{t('confirm.remove')}</span>
                        </button>
                      </div>
                    );
                  })}
                  {unreadableJournals.map((item) => {
                    const key = `journal:${item.id}`;
                    return (
                      <div key={key} className="settings-corrupt-item" role="listitem">
                        <div className="settings-corrupt-info">
                          <code className="settings-corrupt-name">{item.id}</code>
                          <span className="settings-corrupt-meta">
                            {'JOURNAL'} · {item.reason}
                          </span>
                        </div>
                        <button
                          type="button"
                          className="settings-action-btn danger-outline settings-corrupt-remove"
                          disabled={removingCorruptKey !== null}
                          onClick={() => {
                            void handleRemoveUnreadableJournal(item);
                          }}
                        >
                          <Trash2 size={13} aria-hidden="true" />
                          <span>{t('confirm.remove')}</span>
                        </button>
                      </div>
                    );
                  })}
                  {corruptError && (
                    <p className="about-confirm-error" role="alert">
                      {corruptError}
                    </p>
                  )}
                </div>
              )}

              <div className="settings-row settings-migration-row">
                <button
                  type="button"
                  className="settings-migration-toggle"
                  aria-expanded={migrationsExpanded}
                  onClick={() => setMigrationsExpanded((prev) => !prev)}
                >
                  <div className="settings-row-leading">
                    <span
                      className={`settings-row-icon ${
                        migrationSnapshot.running
                          ? 'running'
                          : migrationSnapshot.totalPending > 0
                            ? 'warning'
                            : 'healthy'
                      }`}
                      aria-hidden="true"
                    >
                      {migrationSnapshot.running ? (
                        <RefreshCw size={16} className="settings-spin" />
                      ) : migrationSnapshot.totalPending > 0 ? (
                        <AlertTriangle size={16} />
                      ) : (
                        <CheckCircle2 size={16} />
                      )}
                    </span>
                    <div className="settings-row-copy">
                      <span className="settings-row-title">{t('settings.migrationsTitle')}</span>
                      <span className="settings-row-sub">
                        {migrationSnapshot.running
                          ? t('settings.migrationsRunning', {
                              remaining: formatLocalizedNumber(
                                migrationSnapshot.totalPending,
                                locale,
                              ),
                            })
                          : migrationSnapshot.totalPending > 0
                            ? tPlural(
                                'settings.migrationsPending',
                                migrationSnapshot.totalPending,
                              )
                            : t('settings.migrationsUpToDate', {
                                count: formatLocalizedNumber(
                                  migrationSnapshot.steps.length,
                                  locale,
                                ),
                              })}
                      </span>
                    </div>
                  </div>
                  <span className="settings-migration-trailing">
                    <span
                      className={`settings-health-badge ${
                        migrationSnapshot.running
                          ? 'running'
                          : migrationSnapshot.totalPending > 0
                            ? 'warning'
                            : 'healthy'
                      }`}
                    >
                      {migrationSnapshot.running
                        ? t('settings.migrationsBadgeRunning')
                        : migrationSnapshot.totalPending > 0
                          ? t('settings.migrationsBadgePending', {
                              count: formatLocalizedNumber(
                                migrationSnapshot.totalPending,
                                locale,
                              ),
                            })
                          : t('settings.migrationsBadgeUpToDate')}
                    </span>
                    {migrationsExpanded ? (
                      <ChevronDown size={15} className="settings-migration-chevron" aria-hidden="true" />
                    ) : (
                      <ChevronRight size={15} className="settings-migration-chevron" aria-hidden="true" />
                    )}
                  </span>
                </button>
              </div>

              {migrationsExpanded && (
                <div className="settings-migration-list" role="list">
                  {migrationSnapshot.steps.map((step) => {
                    const statusLabelKey = {
                      idle: 'settings.migrationsStatusIdle',
                      pending: 'settings.migrationsStatusPending',
                      running: 'settings.migrationsStatusRunning',
                      completed: 'settings.migrationsStatusDone',
                      partial: 'settings.migrationsStatusPartial',
                    } as const;
                    const statusBadgeTone =
                      step.status === 'running'
                        ? 'running'
                        : step.status === 'pending' || step.status === 'partial'
                          ? 'warning'
                          : step.status === 'completed'
                            ? 'healthy'
                            : 'neutral';
                    const metaParts: string[] = [];
                    if (step.migratedCount > 0) {
                      metaParts.push(
                        tPlural('settings.migrationsMigratedCount', step.migratedCount),
                      );
                    }
                    if (step.pendingCount > 0) {
                      metaParts.push(
                        tPlural('settings.migrationsRemainingCount', step.pendingCount),
                      );
                    }
                    if (step.lastCompletedAtMs) {
                      try {
                        metaParts.push(
                          new Intl.DateTimeFormat(locale, {
                            dateStyle: 'medium',
                            timeStyle: 'short',
                          }).format(new Date(step.lastCompletedAtMs)),
                        );
                      } catch {
                        // Ignore Intl locale errors
                      }
                    }
                    return (
                      <div key={step.id} className="settings-migration-item" role="listitem">
                        <div className="settings-migration-info">
                          <code className="settings-corrupt-name">{step.id}</code>
                          <span className="settings-corrupt-meta">{step.description}</span>
                          {metaParts.length > 0 && (
                            <span className="settings-corrupt-meta">{metaParts.join(' · ')}</span>
                          )}
                          {step.failures.length > 0 && (
                            <div className="settings-migration-failures">
                              {step.failures.map((failure) => (
                                <div
                                  key={`${step.id}:${failure.id}`}
                                  className="settings-migration-failure-row"
                                >
                                  <code className="settings-migration-failure-id">
                                    {failure.label}
                                    {failure.detail && failure.detail !== failure.label
                                      ? ` (${failure.detail})`
                                      : ''}
                                  </code>
                                  <span className="settings-migration-failure-reason">
                                    {failure.reason}
                                  </span>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                        <span className={`settings-health-badge ${statusBadgeTone}`}>
                          {t(statusLabelKey[step.status])}
                        </span>
                      </div>
                    );
                  })}
                  {migrationSnapshot.totalPending > 0 &&
                    !migrationSnapshot.running &&
                    onRunMigrations && (
                      <div className="settings-migration-actions">
                        <button
                          type="button"
                          className="settings-action-btn"
                          onClick={onRunMigrations}
                        >
                          <RefreshCw size={14} aria-hidden="true" />
                          <span>{t('settings.migrationsRunNowBtn')}</span>
                        </button>
                      </div>
                    )}
                </div>
              )}

              <div className="settings-row settings-action-row">
                <div className="settings-row-leading">
                  <span className="settings-row-icon" aria-hidden="true">
                    <ClipboardCopy size={16} />
                  </span>
                  <div className="settings-row-copy">
                    <span className="settings-row-title">{t('settings.diagnosticsTitle')}</span>
                    <span className="settings-row-sub">{t('settings.diagnosticsDesc')}</span>
                  </div>
                </div>
                <button
                  type="button"
                  className="settings-action-btn"
                  onClick={() => {
                    void handleCopyDiagnostics();
                  }}
                >
                  {diagnosticsCopied ? (
                    <Check size={14} aria-hidden="true" />
                  ) : (
                    <ClipboardCopy size={14} aria-hidden="true" />
                  )}
                  <span>
                    {diagnosticsCopied
                      ? t('settings.copiedDiagnostics')
                      : t('settings.copyDiagnosticsBtn')}
                  </span>
                </button>
              </div>

              {diagnosticsError && (
                <div className="settings-status-banner warning" role="alert">
                  <AlertTriangle size={15} aria-hidden="true" />
                  <span>{diagnosticsError}</span>
                </div>
              )}

              {onOpenInspector && (
                <div className="settings-row settings-action-row">
                  <div className="settings-row-leading">
                    <span className="settings-row-icon" aria-hidden="true">
                      <FileSearch size={16} />
                    </span>
                    <div className="settings-row-copy">
                      <span className="settings-row-title">{t('settings.inspectorTitle')}</span>
                      <span className="settings-row-sub">{t('settings.inspectorDesc')}</span>
                    </div>
                  </div>
                  <button
                    type="button"
                    className="settings-action-btn"
                    onClick={onOpenInspector}
                  >
                    <FileSearch size={14} aria-hidden="true" />
                    <span>{t('settings.openInspectorBtn')}</span>
                  </button>
                </div>
              )}
            </div>
          </section>

          {/* Quietly tucked-away Advanced / Erase Everything section */}
          <section className="settings-section settings-advanced-section">
            <button
              type="button"
              className={`settings-advanced-toggle ${advancedOpen ? 'open' : ''}`}
              aria-expanded={advancedOpen}
              onClick={() => {
                setAdvancedOpen((prev) => {
                  if (prev) resetGauntlet();
                  return !prev;
                });
              }}
            >
              <span className="settings-advanced-toggle-label">{t('settings.advancedToggle')}</span>
              {advancedOpen ? (
                <ChevronDown size={15} aria-hidden="true" />
              ) : (
                <ChevronRight size={15} aria-hidden="true" />
              )}
            </button>

            {advancedOpen && (
              <div className="settings-group-card settings-danger-panel">
                <div className="settings-danger-intro">
                  <div className="settings-danger-heading">
                    <ShieldAlert size={17} aria-hidden="true" />
                    <h3>{t('settings.eraseAllHeading')}</h3>
                  </div>
                  <p className="settings-danger-body">
                    {t('settings.eraseAllDesc', {
                      drawings: formatLocalizedNumber(savedCount, locale),
                      templates: formatLocalizedNumber(customTemplateCount, locale),
                    })}
                  </p>
                </div>

                {gauntletStage === 0 ? (
                  <div className="settings-danger-actions">
                    <button
                      type="button"
                      className="settings-action-btn"
                      disabled={exportingBackup || (savedCount === 0 && customTemplateCount === 0)}
                      onClick={(e) => {
                        void handleExportClick(getElementAnchor(e.currentTarget));
                      }}
                    >
                      <Archive size={14} aria-hidden="true" />
                      <span>{t('settings.exportBackupFirst')}</span>
                    </button>
                    <button
                      type="button"
                      className="settings-action-btn danger-outline"
                      onClick={() => setGauntletStage(1)}
                    >
                      <Trash2 size={14} aria-hidden="true" />
                      <span>{t('settings.startEraseBtn')}</span>
                    </button>
                  </div>
                ) : (
                  <div className="settings-gauntlet" role="region" aria-live="polite">
                    <div className="settings-gauntlet-header">
                      <span className="settings-gauntlet-step">
                        {t('settings.gauntletStepOf', { step: gauntletStage, total: 2 })}
                      </span>
                      <div className="settings-gauntlet-dots" aria-hidden="true">
                        {[1, 2].map((n) => (
                          <span
                            key={n}
                            className={`settings-gauntlet-dot ${
                              n < gauntletStage
                                ? 'done'
                                : n === gauntletStage
                                  ? 'current'
                                  : ''
                            }`}
                          />
                        ))}
                      </div>
                    </div>

                    {/* Step 1: Spring-loaded slide to arm */}
                    {gauntletStage === 1 && (
                      <div className="settings-gauntlet-body">
                        <div className={`settings-arm-slider-wrap ${sliderLocked ? 'locked' : ''}`}>
                          <div className="settings-arm-slider-label">
                            <span>
                              {sliderLocked
                                ? t('settings.gauntletSliderArmed')
                                : t('settings.gauntletSliderPrompt')}
                            </span>
                            <span className="settings-arm-slider-pct">{sliderValue}%</span>
                          </div>
                          <div className="settings-arm-slider-track">
                            <div
                              className="settings-arm-slider-fill"
                              style={{ width: `${sliderValue}%` }}
                              aria-hidden="true"
                            />
                            <input
                              type="range"
                              min={0}
                              max={100}
                              step={1}
                              value={sliderValue}
                              disabled={sliderLocked}
                              aria-label={t('settings.gauntletSliderPrompt')}
                              className="settings-arm-slider-input"
                              onChange={(e) => handleSliderChange(Number(e.target.value))}
                              onPointerUp={handleSliderRelease}
                              onMouseUp={handleSliderRelease}
                              onTouchEnd={handleSliderRelease}
                              onBlur={handleSliderRelease}
                            />
                          </div>
                          {sliderHint && (
                            <p className="settings-gauntlet-hint" role="status">
                              {sliderHint}
                            </p>
                          )}
                        </div>

                        <div className="settings-gauntlet-footer">
                          <button
                            type="button"
                            className="settings-action-btn"
                            onClick={resetGauntlet}
                          >
                            {t('settings.cancelKeepArt')}
                          </button>
                          <button
                            type="button"
                            className="settings-action-btn danger-outline"
                            disabled={!sliderLocked}
                            onClick={() => setGauntletStage(2)}
                          >
                            <span>{t('settings.gauntletContinue')}</span>
                          </button>
                        </div>
                      </div>
                    )}

                    {/* Step 2: Type the confirmation phrase & confirm */}
                    {gauntletStage === 2 && (
                      <div className="settings-gauntlet-body">
                        <p className="settings-gauntlet-prompt">
                          {t('settings.gauntletStage3Title')}
                        </p>
                        <div className="settings-phrase-target">
                          <code>{expectedPhrase}</code>
                        </div>
                        <div className="settings-phrase-input-wrap">
                          <input
                            type="text"
                            className={`settings-phrase-input ${phraseMatches ? 'matched' : ''}`}
                            value={typedPhrase}
                            disabled={erasingAll}
                            onChange={(e) => setTypedPhrase(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' && phraseMatches && !erasingAll) {
                                e.preventDefault();
                                void executeEraseEverything();
                              }
                            }}
                            placeholder={expectedPhrase}
                            autoComplete="off"
                            autoCorrect="off"
                            spellCheck={false}
                            aria-label={t('settings.gauntletStage3Title')}
                          />
                          {phraseMatches && (
                            <span className="settings-phrase-check" aria-hidden="true">
                              <Check size={15} />
                            </span>
                          )}
                        </div>
                        {eraseError && (
                          <p className="about-confirm-error" role="alert">
                            {eraseError}
                          </p>
                        )}
                        <div className="settings-gauntlet-footer">
                          <button
                            type="button"
                            className="settings-action-btn"
                            disabled={erasingAll}
                            onClick={resetGauntlet}
                          >
                            {t('settings.cancelKeepArt')}
                          </button>
                          <button
                            type="button"
                            className="settings-action-btn danger-solid"
                            disabled={!phraseMatches || erasingAll}
                            onClick={() => {
                              void executeEraseEverything();
                            }}
                          >
                            <Trash2 size={14} aria-hidden="true" />
                            <span>
                              {erasingAll ? t('about.clearing') : t('settings.eraseAllHeading')}
                            </span>
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
};
