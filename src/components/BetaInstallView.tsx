import React, { useEffect, useMemo, useRef } from 'react';
import {
  ArrowRight,
  ExternalLink,
  FolderCheck,
  PenTool,
  ShieldCheck,
  WifiOff,
} from 'lucide-react';
import {
  ANDROID_BETA_URL,
  detectVisitorMobilePlatform,
  IOS_BETA_URL,
} from '../lib/betaLinks';
import { getStaticSitePageUrl } from '../lib/webDataReset';
import { BetaStoreBadges } from './BetaStoreBadges';

interface BetaInstallViewProps {
  onOpenGuide?: () => void;
  onOpenAbout: () => void;
  onClose: () => void;
}

export const BetaInstallView: React.FC<BetaInstallViewProps> = ({
  onOpenGuide,
  onOpenAbout,
  onClose,
}) => {
  const bodyRef = useRef<HTMLDivElement>(null);
  const visitorPlatform = useMemo(() => detectVisitorMobilePlatform(), []);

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
    <div
      className="gallery-view beta-view"
      role="region"
      aria-label="Color Me Something Beta Apps"
    >
      <header className="gallery-header">
        <div className="gallery-header-inner">
          <div className="beta-header-brand">
            <img
              src="/icon-192.png"
              alt=""
              className="beta-header-icon"
              aria-hidden="true"
            />
            <span className="gallery-title">Color Me Something</span>
            <span className="beta-header-pill">Beta</span>
          </div>
          <div className="gallery-header-right">
            <button
              type="button"
              className="gallery-done-btn"
              onClick={onClose}
              aria-label="Back to web coloring studio"
            >
              Open Web App
            </button>
          </div>
        </div>
      </header>

      <div ref={bodyRef} className="gallery-body beta-body" tabIndex={-1}>
        <div className="beta-page-inner">
          {/* Asymmetric Editorial Hero */}
          <section className="beta-hero">
            <div className="beta-hero-copy">
              <h1 className="beta-hero-title">
                Get the beta on iPad, iPhone, and Android.
              </h1>
              <p className="beta-hero-lead">
                The web version works fine, though a real app is a lot nicer on a tablet.
                Everything gets bundled so it works with no internet connection, Apple Pencil
                behaves properly, and drawings save straight to a folder on your device. It&apos;s
                free.
              </p>

              <BetaStoreBadges
                size="lg"
                highlightPlatform={visitorPlatform}
                className="beta-hero-badges"
              />

              <button type="button" className="beta-web-fallback-link" onClick={onClose}>
                <span>Keep using the web app</span>
                <ArrowRight size={15} aria-hidden="true" />
              </button>
            </div>

            <div className="beta-hero-stage" aria-hidden="true">
              <div className="beta-tablet-frame">
                <img
                  src="/beta-preview-light.webp"
                  alt=""
                  className="beta-tablet-screen beta-screen-light"
                  width={1280}
                  height={800}
                />
                <img
                  src="/beta-preview-dark.webp"
                  alt=""
                  className="beta-tablet-screen beta-screen-dark"
                  width={1280}
                  height={800}
                />
              </div>
            </div>
          </section>

          {/* How to Join */}
          <section className="beta-join-section" aria-labelledby="beta-join-heading">
            <h2 id="beta-join-heading" className="beta-section-heading">
              How to get it
            </h2>
            <div className="beta-join-columns">
              <div className="beta-join-block">
                <div className="beta-join-head">
                  <h3>iPad &amp; iPhone</h3>
                  <span className="beta-join-tag">Apple TestFlight</span>
                </div>
                <ol className="beta-step-list">
                  <li>Apple requires TestFlight for betas, so install that from the App Store first.</li>
                  <li>
                    Open the{' '}
                    <a
                      href={IOS_BETA_URL}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="credit-link"
                    >
                      TestFlight invite link
                    </a>{' '}
                    on your iPad or iPhone and accept the invite.
                  </li>
                  <li>TestFlight handles updates from there whenever I ship a fix.</li>
                </ol>
              </div>

              <div className="beta-join-block">
                <div className="beta-join-head">
                  <h3>Android</h3>
                  <span className="beta-join-tag">Google Play Beta</span>
                </div>
                <ol className="beta-step-list">
                  <li>
                    Google makes closed betas jump through an extra hoop: join the{' '}
                    <a
                      href={ANDROID_BETA_URL}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="credit-link"
                    >
                      testers Google Group
                    </a>{' '}
                    with the same account you use for the Play Store.
                  </li>
                  <li>
                    Follow the opt-in link inside that post to install the app from Google Play.
                  </li>
                </ol>
              </div>
            </div>
          </section>

          {/* Clean Editorial Benefits List */}
          <section className="beta-benefits-section" aria-labelledby="beta-benefits-heading">
            <h2 id="beta-benefits-heading" className="beta-section-heading">
              What&apos;s better in the app
            </h2>
            <dl className="beta-benefits-list">
              <div className="beta-benefit-row">
                <dt>
                  <WifiOff size={18} aria-hidden="true" />
                  <span>Works offline</span>
                </dt>
                <dd>
                  All the coloring pages and brushes live inside the app bundle. Hand an iPad to a
                  kid in airplane mode and everything still opens right away.
                </dd>
              </div>

              <div className="beta-benefit-row">
                <dt>
                  <PenTool size={18} aria-hidden="true" />
                  <span>Better Apple Pencil support</span>
                </dt>
                <dd>
                  Drawing inside Safari on iPad gets annoying pretty fast. Pages bounce, palms
                  trigger stray zooms, and Apple Pencil shortcuts never reach the browser. The
                  native app gets around most of that mess and hooks up Pencil squeeze and
                  double-tap directly.
                </dd>
              </div>

              <div className="beta-benefit-row">
                <dt>
                  <FolderCheck size={18} aria-hidden="true" />
                  <span>Real files in a folder you pick</span>
                </dt>
                <dd>
                  Point it at a folder in Files or iCloud Drive and your drawings live there as
                  regular PNG files. The stroke history is stored right inside the PNG metadata, so
                  reopening an old file lets you keep coloring or undo strokes from months ago.
                </dd>
              </div>

              <div className="beta-benefit-row">
                <dt>
                  <ShieldCheck size={18} aria-hidden="true" />
                  <span>Local imports, no accounts</span>
                </dt>
                <dd>
                  Drop in photos, PDFs, PSDs, or Procreate files to trace them into coloring pages.
                  All of that runs on your device, not on some remote server. And I don&apos;t run
                  ads or ask for an account.
                </dd>
              </div>
            </dl>
          </section>

          <footer className="beta-footer">
            <p className="beta-footer-note">
              Bugs happen in a beta. You can file them on{' '}
              <a
                href="https://github.com/sudorandom/colormesomething/issues"
                target="_blank"
                rel="noopener noreferrer"
                className="credit-link"
              >
                GitHub Issues
              </a>
              , or just ping me over at{' '}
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
            <div className="beta-footer-links">
              <button type="button" className="about-link-pill" onClick={onClose}>
                <span>Open Web App</span>
              </button>
              {onOpenGuide && (
                <button type="button" className="about-link-pill" onClick={onOpenGuide}>
                  <span>Guide</span>
                </button>
              )}
              <button type="button" className="about-link-pill" onClick={onOpenAbout}>
                <span>About</span>
              </button>
              <a
                href={getStaticSitePageUrl('/support/')}
                target="_blank"
                rel="noopener noreferrer"
                className="about-link-pill"
              >
                <span>Support</span>
                <ExternalLink size={13} aria-hidden="true" />
              </a>
              <a
                href={getStaticSitePageUrl('/privacy/')}
                target="_blank"
                rel="noopener noreferrer"
                className="about-link-pill"
              >
                <span>Privacy</span>
                <ExternalLink size={13} aria-hidden="true" />
              </a>
            </div>
          </footer>
        </div>
      </div>
    </div>
  );
};
