import React, { useEffect, useMemo, useRef } from 'react';
import { COLORING_SHEETS } from '../types/sheets';
import { groupSheetCredits } from '../lib/sheetCredits';
import { getStaticSitePageUrl } from '../lib/webDataReset';

interface CreditsViewProps {
  onClose: () => void;
}

export const CreditsView: React.FC<CreditsViewProps> = ({ onClose }) => {
  const bodyRef = useRef<HTMLDivElement>(null);

  const creditGroups = useMemo(() => groupSheetCredits(COLORING_SHEETS), []);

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
        scroller.scrollTo({ top: scroller.scrollHeight, behavior: 'smooth' });
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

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
        <div className="gallery-inner credits-inner">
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
            . Coloring sheets come from the collections below. Individual page details and source
            links are also shown in each sheet&apos;s info menu on the canvas. See our{' '}
            <a
              href={getStaticSitePageUrl('/privacy/')}
              target="_blank"
              rel="noopener noreferrer"
              className="credit-link"
            >
              Privacy Policy
            </a>{' '}
            and{' '}
            <a
              href={getStaticSitePageUrl('/support/')}
              target="_blank"
              rel="noopener noreferrer"
              className="credit-link"
            >
              Support
            </a>{' '}
            pages for help and backup tips.
          </p>

          <div className="credits-list">
            {creditGroups.map((group) => (
              <section key={group.id} className="credit-group-card">
                <div className="credit-group-header">
                  <div className="credit-group-title-wrap">
                    <h2 className="credit-group-title">{group.name}</h2>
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
              </section>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
};
