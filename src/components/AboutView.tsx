import React, { useEffect, useMemo, useRef } from 'react';
import {
  BookOpen,
  ExternalLink,
  Heart,
  Palette,
  Settings,
  ShieldCheck,
  Smartphone,
  Sparkles,
} from 'lucide-react';
import { COLORING_SHEETS } from '../types/sheets';
import { groupSheetCredits } from '../lib/sheetCredits';
import { detectVisitorMobilePlatform } from '../lib/betaLinks';
import { formatAppVersionDisplay } from '../lib/appVersion';
import { useI18n } from '../lib/i18n';
import { getStaticSitePageUrl, isWebBrowserRuntime } from '../lib/webDataReset';
import { BetaStoreBadges } from './BetaStoreBadges';

interface AboutViewProps {
  initialSection?: 'credits';
  onOpenSettings?: () => void;
  onOpenGuide?: () => void;
  onOpenBeta?: () => void;
  onClose: () => void;
}

export const AboutView: React.FC<AboutViewProps> = ({
  initialSection,
  onOpenSettings,
  onOpenGuide,
  onOpenBeta,
  onClose,
}) => {
  const { t, tPlural, locale } = useI18n();
  const bodyRef = useRef<HTMLDivElement>(null);
  const creditsSectionRef = useRef<HTMLElement>(null);
  const creditGroups = useMemo(() => groupSheetCredits(COLORING_SHEETS), [locale]);
  const isWeb = isWebBrowserRuntime();
  const visitorPlatform = detectVisitorMobilePlatform();
  const versionInfo = formatAppVersionDisplay();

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
              {onOpenSettings && (
                <button type="button" className="about-link-pill" onClick={onOpenSettings}>
                  <Settings size={14} aria-hidden="true" />
                  <span>{t('menu.settings')}</span>
                </button>
              )}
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
        </div>
      </div>
    </div>
  );
};
