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
import { useI18n } from '../lib/i18n';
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
  const { t } = useI18n();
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
      aria-label={t('beta.regionAria')}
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
            <span className="gallery-title">{t('common.appName')}</span>
            <span className="beta-header-pill">{t('common.beta')}</span>
          </div>
          <div className="gallery-header-right">
            <button
              type="button"
              className="gallery-done-btn"
              onClick={onClose}
              aria-label={t('beta.backToWebAria')}
            >
              {t('beta.openWebApp')}
            </button>
          </div>
        </div>
      </header>

      <div ref={bodyRef} className="gallery-body beta-body" tabIndex={-1}>
        <div className="beta-page-inner">
          {/* Asymmetric Editorial Hero */}
          <section className="beta-hero">
            <div className="beta-hero-copy">
              <h1 className="beta-hero-title">{t('beta.heroTitle')}</h1>
              <p className="beta-hero-lead">{t('beta.heroLead')}</p>

              <BetaStoreBadges
                size="lg"
                highlightPlatform={visitorPlatform}
                className="beta-hero-badges"
              />

              <button type="button" className="beta-web-fallback-link" onClick={onClose}>
                <span>{t('beta.keepWebApp')}</span>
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
              {t('beta.howToHeading')}
            </h2>
            <div className="beta-join-columns">
              <div className="beta-join-block">
                <div className="beta-join-head">
                  <h3>{t('beta.iosCardTitle')}</h3>
                  <span className="beta-join-tag">{t('beta.iosCardTag')}</span>
                </div>
                <ol className="beta-step-list">
                  <li>{t('beta.iosStep1')}</li>
                  <li>
                    {t('beta.iosStep2Before')}
                    <a
                      href={IOS_BETA_URL}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="credit-link"
                    >
                      {t('beta.iosStep2Link')}
                    </a>
                    {t('beta.iosStep2After')}
                  </li>
                  <li>{t('beta.iosStep3')}</li>
                </ol>
              </div>

              <div className="beta-join-block">
                <div className="beta-join-head">
                  <h3>{t('beta.androidCardTitle')}</h3>
                  <span className="beta-join-tag">{t('beta.androidCardTag')}</span>
                </div>
                <ol className="beta-step-list">
                  <li>
                    {t('beta.androidStep1Before')}
                    <a
                      href={ANDROID_BETA_URL}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="credit-link"
                    >
                      {t('beta.androidStep1Link')}
                    </a>
                    {t('beta.androidStep1After')}
                  </li>
                  <li>{t('beta.androidStep2')}</li>
                </ol>
              </div>
            </div>
          </section>

          {/* Clean Editorial Benefits List */}
          <section className="beta-benefits-section" aria-labelledby="beta-benefits-heading">
            <h2 id="beta-benefits-heading" className="beta-section-heading">
              {t('beta.benefitsHeading')}
            </h2>
            <dl className="beta-benefits-list">
              <div className="beta-benefit-row">
                <dt>
                  <WifiOff size={18} aria-hidden="true" />
                  <span>{t('beta.benefitOfflineTitle')}</span>
                </dt>
                <dd>{t('beta.benefitOfflineBody')}</dd>
              </div>

              <div className="beta-benefit-row">
                <dt>
                  <PenTool size={18} aria-hidden="true" />
                  <span>{t('beta.benefitPencilTitle')}</span>
                </dt>
                <dd>{t('beta.benefitPencilBody')}</dd>
              </div>

              <div className="beta-benefit-row">
                <dt>
                  <FolderCheck size={18} aria-hidden="true" />
                  <span>{t('beta.benefitFilesTitle')}</span>
                </dt>
                <dd>{t('beta.benefitFilesBody')}</dd>
              </div>

              <div className="beta-benefit-row">
                <dt>
                  <ShieldCheck size={18} aria-hidden="true" />
                  <span>{t('beta.benefitLocalTitle')}</span>
                </dt>
                <dd>{t('beta.benefitLocalBody')}</dd>
              </div>
            </dl>
          </section>

          <footer className="beta-footer">
            <p className="beta-footer-note">
              {t('beta.footerBefore')}
              <a
                href="https://github.com/sudorandom/colormesomething/issues"
                target="_blank"
                rel="noopener noreferrer"
                className="credit-link"
              >
                {t('beta.footerGithubLink')}
              </a>
              {t('beta.footerMiddle')}
              <a
                href="https://kmcd.dev"
                target="_blank"
                rel="noopener noreferrer"
                className="credit-link"
              >
                kmcd.dev
              </a>
              {t('beta.footerAfter')}
            </p>
            <div className="beta-footer-links">
              <button type="button" className="about-link-pill" onClick={onClose}>
                <span>{t('beta.openWebApp')}</span>
              </button>
              {onOpenGuide && (
                <button type="button" className="about-link-pill" onClick={onOpenGuide}>
                  <span>{t('menu.guide')}</span>
                </button>
              )}
              <button type="button" className="about-link-pill" onClick={onOpenAbout}>
                <span>{t('menu.about')}</span>
              </button>
              <a
                href={getStaticSitePageUrl('/support/')}
                target="_blank"
                rel="noopener noreferrer"
                className="about-link-pill"
              >
                <span>{t('beta.support')}</span>
                <ExternalLink size={13} aria-hidden="true" />
              </a>
              <a
                href={getStaticSitePageUrl('/privacy/')}
                target="_blank"
                rel="noopener noreferrer"
                className="about-link-pill"
              >
                <span>{t('beta.privacy')}</span>
                <ExternalLink size={13} aria-hidden="true" />
              </a>
            </div>
          </footer>
        </div>
      </div>
    </div>
  );
};
