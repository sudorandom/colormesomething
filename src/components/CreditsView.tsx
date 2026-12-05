import React, { useEffect, useMemo, useRef, useState } from 'react';
import { COLORING_SHEETS, INCLUDE_POKEMON } from '../types/sheets';

interface CreditsViewProps {
  onClose: () => void;
}

const INITIAL_CREDIT_ROWS = 80;
const CREDIT_ROWS_STEP = 100;

export const CreditsView: React.FC<CreditsViewProps> = ({ onClose }) => {
  const bodyRef = useRef<HTMLDivElement>(null);
  const sentinelRef = useRef<HTMLDivElement>(null);

  const thirdPartyCreditSheets = useMemo(
    () =>
      COLORING_SHEETS.filter(
        (sheet) => sheet.license !== 'CC0-1.0' && !sheet.sourceName.includes('Original'),
      ),
    [],
  );

  const [visibleCount, setVisibleCount] = useState(INITIAL_CREDIT_ROWS);

  // Auto-focus scroll container + support PageDown/PageUp/Home/End/Arrow/Space scrolling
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
        setVisibleCount(thirdPartyCreditSheets.length);
        requestAnimationFrame(() => {
          scroller.scrollTo({ top: scroller.scrollHeight, behavior: 'smooth' });
        });
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [thirdPartyCreditSheets.length]);

  // Progressively load more rows as the user scrolls down
  useEffect(() => {
    const root = bodyRef.current;
    const sentinel = sentinelRef.current;
    if (!root || !sentinel || visibleCount >= thirdPartyCreditSheets.length) return;
    if (typeof IntersectionObserver === 'undefined') {
      setVisibleCount(thirdPartyCreditSheets.length);
      return;
    }
    const obs = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setVisibleCount((prev) =>
            Math.min(thirdPartyCreditSheets.length, prev + CREDIT_ROWS_STEP),
          );
        }
      },
      { root, rootMargin: '0px 0px 600px 0px' },
    );
    obs.observe(sentinel);
    return () => obs.disconnect();
  }, [visibleCount, thirdPartyCreditSheets.length]);

  const visibleSheets = useMemo(
    () => thirdPartyCreditSheets.slice(0, visibleCount),
    [thirdPartyCreditSheets, visibleCount],
  );

  return (
    <div className="gallery-view credits-view" role="region" aria-label="Sheet Credits and Licenses">
      <header className="gallery-header">
        <div className="gallery-header-inner">
          <h1 className="gallery-title">Credits &amp; Licenses</h1>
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
        <div className="gallery-inner">
          <p className="credits-intro">
            Color Me Something is made by{' '}
            <a
              href="https://kmcd.dev"
              target="_blank"
              rel="noopener noreferrer"
              className="credit-link"
            >
              kmcd.dev
            </a>
            . Original sheets are released under CC0-1.0. Third-party collections include Pastelki
            Assets (MIT; the Pastelki name and logo belong to pastelki.club) and Open Coloring
            Archive (CC-BY-SA-4.0 / Public Domain).
            {INCLUDE_POKEMON
              ? ' PokéAPI Dream World artwork is loaded for personal, non-commercial coloring.'
              : ''}{' '}
            See our{' '}
            <a href="/privacy" target="_blank" rel="noopener noreferrer" className="credit-link">
              Privacy Policy
            </a>{' '}
            and{' '}
            <a href="/support" target="_blank" rel="noopener noreferrer" className="credit-link">
              Support
            </a>{' '}
            pages for help and backup tips.
          </p>
          <div className="credits-list">
            {visibleSheets.map((sheet) => (
              <div key={sheet.id} className="credit-row">
                <div className="credit-main">
                  <span className="credit-title">{sheet.title}</span>
                  <span className="credit-meta">
                    <span>{sheet.author}</span>
                    <span> · </span>
                    {sheet.sourceUrl ? (
                      <a
                        href={sheet.sourceUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="credit-link"
                      >
                        {sheet.sourceName}
                      </a>
                    ) : (
                      <span>{sheet.sourceName}</span>
                    )}
                    <span> · </span>
                    {sheet.licenseUrl ? (
                      <a
                        href={sheet.licenseUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="credit-link"
                      >
                        {sheet.license}
                      </a>
                    ) : (
                      <span>{sheet.license}</span>
                    )}
                  </span>
                </div>
              </div>
            ))}
          </div>
          {visibleCount < thirdPartyCreditSheets.length && (
            <div ref={sentinelRef} style={{ height: 24 }} aria-hidden="true" />
          )}
        </div>
      </div>
    </div>
  );
};
