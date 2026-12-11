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
  onOpenAbout: () => void;
  onClose: () => void;
}

export const BetaInstallView: React.FC<BetaInstallViewProps> = ({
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
                Color offline on iPad, iPhone, and Android.
              </h1>
              <p className="beta-hero-lead">
                The native beta brings 1,000+ coloring pages, trace guides, custom photo import,
                and expressive brushes straight to your tablet or phone. Color offline with native
                Apple Pencil pressure, tilt, and editable PNG saves.
              </p>

              <BetaStoreBadges
                size="lg"
                highlightPlatform={visitorPlatform}
                className="beta-hero-badges"
              />

              <button type="button" className="beta-web-fallback-link" onClick={onClose}>
                <span>Or keep drawing in your browser</span>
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
              How to join the beta
            </h2>
            <div className="beta-join-columns">
              <div className="beta-join-block">
                <div className="beta-join-head">
                  <h3>iPad &amp; iPhone</h3>
                  <span className="beta-join-tag">Apple TestFlight</span>
                </div>
                <ol className="beta-step-list">
                  <li>Install Apple&apos;s free TestFlight app from the App Store.</li>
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
                    on your iPad or iPhone and tap <strong>Accept</strong>.
                  </li>
                  <li>Updates arrive automatically while we polish the release.</li>
                </ol>
              </div>

              <div className="beta-join-block">
                <div className="beta-join-head">
                  <h3>Android</h3>
                  <span className="beta-join-tag">Google Play Beta</span>
                </div>
                <ol className="beta-step-list">
                  <li>
                    Open the{' '}
                    <a
                      href={ANDROID_BETA_URL}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="credit-link"
                    >
                      testers Google Group
                    </a>{' '}
                    and tap <strong>Join group</strong> with your Google Play account.
                  </li>
                  <li>
                    Follow the Google Play opt-in link in that post to install the beta straight
                    from the Play Store.
                  </li>
                </ol>
              </div>
            </div>
          </section>

          {/* Clean Editorial Benefits List */}
          <section className="beta-benefits-section" aria-labelledby="beta-benefits-heading">
            <h2 id="beta-benefits-heading" className="beta-section-heading">
              What changes in the native app
            </h2>
            <dl className="beta-benefits-list">
              <div className="beta-benefit-row">
                <dt>
                  <WifiOff size={18} aria-hidden="true" />
                  <span>Full offline mode</span>
                </dt>
                <dd>
                  Hand an iPad or phone to a kid on a flight or road trip. Pages, brushes, and
                  saved artwork work with Wi-Fi turned off.
                </dd>
              </div>

              <div className="beta-benefit-row">
                <dt>
                  <PenTool size={18} aria-hidden="true" />
                  <span>Native stylus feel</span>
                </dt>
                <dd>
                  Pressure, tilt, palm rejection, QuickShape snapping, and Apple Pencil squeeze
                  and double-tap shortcuts work out of the box.
                </dd>
              </div>

              <div className="beta-benefit-row">
                <dt>
                  <FolderCheck size={18} aria-hidden="true" />
                  <span>Editable PNG files on your device</span>
                </dt>
                <dd>
                  Pick a folder in Files or iCloud Drive. Every saved PNG embeds its full stroke
                  history so any drawing can be reopened and edited later.
                </dd>
              </div>

              <div className="beta-benefit-row">
                <dt>
                  <ShieldCheck size={18} aria-hidden="true" />
                  <span>Quiet and private</span>
                </dt>
                <dd>
                  No ads, no subscriptions, no trackers, and no sign-in walls. Import photos,
                  PDFs, PSDs, or Procreate files directly on-device.
                </dd>
              </div>
            </dl>
          </section>

          <footer className="beta-footer">
            <p className="beta-footer-note">
              Spotted a bug or rough edge in the beta? Send feedback via{' '}
              <a
                href="https://github.com/sudorandom/colormesomething/issues"
                target="_blank"
                rel="noopener noreferrer"
                className="credit-link"
              >
                GitHub Issues
              </a>{' '}
              or{' '}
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
