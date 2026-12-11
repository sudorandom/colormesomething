import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  ExternalLink,
  Globe,
  Heart,
  Palette,
  ShieldCheck,
  Smartphone,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { COLORING_SHEETS } from '../types/sheets';
import { groupSheetCredits } from '../lib/sheetCredits';
import { detectVisitorMobilePlatform } from '../lib/betaLinks';
import { formatAppVersionDisplay } from '../lib/appVersion';
import { reportAppError } from '../lib/errorReporter';
import { LOCALE_META, useI18n, type LanguagePreference } from '../lib/i18n';
import {
  clearAllWebAppData,
  getStaticSitePageUrl,
  isWebBrowserRuntime,
} from '../lib/webDataReset';
import { BetaStoreBadges } from './BetaStoreBadges';

interface AboutViewProps {
  savedCount?: number;
  initialSection?: 'credits';
  onBeforeClearWebData?: () => void;
  onOpenGuide?: () => void;
  onOpenBeta?: () => void;
  onClose: () => void;
}

export const AboutView: React.FC<AboutViewProps> = ({
  savedCount = 0,
  initialSection,
  onBeforeClearWebData,
  onOpenGuide,
  onOpenBeta,
  onClose,
}) => {
  const { t, tPlural, locale, preference, setPreference, systemLocale } = useI18n();
  const bodyRef = useRef<HTMLDivElement>(null);
  const creditsSectionRef = useRef<HTMLElement>(null);
  const creditGroups = useMemo(() => groupSheetCredits(COLORING_SHEETS), [locale]);
  const isWeb = isWebBrowserRuntime();
  const visitorPlatform = detectVisitorMobilePlatform();
  const versionInfo = formatAppVersionDisplay();
  const [confirmingReset, setConfirmingReset] = useState(false);
  const [resetAcknowledged, setResetAcknowledged] = useState(false);
  const [clearingData, setClearingData] = useState(false);
  const [resetError, setResetError] = useState<string | null>(null);
  const systemMeta = LOCALE_META.find((m) => m.code === systemLocale);
  const selectValue: LanguagePreference =
    preference === 'system' && locale !== 'pseudo' && locale !== systemLocale
      ? locale
      : preference === 'pseudo'
        ? 'system'
        : preference;

  const handleConfirmClearWebData = async () => {
    if (!resetAcknowledged || clearingData) return;
    setClearingData(true);
    setResetError(null);
    try {
      onBeforeClearWebData?.();
      await clearAllWebAppData();
      window.location.replace('/');
    } catch (err) {
      reportAppError('Reset data', err);
      setResetError(err instanceof Error ? err.message : t('about.clearFailed'));
      setClearingData(false);
    }
  };

  useEffect(() => {
    if (initialSection === 'credits' && creditsSectionRef.current) {
      requestAnimationFrame(() => {
        creditsSectionRef.current?.scrollIntoView({ behavior: 'auto', block: 'start' });
      });
    }
  }, [initialSection]);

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

  return (
    <div className="gallery-view about-view" role="region" aria-label={t('about.regionAria')}>
      <header className="gallery-header">
        <div className="gallery-header-inner">
          <h1 className="gallery-title">{t('about.title')}</h1>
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
        <div className="gallery-inner about-inner">
          <section className="about-hero">
            <img src="/icon-192.png" alt={t('common.appName')} className="about-hero-icon" />
            <div className="about-hero-text">
              <div className="about-hero-heading">
                <h2 className="about-hero-title">{t('common.appName')}</h2>
                {versionInfo.commitUrl ? (
                  <a
                    href={versionInfo.commitUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="about-version-badge"
                    title={versionInfo.commit ?? undefined}
                  >
                    <code>{versionInfo.label}</code>
                  </a>
                ) : (
                  <span className="about-version-badge">
                    <code>{versionInfo.label}</code>
                  </span>
                )}
              </div>
              <p className="about-hero-subtitle">
                {isWeb ? t('about.subtitleWeb') : t('about.subtitleApp')}
              </p>
            </div>
          </section>

          <section className="about-card about-lang-card" aria-label={t('common.language')}>
            <div className="about-lang-row">
              <label htmlFor="about-lang-select" className="about-lang-label">
                <Globe size={16} aria-hidden="true" />
                <span>{t('common.language')}</span>
              </label>
              <select
                id="about-lang-select"
                className="about-lang-select"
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
          </section>

          {isWeb && (
            <section className="about-card about-beta-card" aria-label={t('about.betaHeading')}>
              <h3 className="about-section-title">
                <Smartphone size={16} aria-hidden="true" />
                <span>{t('about.betaHeading')}</span>
              </h3>
              <p>{t('about.betaBody')}</p>
              <BetaStoreBadges size="compact" highlightPlatform={visitorPlatform} />
              {onOpenBeta && (
                <div className="about-links">
                  <button type="button" className="about-link-pill" onClick={onOpenBeta}>
                    <span>{t('about.betaJoinLink')}</span>
                  </button>
                </div>
              )}
            </section>
          )}

          <section className="about-card">
            <h3 className="about-section-title">
              <Heart size={16} aria-hidden="true" />
              <span>{t('about.whyHeading')}</span>
            </h3>
            <p>{t('about.whyP1')}</p>
            <p>{isWeb ? t('about.whyP2Web') : t('about.whyP2App')}</p>
          </section>

          <section className="about-card">
            <h3 className="about-section-title">
              <Palette size={16} aria-hidden="true" />
              <span>{t('about.featuresHeading')}</span>
            </h3>
            <ul className="about-list">
              <li>
                <strong>{t('about.featureColorTitle')}</strong>: {t('about.featureColorBody')}
              </li>
              <li>
                <strong>{t('about.featureTraceTitle')}</strong>: {t('about.featureTraceBody')}
              </li>
              <li>
                <strong>{t('about.featurePngTitle')}</strong>: {t('about.featurePngBody')}
              </li>
              <li>
                <strong>{t('about.featurePrintTitle')}</strong>: {t('about.featurePrintBody')}
              </li>
            </ul>
          </section>

          <section className="about-card">
            <h3 className="about-section-title">
              <ShieldCheck size={16} aria-hidden="true" />
              <span>{isWeb ? t('about.privacyHeadingWeb') : t('about.privacyHeadingApp')}</span>
            </h3>
            <p>{isWeb ? t('about.privacyBodyWeb') : t('about.privacyBodyApp')}</p>
          </section>

          <section className="about-card">
            <h3 className="about-section-title">
              <Sparkles size={16} aria-hidden="true" />
              <span>{t('about.makerHeading')}</span>
            </h3>
            <p>{t('about.makerBody')}</p>
            <div className="about-links">
              <a
                href="https://kmcd.dev"
                target="_blank"
                rel="noopener noreferrer"
                className="about-link-pill primary"
              >
                <span>{t('about.visitSite')}</span>
                <ExternalLink size={14} aria-hidden="true" />
              </a>
              {onOpenGuide && (
                <button type="button" className="about-link-pill" onClick={onOpenGuide}>
                  <BookOpen size={14} aria-hidden="true" />
                  <span>{t('about.visualGuide')}</span>
                </button>
              )}
              <button
                type="button"
                className="about-link-pill"
                onClick={() =>
                  creditsSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
                }
              >
                <span>{t('about.creditsLink')}</span>
              </button>
              <a
                href={getStaticSitePageUrl('/privacy/')}
                target="_blank"
                rel="noopener noreferrer"
                className="about-link-pill"
              >
                <span>{t('about.privacyPolicy')}</span>
                <ExternalLink size={13} aria-hidden="true" />
              </a>
              <a
                href={getStaticSitePageUrl('/support/')}
                target="_blank"
                rel="noopener noreferrer"
                className="about-link-pill"
              >
                <span>{t('about.supportLink')}</span>
                <ExternalLink size={13} aria-hidden="true" />
              </a>
              <a
                href="https://github.com/sudorandom/colormesomething"
                target="_blank"
                rel="noopener noreferrer"
                className="about-link-pill"
              >
                <span>{t('about.sourceGithub')}</span>
                <ExternalLink size={13} aria-hidden="true" />
              </a>
            </div>
          </section>

          <section
            id="about-credits"
            ref={creditsSectionRef}
            className="about-card about-credits-section"
            aria-labelledby="about-credits-heading"
          >
            <h3 id="about-credits-heading" className="about-section-title">
              <Sparkles size={16} aria-hidden="true" />
              <span>{t('about.creditsHeading')}</span>
            </h3>
            <p>{t('about.creditsLead')}</p>
            <div className="credits-list about-credits-list">
              {creditGroups.map((group) => (
                <div key={group.id} className="credit-group-card">
                  <div className="credit-group-header">
                    <div className="credit-group-title-wrap">
                      <h4 className="credit-group-title">{group.name}</h4>
                      <span className="credit-group-count">
                        {tPlural('about.pageCount', group.count)}
                      </span>
                    </div>
                    {group.licenseUrl ? (
                      <a
                        href={group.licenseUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="credit-license-badge"
                      >
                        {group.license}
                      </a>
                    ) : (
                      <span className="credit-license-badge">{group.license}</span>
                    )}
                  </div>

                  {group.copyrightNotice && (
                    <p className="credit-group-note">
                      <strong>{t('about.copyrightTrademarks')}</strong> {group.copyrightNotice}
                    </p>
                  )}

                  {group.note && <p className="credit-group-note">{group.note}</p>}

                  <div className="credit-group-meta">
                    <span>
                      {t('about.sourcePrefix')}{' '}
                      {group.sourceUrl ? (
                        <a
                          href={group.sourceUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="credit-link"
                        >
                          {group.sourceLabel}
                        </a>
                      ) : (
                        group.sourceLabel
                      )}
                    </span>
                  </div>

                  {group.authors.length > 1 && (
                    <p className="credit-group-authors">
                      <strong>{t('about.contributorsPrefix')}</strong> {group.authors.join(', ')}
                    </p>
                  )}

                  {group.expandableSheets && group.expandableSheets.length > 0 && (
                    <details className="credit-group-details">
                      <summary>
                        {t('about.viewAttributions', { count: group.expandableSheets.length })}
                      </summary>
                      <ul className="credit-sublist">
                        {group.expandableSheets.map((sheet) => (
                          <li key={sheet.id}>
                            {sheet.sourceUrl ? (
                              <a
                                href={sheet.sourceUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="credit-link"
                              >
                                {sheet.title}
                              </a>
                            ) : (
                              <span>{sheet.title}</span>
                            )}
                            <span className="credit-meta">
                              {' '}
                              {t('about.byAuthor', {
                                author: sheet.author,
                                license: sheet.license,
                              })}
                            </span>
                          </li>
                        ))}
                      </ul>
                    </details>
                  )}
                </div>
              ))}
            </div>
          </section>

          {isWeb && (
            <section className="about-card about-danger-card" aria-label={t('about.storageHeading')}>
              <h3 className="about-section-title">
                <Trash2 size={16} aria-hidden="true" />
                <span>{t('about.storageHeading')}</span>
              </h3>
              <p>{t('about.storageBody')}</p>

              {!confirmingReset ? (
                <div className="about-links">
                  <button
                    type="button"
                    className="about-link-pill danger-outline"
                    onClick={() => {
                      setConfirmingReset(true);
                      setResetAcknowledged(false);
                      setResetError(null);
                    }}
                  >
                    <Trash2 size={14} aria-hidden="true" />
                    <span>{t('about.clearBrowserData')}</span>
                  </button>
                </div>
              ) : (
                <div className="about-confirm-box" role="alert">
                  <div className="about-confirm-heading">
                    <AlertTriangle size={16} aria-hidden="true" />
                    <span>{t('about.confirmClearHeading')}</span>
                  </div>
                  <p>
                    {savedCount > 0
                      ? tPlural('about.confirmClearBodyCount', savedCount)
                      : t('about.confirmClearBodyAll')}
                  </p>
                  <label className="about-confirm-check">
                    <input
                      type="checkbox"
                      checked={resetAcknowledged}
                      disabled={clearingData}
                      onChange={(e) => setResetAcknowledged(e.target.checked)}
                    />
                    <span>{t('about.confirmAcknowledge')}</span>
                  </label>
                  {resetError && <p className="about-confirm-error">{resetError}</p>}
                  <div className="about-links">
                    <button
                      type="button"
                      className="about-link-pill"
                      disabled={clearingData}
                      onClick={() => {
                        setConfirmingReset(false);
                        setResetAcknowledged(false);
                        setResetError(null);
                      }}
                    >
                      {t('common.cancel')}
                    </button>
                    <button
                      type="button"
                      className="about-link-pill danger"
                      disabled={!resetAcknowledged || clearingData}
                      onClick={() => {
                        void handleConfirmClearWebData();
                      }}
                    >
                      <Trash2 size={14} aria-hidden="true" />
                      <span>{clearingData ? t('about.clearing') : t('about.eraseAll')}</span>
                    </button>
                  </div>
                </div>
              )}
            </section>
          )}
        </div>
      </div>
    </div>
  );
};
