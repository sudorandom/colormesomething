import React, { useEffect, useRef, useState } from 'react';
import { BookOpen, Pause, Play, Smartphone } from 'lucide-react';
import { isWebBrowserRuntime } from '../lib/webDataReset';
import { useI18n, type MessageKey } from '../lib/i18n';

interface GuideViewProps {
  onOpenAbout: () => void;
  onOpenBeta?: () => void;
  onClose: () => void;
}

interface GuideChapter {
  id: string;
  labelKey: MessageKey;
}

const GUIDE_CHAPTERS: GuideChapter[] = [
  { id: 'guide-pages', labelKey: 'guide.navPages' },
  { id: 'guide-tools', labelKey: 'guide.navTools' },
  { id: 'guide-colors', labelKey: 'guide.navColors' },
  { id: 'guide-modes', labelKey: 'guide.navModes' },
  { id: 'guide-quickshape', labelKey: 'guide.navQuickShape' },
  { id: 'guide-gestures', labelKey: 'guide.navGestures' },
  { id: 'guide-replay', labelKey: 'guide.navReplay' },
  { id: 'guide-import', labelKey: 'guide.navImport' },
];

interface GuideMediaProps {
  src: string;
  staticSrc?: string;
  alt: string;
  caption: string;
  featured?: boolean;
}

const GuideMedia: React.FC<GuideMediaProps> = ({
  src,
  staticSrc,
  alt,
  caption,
  featured = false,
}) => {
  const { t } = useI18n();
  const isAnimated = Boolean(staticSrc);
  const [paused, setPaused] = useState<boolean>(() => {
    if (!staticSrc || typeof window === 'undefined' || !window.matchMedia) return false;
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  });

  const activeSrc = isAnimated && paused && staticSrc ? staticSrc : src;

  return (
    <figure className={`guide-figure${featured ? ' is-featured' : ''}`}>
      <div className="guide-media-frame">
        <img
          src={activeSrc}
          alt={alt}
          className="guide-media-img"
          width={960}
          height={600}
          loading={featured ? 'eager' : 'lazy'}
          decoding="async"
        />
        {isAnimated && (
          <button
            type="button"
            className="guide-media-toggle"
            onClick={() => setPaused((prev) => !prev)}
            aria-pressed={paused}
            aria-label={paused ? t('guide.playAnimation') : t('guide.pauseAnimation')}
          >
            {paused ? <Play size={13} aria-hidden="true" /> : <Pause size={13} aria-hidden="true" />}
            <span>{paused ? t('guide.play') : t('guide.pause')}</span>
          </button>
        )}
      </div>
      <figcaption className="guide-figcaption">{caption}</figcaption>
    </figure>
  );
};

export const GuideView: React.FC<GuideViewProps> = ({
  onOpenAbout,
  onOpenBeta,
  onClose,
}) => {
  const { t } = useI18n();
  const bodyRef = useRef<HTMLDivElement>(null);
  const [activeChapter, setActiveChapter] = useState<string>(GUIDE_CHAPTERS[0].id);
  const isWeb = isWebBrowserRuntime();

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

  useEffect(() => {
    const scroller = bodyRef.current;
    if (!scroller) return;

    const updateActive = () => {
      const scrollerRect = scroller.getBoundingClientRect();
      let current = GUIDE_CHAPTERS[0].id;
      for (const ch of GUIDE_CHAPTERS) {
        const node = document.getElementById(ch.id);
        if (!node) continue;
        const top = node.getBoundingClientRect().top - scrollerRect.top;
        if (top <= 140) {
          current = ch.id;
        }
      }
      setActiveChapter(current);
    };

    scroller.addEventListener('scroll', updateActive, { passive: true });
    return () => scroller.removeEventListener('scroll', updateActive);
  }, []);

  const jumpToChapter = (id: string) => {
    const node = document.getElementById(id);
    if (!node) return;
    setActiveChapter(id);
    node.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  return (
    <div
      className="gallery-view guide-view"
      role="region"
      aria-label={t('guide.regionAria')}
    >
      <header className="gallery-header">
        <div className="gallery-header-inner">
          <div className="guide-header-brand">
            <BookOpen size={18} className="guide-header-icon" aria-hidden="true" />
            <h1 className="gallery-title">{t('guide.title')}</h1>
          </div>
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

      <nav className="guide-jump-bar" aria-label={t('guide.sectionsAria')}>
        <div className="guide-jump-inner">
          {GUIDE_CHAPTERS.map((chapter) => (
            <button
              key={chapter.id}
              type="button"
              className={`guide-jump-pill${activeChapter === chapter.id ? ' active' : ''}`}
              onClick={() => jumpToChapter(chapter.id)}
              aria-current={activeChapter === chapter.id ? 'location' : undefined}
            >
              {t(chapter.labelKey)}
            </button>
          ))}
        </div>
      </nav>

      <div ref={bodyRef} className="gallery-body guide-body" tabIndex={-1}>
        <article className="guide-page-inner">
          <header className="guide-intro">
            <h2 className="guide-hero-title">{t('guide.heroTitle')}</h2>
            <p className="guide-hero-lead">{t('guide.heroLead')}</p>
          </header>

          {/* 1. PAGES & MY BOOK */}
          <section id="guide-pages" className="guide-chapter" aria-labelledby="guide-pages-h">
            <div className="guide-chapter-copy">
              <h3 id="guide-pages-h" className="guide-chapter-title">
                {t('guide.pagesHeading')}
              </h3>
              <p>{t('guide.pagesP1')}</p>
              <p>{t('guide.pagesP2')}</p>
            </div>
            <div className="guide-media-grid">
              <GuideMedia
                src="/guide/pages-browse.webp"
                alt={t('guide.pagesBrowseCaption')}
                caption={t('guide.pagesBrowseCaption')}
                featured
              />
              <GuideMedia
                src="/guide/pages-book.webp"
                alt={t('guide.pagesBookCaption')}
                caption={t('guide.pagesBookCaption')}
              />
            </div>
          </section>

          {/* 2. TOOLS & DOCK */}
          <section id="guide-tools" className="guide-chapter" aria-labelledby="guide-tools-h">
            <div className="guide-chapter-copy">
              <h3 id="guide-tools-h" className="guide-chapter-title">
                {t('guide.toolsHeading')}
              </h3>
              <p>{t('guide.toolsP1')}</p>
              <p>{t('guide.toolsP2')}</p>
            </div>
            <div className="guide-media-grid">
              <GuideMedia
                src="/guide/tools-popover.webp"
                alt={t('guide.toolsPopoverCaption')}
                caption={t('guide.toolsPopoverCaption')}
              />
              <GuideMedia
                src="/guide/dock-move.webp"
                staticSrc="/guide/dock-move-static.webp"
                alt={t('guide.dockMoveCaption')}
                caption={t('guide.dockMoveCaption')}
              />
            </div>
          </section>

          {/* 3. COLORS & EYEDROPPER */}
          <section id="guide-colors" className="guide-chapter" aria-labelledby="guide-colors-h">
            <div className="guide-chapter-copy">
              <h3 id="guide-colors-h" className="guide-chapter-title">
                {t('guide.colorsHeading')}
              </h3>
              <p>{t('guide.colorsP1')}</p>
              <p>{t('guide.colorsP2')}</p>
            </div>
            <div className="guide-media-grid">
              <GuideMedia
                src="/guide/color-picker.webp"
                alt={t('guide.colorPickerCaption')}
                caption={t('guide.colorPickerCaption')}
              />
              <GuideMedia
                src="/guide/color-eyedropper.webp"
                staticSrc="/guide/color-eyedropper-static.webp"
                alt={t('guide.eyedropperCaption')}
                caption={t('guide.eyedropperCaption')}
              />
            </div>
          </section>

          {/* 4. SHEET MODES & TRACE */}
          <section id="guide-modes" className="guide-chapter" aria-labelledby="guide-modes-h">
            <div className="guide-chapter-copy">
              <h3 id="guide-modes-h" className="guide-chapter-title">
                {t('guide.modesHeading')}
              </h3>
              <p>{t('guide.modesLead')}</p>
              <dl className="guide-def-list">
                <div className="guide-def-item">
                  <dt>{t('guide.modeUnderTitle')}</dt>
                  <dd>{t('guide.modeUnderDesc')}</dd>
                </div>
                <div className="guide-def-item">
                  <dt>{t('guide.modeInsideTitle')}</dt>
                  <dd>{t('guide.modeInsideDesc')}</dd>
                </div>
                <div className="guide-def-item">
                  <dt>{t('guide.modeOverTitle')}</dt>
                  <dd>{t('guide.modeOverDesc')}</dd>
                </div>
                <div className="guide-def-item">
                  <dt>{t('guide.modeTraceTitle')}</dt>
                  <dd>{t('guide.modeTraceDesc')}</dd>
                </div>
              </dl>
            </div>
            <div className="guide-media-grid">
              <GuideMedia
                src="/guide/sheet-modes.webp"
                alt={t('guide.sheetModesCaption')}
                caption={t('guide.sheetModesCaption')}
              />
              <GuideMedia
                src="/guide/modes-demo.webp"
                staticSrc="/guide/modes-demo-static.webp"
                alt={t('guide.modesDemoCaption')}
                caption={t('guide.modesDemoCaption')}
              />
            </div>
          </section>

          {/* 5. QUICKSHAPE */}
          <section
            id="guide-quickshape"
            className="guide-chapter"
            aria-labelledby="guide-quickshape-h"
          >
            <div className="guide-chapter-copy">
              <h3 id="guide-quickshape-h" className="guide-chapter-title">
                {t('guide.quickShapeHeading')}
              </h3>
              <p>{t('guide.quickShapeLead')}</p>
            </div>

            <div className="guide-feature-split">
              <GuideMedia
                src="/guide/quickshape-demo.webp"
                staticSrc="/guide/quickshape-demo-static.webp"
                alt={t('guide.quickShapeCaption')}
                caption={t('guide.quickShapeCaption')}
                featured
              />
              <ol className="guide-steps-list">
                <li>
                  <strong>{t('guide.qsStep1Title')}</strong>
                  <span>{t('guide.qsStep1Body')}</span>
                </li>
                <li>
                  <strong>{t('guide.qsStep2Title')}</strong>
                  <span>{t('guide.qsStep2Body')}</span>
                </li>
                <li>
                  <strong>{t('guide.qsStep3Title')}</strong>
                  <span>{t('guide.qsStep3Body')}</span>
                </li>
              </ol>
            </div>

            <div className="guide-shapes-block" aria-label={t('guide.qsShapesHeading')}>
              <h4 className="guide-subheading">{t('guide.qsShapesHeading')}</h4>
              <ul className="guide-shapes-list">
                <li className="guide-shape-item">
                  <svg className="guide-shape-glyph" viewBox="0 0 36 28" aria-hidden="true">
                    <line x1="5" y1="22" x2="31" y2="6" />
                  </svg>
                  <div className="guide-shape-text">
                    <strong>{t('quickShape.line')}</strong>
                    <span>{t('guide.qsLineDesc')}</span>
                  </div>
                </li>
                <li className="guide-shape-item">
                  <svg className="guide-shape-glyph" viewBox="0 0 36 28" aria-hidden="true">
                    <path d="M5 21 Q18 3 31 21" />
                  </svg>
                  <div className="guide-shape-text">
                    <strong>{t('quickShape.arc')}</strong>
                    <span>{t('guide.qsArcDesc')}</span>
                  </div>
                </li>
                <li className="guide-shape-item">
                  <svg className="guide-shape-glyph" viewBox="0 0 36 28" aria-hidden="true">
                    <circle cx="18" cy="14" r="10" />
                  </svg>
                  <div className="guide-shape-text">
                    <strong>{t('quickShape.circle')}</strong>
                    <span>{t('guide.qsCircleDesc')}</span>
                  </div>
                </li>
                <li className="guide-shape-item">
                  <svg className="guide-shape-glyph" viewBox="0 0 36 28" aria-hidden="true">
                    <ellipse cx="18" cy="14" rx="13" ry="8.5" />
                  </svg>
                  <div className="guide-shape-text">
                    <strong>{t('quickShape.oval')}</strong>
                    <span>{t('guide.qsOvalDesc')}</span>
                  </div>
                </li>
                <li className="guide-shape-item">
                  <svg className="guide-shape-glyph" viewBox="0 0 36 28" aria-hidden="true">
                    <rect x="8.5" y="4.5" width="19" height="19" rx="1.5" />
                  </svg>
                  <div className="guide-shape-text">
                    <strong>{t('quickShape.square')}</strong>
                    <span>{t('guide.qsSquareDesc')}</span>
                  </div>
                </li>
                <li className="guide-shape-item">
                  <svg className="guide-shape-glyph" viewBox="0 0 36 28" aria-hidden="true">
                    <rect x="4.5" y="6" width="27" height="16" rx="1.5" />
                  </svg>
                  <div className="guide-shape-text">
                    <strong>{t('quickShape.rectangle')}</strong>
                    <span>{t('guide.qsRectDesc')}</span>
                  </div>
                </li>
                <li className="guide-shape-item">
                  <svg className="guide-shape-glyph" viewBox="0 0 36 28" aria-hidden="true">
                    <polygon points="18,4 31,23.5 5,23.5" />
                  </svg>
                  <div className="guide-shape-text">
                    <strong>{t('quickShape.triangle')}</strong>
                    <span>{t('guide.qsTriDesc')}</span>
                  </div>
                </li>
              </ul>
            </div>
          </section>

          {/* 6. GESTURES & SHORTCUTS */}
          <section id="guide-gestures" className="guide-chapter" aria-labelledby="guide-gestures-h">
            <div className="guide-chapter-copy">
              <h3 id="guide-gestures-h" className="guide-chapter-title">
                {t('guide.gesturesHeading')}
              </h3>
              <p>{t('guide.gesturesP1')}</p>
              <p>{t('guide.gesturesP2')}</p>
            </div>

            <div className="guide-feature-split">
              <GuideMedia
                src="/guide/gestures-undo.webp"
                staticSrc="/guide/gestures-undo-static.webp"
                alt={t('guide.gesturesCaption')}
                caption={t('guide.gesturesCaption')}
              />

              <div className="guide-shortcuts-panel">
                <div className="guide-shortcut-group">
                  <h4>{t('guide.touchPencilHeading')}</h4>
                  <dl className="guide-shortcut-table">
                    <div className="guide-shortcut-row">
                      <dt>{t('guide.shortcut2Tap')}</dt>
                      <dd>{t('nav.undo')}</dd>
                    </div>
                    <div className="guide-shortcut-row">
                      <dt>{t('guide.shortcut3Tap')}</dt>
                      <dd>{t('nav.redo')}</dd>
                    </div>
                    <div className="guide-shortcut-row">
                      <dt>{t('guide.shortcutPinch')}</dt>
                      <dd>{t('guide.shortcutPinchDesc')}</dd>
                    </div>
                    <div className="guide-shortcut-row">
                      <dt>{t('guide.shortcutHold')}</dt>
                      <dd>{t('guide.shortcutHoldDesc')}</dd>
                    </div>
                    <div className="guide-shortcut-row">
                      <dt>{t('guide.shortcut2ndFinger')}</dt>
                      <dd>{t('guide.shortcut2ndFingerDesc')}</dd>
                    </div>
                    <div className="guide-shortcut-row">
                      <dt>{t('guide.shortcutPencil')}</dt>
                      <dd>{t('guide.shortcutPencilDesc')}</dd>
                    </div>
                    <div className="guide-shortcut-row">
                      <dt>{t('guide.shortcut3SwipeDown')}</dt>
                      <dd>{t('guide.shortcut3SwipeDownDesc')}</dd>
                    </div>
                  </dl>
                </div>

                <div className="guide-shortcut-group">
                  <h4>{t('guide.keyboardHeading')}</h4>
                  <dl className="guide-shortcut-table">
                    <div className="guide-shortcut-row">
                      <dt>
                        <kbd>Cmd</kbd>/<kbd>Ctrl</kbd> + <kbd>Z</kbd>
                      </dt>
                      <dd>{t('guide.kbUndoDesc')}</dd>
                    </div>
                    <div className="guide-shortcut-row">
                      <dt>
                        <kbd>F</kbd> <kbd>P</kbd> <kbd>N</kbd> <kbd>M</kbd> <kbd>C</kbd>{' '}
                        <kbd>E</kbd>
                      </dt>
                      <dd>{t('guide.kbToolsDesc')}</dd>
                    </div>
                    <div className="guide-shortcut-row">
                      <dt>{t('guide.kbSwatches')}</dt>
                      <dd>{t('guide.kbSwatchesDesc')}</dd>
                    </div>
                    <div className="guide-shortcut-row">
                      <dt>
                        <kbd>I</kbd> / <kbd>T</kbd> / <kbd>G</kbd>
                      </dt>
                      <dd>{t('guide.kbModesDesc')}</dd>
                    </div>
                    <div className="guide-shortcut-row">
                      <dt>{t('guide.kbShift')}</dt>
                      <dd>{t('guide.kbShiftDesc')}</dd>
                    </div>
                    <div className="guide-shortcut-row">
                      <dt>{t('guide.kbSpace')}</dt>
                      <dd>{t('guide.kbSpaceDesc')}</dd>
                    </div>
                    <div className="guide-shortcut-row">
                      <dt>
                        <kbd>D</kbd> / {t('guide.kbMiddleClick')}
                      </dt>
                      <dd>{t('guide.kbSummonDockDesc')}</dd>
                    </div>
                    <div className="guide-shortcut-row">
                      <dt>
                        <kbd>Cmd</kbd>/<kbd>Ctrl</kbd> + <kbd>S</kbd> / <kbd>P</kbd>
                      </dt>
                      <dd>{t('guide.kbSavePrintDesc')}</dd>
                    </div>
                  </dl>
                </div>
              </div>
            </div>
          </section>

          {/* 7. REPLAY & TIME-TRAVEL */}
          <section id="guide-replay" className="guide-chapter" aria-labelledby="guide-replay-h">
            <div className="guide-chapter-copy">
              <h3 id="guide-replay-h" className="guide-chapter-title">
                {t('guide.replayHeading')}
              </h3>
              <p>{t('guide.replayP1')}</p>
              <p>{t('guide.replayP2')}</p>
            </div>
            <GuideMedia
              src="/guide/replay-demo.webp"
              staticSrc="/guide/replay-demo-static.webp"
              alt={t('guide.replayCaption')}
              caption={t('guide.replayCaption')}
              featured
            />
          </section>

          {/* 8. IMPORTING & EDITABLE PNGS */}
          <section id="guide-import" className="guide-chapter" aria-labelledby="guide-import-h">
            <div className="guide-chapter-copy">
              <h3 id="guide-import-h" className="guide-chapter-title">
                {t('guide.importHeading')}
              </h3>
              <p>{t('guide.importP1')}</p>
              <p>{t('guide.importP2')}</p>
            </div>
            <GuideMedia
              src="/guide/more-menu.webp"
              alt={t('guide.moreMenuCaption')}
              caption={t('guide.moreMenuCaption')}
              featured
            />
          </section>

          <footer className="guide-footer">
            <p className="guide-footer-note">{t('guide.footerPrompt')}</p>
            <div className="guide-footer-links">
              <button type="button" className="about-link-pill primary" onClick={onClose}>
                <span>{t('guide.footerBack')}</span>
              </button>
              <button type="button" className="about-link-pill" onClick={onOpenAbout}>
                <span>{t('guide.footerAbout')}</span>
              </button>
              {isWeb && onOpenBeta && (
                <button type="button" className="about-link-pill" onClick={onOpenBeta}>
                  <Smartphone size={14} aria-hidden="true" />
                  <span>{t('nav.getAppBeta')}</span>
                </button>
              )}
            </div>
          </footer>
        </article>
      </div>
    </div>
  );
};
