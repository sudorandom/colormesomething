import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  ExternalLink,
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
  const bodyRef = useRef<HTMLDivElement>(null);
  const creditsSectionRef = useRef<HTMLElement>(null);
  const creditGroups = useMemo(() => groupSheetCredits(COLORING_SHEETS), []);
  const isWeb = isWebBrowserRuntime();
  const visitorPlatform = detectVisitorMobilePlatform();
  const versionInfo = formatAppVersionDisplay();
  const [confirmingReset, setConfirmingReset] = useState(false);
  const [resetAcknowledged, setResetAcknowledged] = useState(false);
  const [clearingData, setClearingData] = useState(false);
  const [resetError, setResetError] = useState<string | null>(null);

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
      setResetError(err instanceof Error ? err.message : 'Could not clear browser data');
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
    <div className="gallery-view about-view" role="region" aria-label="About Color Me Something">
      <header className="gallery-header">
        <div className="gallery-header-inner">
          <h1 className="gallery-title">About</h1>
          <div className="gallery-header-right">
            <button
              type="button"
              className="gallery-done-btn"
              onClick={onClose}
              aria-label="Back to drawing"
            >
              Done
            </button>
          </div>
        </div>
      </header>

      <div ref={bodyRef} className="gallery-body" tabIndex={-1}>
        <div className="gallery-inner about-inner">
          <section className="about-hero">
            <img src="/icon-192.png" alt="Color Me Something app icon" className="about-hero-icon" />
            <div className="about-hero-text">
              <div className="about-hero-heading">
                <h2 className="about-hero-title">Color Me Something</h2>
                {versionInfo.commitUrl ? (
                  <a
                    href={versionInfo.commitUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="about-version-badge"
                    title={`View commit ${versionInfo.commit} on GitHub`}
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
                {isWeb
                  ? 'A simple, free coloring and drawing app built for kids and families.'
                  : 'A simple, free, offline coloring and drawing app built for kids and families.'}
              </p>
            </div>
          </section>

          {isWeb && (
            <section className="about-card about-beta-card" aria-label="Download beta apps">
              <h3 className="about-section-title">
                <Smartphone size={16} aria-hidden="true" />
                <span>Try the Offline Beta Apps</span>
              </h3>
              <p>
                Works offline in airplane mode with proper Apple Pencil support on iPad, iPhone,
                and Android. Free, with no ads or accounts.
              </p>
              <BetaStoreBadges size="compact" highlightPlatform={visitorPlatform} />
              {onOpenBeta && (
                <div className="about-links">
                  <button type="button" className="about-link-pill" onClick={onOpenBeta}>
                    <span>How to join the beta</span>
                  </button>
                </div>
              )}
            </section>
          )}

          <section className="about-card">
            <h3 className="about-section-title">
              <Heart size={16} aria-hidden="true" />
              <span>Why It Exists</span>
            </h3>
            <p>
              I built Color Me Something for my daughter. Most coloring apps on the App Store are
              buried in ads, subscription popups, account screens, and upsells that interrupt a kid
              every two minutes.
            </p>
            <p>
              {isWeb
                ? 'I wanted something quiet and dependable instead. Open a picture or a blank page and start drawing right away. No logins, no ads, and no upsells.'
                : 'I wanted something quiet and dependable instead. Open the app, pick a picture or a blank page, and start drawing right away. No login, no Wi-Fi required, and nothing phoning home.'}
            </p>
          </section>

          <section className="about-card">
            <h3 className="about-section-title">
              <Palette size={16} aria-hidden="true" />
              <span>What You Can Do</span>
            </h3>
            <ul className="about-list">
              <li>
                <strong>Color &amp; Free Draw</strong>: Tap to fill shapes cleanly inside the lines,
                or sketch with Pencil, Ink Pen, Marker, and Crayon on any coloring sheet or blank
                page.
              </li>
              <li>
                <strong>Trace Mode</strong>: Fade any coloring page into a light blue tracing guide
                to practice hand-eye coordination and learn to draw outlines from scratch.
              </li>
              <li>
                <strong>Editable PNG Saves</strong>: Saved pictures carry their full stroke history
                inside the PNG file itself, so you can share a drawing or reopen it later and keep
                going.
              </li>
              <li>
                <strong>Print &amp; Import</strong>: Print any page straight to paper, or turn your
                own photos and SVGs into fresh coloring pages on-device.
              </li>
            </ul>
          </section>

          <section className="about-card">
            <h3 className="about-section-title">
              <ShieldCheck size={16} aria-hidden="true" />
              <span>{isWeb ? 'Private & Local' : 'Private & Offline'}</span>
            </h3>
            <p>
              {isWeb
                ? 'Every drawing stays in your own browser. There are no accounts, no ads, and no cloud uploads. The website needs an internet connection to load pages, while the native iOS and Android apps work completely offline in airplane mode.'
                : 'Every drawing stays on your own device. There are no accounts, no ads, no trackers, and no cloud uploads. You can hand an iPad or phone to a child in airplane mode and everything works offline.'}
            </p>
          </section>

          <section className="about-card">
            <h3 className="about-section-title">
              <Sparkles size={16} aria-hidden="true" />
              <span>About the Maker</span>
            </h3>
            <p>
              Made by <strong>Kevin McDonald</strong>, a software engineer and dad who likes
              building fast, focused tools for the web and Apple platforms. You can find my other
              projects, writing, and contact links at{' '}
              <a
                href="https://kmcd.dev"
                target="_blank"
                rel="noopener noreferrer"
                className="credit-link"
              >
                kmcd.dev
              </a>
              .
            </p>
            <div className="about-links">
              <a
                href="https://kmcd.dev"
                target="_blank"
                rel="noopener noreferrer"
                className="about-link-pill primary"
              >
                <span>Visit kmcd.dev</span>
                <ExternalLink size={14} aria-hidden="true" />
              </a>
              {onOpenGuide && (
                <button type="button" className="about-link-pill" onClick={onOpenGuide}>
                  <BookOpen size={14} aria-hidden="true" />
                  <span>Visual Guide</span>
                </button>
              )}
              <button
                type="button"
                className="about-link-pill"
                onClick={() =>
                  creditsSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
                }
              >
                <span>Credits &amp; Licenses</span>
              </button>
              <a
                href={getStaticSitePageUrl('/privacy/')}
                target="_blank"
                rel="noopener noreferrer"
                className="about-link-pill"
              >
                <span>Privacy Policy</span>
                <ExternalLink size={13} aria-hidden="true" />
              </a>
              <a
                href={getStaticSitePageUrl('/support/')}
                target="_blank"
                rel="noopener noreferrer"
                className="about-link-pill"
              >
                <span>Support &amp; Shortcuts</span>
                <ExternalLink size={13} aria-hidden="true" />
              </a>
              <a
                href="https://github.com/sudorandom/colormesomething"
                target="_blank"
                rel="noopener noreferrer"
                className="about-link-pill"
              >
                <span>Source on GitHub</span>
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
              <span>Sheet Credits &amp; Licenses</span>
            </h3>
            <p>
              Coloring pages come from the collections below. Individual page details and source
              links also show up in each sheet&apos;s info panel on the canvas.
            </p>
            <div className="credits-list about-credits-list">
              {creditGroups.map((group) => (
                <div key={group.id} className="credit-group-card">
                  <div className="credit-group-header">
                    <div className="credit-group-title-wrap">
                      <h4 className="credit-group-title">{group.name}</h4>
                      <span className="credit-group-count">
                        {group.count} {group.count === 1 ? 'page' : 'pages'}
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
                      <strong>Copyright &amp; Trademarks:</strong> {group.copyrightNotice}
                    </p>
                  )}

                  {group.note && <p className="credit-group-note">{group.note}</p>}

                  <div className="credit-group-meta">
                    <span>
                      Source:{' '}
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
                      <strong>Contributors:</strong> {group.authors.join(', ')}
                    </p>
                  )}

                  {group.expandableSheets && group.expandableSheets.length > 0 && (
                    <details className="credit-group-details">
                      <summary>
                        View individual page attributions ({group.expandableSheets.length})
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
                              by {sheet.author} ({sheet.license})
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
            <section className="about-card about-danger-card" aria-label="Browser storage reset">
              <h3 className="about-section-title">
                <Trash2 size={16} aria-hidden="true" />
                <span>Browser Storage</span>
              </h3>
              <p>
                Your drawings, custom pages, and tool settings are stored locally in this browser.
                Clear browser data to reset the app to a fresh state if a saved session ever gets
                stuck.
              </p>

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
                    <span>Clear Browser Data...</span>
                  </button>
                </div>
              ) : (
                <div className="about-confirm-box" role="alert">
                  <div className="about-confirm-heading">
                    <AlertTriangle size={16} aria-hidden="true" />
                    <span>Permanently clear all data in this browser?</span>
                  </div>
                  <p>
                    This removes{' '}
                    {savedCount > 0 ? (
                      <strong>
                        {savedCount} saved {savedCount === 1 ? 'drawing' : 'drawings'}
                      </strong>
                    ) : (
                      <strong>all saved drawings</strong>
                    )}
                    , custom categories, imported pages, and tool preferences on this browser. Export
                    a backup from My Book first if you want to keep your artwork.
                  </p>
                  <label className="about-confirm-check">
                    <input
                      type="checkbox"
                      checked={resetAcknowledged}
                      disabled={clearingData}
                      onChange={(e) => setResetAcknowledged(e.target.checked)}
                    />
                    <span>I understand this cannot be undone.</span>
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
                      Cancel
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
                      <span>{clearingData ? 'Clearing...' : 'Erase All Data & Reload'}</span>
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
