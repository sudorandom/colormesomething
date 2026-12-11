import React, { useEffect, useRef, useState } from 'react';
import { BookOpen, Pause, Play, Smartphone } from 'lucide-react';
import { isWebBrowserRuntime } from '../lib/webDataReset';

interface GuideViewProps {
  onOpenAbout: () => void;
  onOpenBeta?: () => void;
  onClose: () => void;
}

interface GuideChapter {
  id: string;
  label: string;
}

const GUIDE_CHAPTERS: GuideChapter[] = [
  { id: 'guide-pages', label: 'Pages & Book' },
  { id: 'guide-tools', label: 'Tools' },
  { id: 'guide-colors', label: 'Colors' },
  { id: 'guide-modes', label: 'Modes' },
  { id: 'guide-quickshape', label: 'QuickShape' },
  { id: 'guide-gestures', label: 'Gestures' },
  { id: 'guide-replay', label: 'Replay' },
  { id: 'guide-import', label: 'Import & Save' },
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
            aria-label={paused ? 'Play animation' : 'Pause animation'}
          >
            {paused ? <Play size={13} aria-hidden="true" /> : <Pause size={13} aria-hidden="true" />}
            <span>{paused ? 'Play' : 'Pause'}</span>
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
      aria-label="Color Me Something Visual Guide"
    >
      <header className="gallery-header">
        <div className="gallery-header-inner">
          <div className="guide-header-brand">
            <BookOpen size={18} className="guide-header-icon" aria-hidden="true" />
            <h1 className="gallery-title">Guide</h1>
          </div>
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

      <nav className="guide-jump-bar" aria-label="Guide sections">
        <div className="guide-jump-inner">
          {GUIDE_CHAPTERS.map((chapter) => (
            <button
              key={chapter.id}
              type="button"
              className={`guide-jump-pill${activeChapter === chapter.id ? ' active' : ''}`}
              onClick={() => jumpToChapter(chapter.id)}
              aria-current={activeChapter === chapter.id ? 'location' : undefined}
            >
              {chapter.label}
            </button>
          ))}
        </div>
      </nav>

      <div ref={bodyRef} className="gallery-body guide-body" tabIndex={-1}>
        <article className="guide-page-inner">
          <header className="guide-intro">
            <h2 className="guide-hero-title">How everything works</h2>
            <p className="guide-hero-lead">
              I tried to keep the main screen quiet so a kid can open a page and start coloring
              right away. A bunch of extra features sit a tap or two deeper so they stay out of the
              way. Start with picking sheets and My Book, then dig into the dock, colors, line
              modes, shape snapping, gestures, replay, and imports.
            </p>
          </header>

          {/* 1. PAGES & MY BOOK */}
          <section id="guide-pages" className="guide-chapter" aria-labelledby="guide-pages-h">
            <div className="guide-chapter-copy">
              <h3 id="guide-pages-h" className="guide-chapter-title">
                Choosing a coloring sheet and using My Book
              </h3>
              <p>
                Hit <strong>Pages</strong> in the top-left corner to pick a new coloring sheet.
                Categories sit along the left side, or you can type a word into the search box if
                you already know what you want (like &ldquo;dragon&rdquo; or &ldquo;cat&rdquo;). Tap
                a picture and you&apos;re straight onto the canvas. Need blank paper? Use{' '}
                <strong>Blank Page</strong> to free-draw, and look in <strong>My Pages</strong>{' '}
                whenever you want templates you imported or saved yourself.
              </p>
              <p>
                Everything you draw saves to <strong>My Book</strong> automatically. There&apos;s no
                save button to remember; as soon as you make a mark, it shows up in My Book on your
                device. You can flip between <strong>Grid</strong> and <strong>Collage</strong>{' '}
                views, sort by <strong>Last Opened</strong> or <strong>Last Modified</strong>, and
                rename, export, or delete any drawing from its card buttons. Hit{' '}
                <strong>Backup (.zip)</strong> to grab a single archive of your whole book.
              </p>
            </div>
            <div className="guide-media-grid">
              <GuideMedia
                src="/guide/pages-browse.webp"
                alt="Pages library showing category sidebar, search bar, Blank Page button, Import button, and grid of coloring sheets"
                caption="Browse by category, search by keyword, start a Blank Page, or check My Pages for custom templates."
                featured
              />
              <GuideMedia
                src="/guide/pages-book.webp"
                alt="My Book view showing saved drawings sorted by Last Opened, Grid and Collage layouts, Backup (.zip), Blank Page, and Import"
                caption="My Book saves every drawing automatically on your device, sorted by Last Opened or Last Modified."
              />
            </div>
          </section>

          {/* 2. TOOLS & DOCK */}
          <section id="guide-tools" className="guide-chapter" aria-labelledby="guide-tools-h">
            <div className="guide-chapter-copy">
              <h3 id="guide-tools-h" className="guide-chapter-title">
                Tools, brush size, and moving the dock
              </h3>
              <p>
                Down in the dock you get Fill, Pencil, Ink Pen, Marker, Crayon, and Eraser. Tap a
                tool to switch to it, or tap the one you&apos;re already holding to open its Size
                and Opacity sliders. Every tool remembers its own size and opacity separately, so
                your pencil can stay thin while your marker stays wide.
              </p>
              <p>
                I keep the dock on the bottom most of the time, though you can drag it elsewhere by
                the dotted grip on its side. Pull it to the top, left, or right edge and it snaps
                there. Hit the chevron button on the other end to tuck the whole bar into a single
                corner button.
              </p>
            </div>
            <div className="guide-media-grid">
              <GuideMedia
                src="/guide/tools-popover.webp"
                alt="Tool Options popover open above the Marker showing Size and Opacity sliders"
                caption="Tap the active tool again to change its size and opacity. A live preview dot scales as you slide."
              />
              <GuideMedia
                src="/guide/dock-move.webp"
                staticSrc="/guide/dock-move-static.webp"
                alt="Animation switching between drawing tools and dragging the dock to the right, left, and bottom edges"
                caption="Drag the grip handle to snap the tool dock onto any edge of the screen."
              />
            </div>
          </section>

          {/* 2. COLORS & EYEDROPPER */}
          <section id="guide-colors" className="guide-chapter" aria-labelledby="guide-colors-h">
            <div className="guide-chapter-copy">
              <h3 id="guide-colors-h" className="guide-chapter-title">
                Picking colors and the eyedropper
              </h3>
              <p>
                The rainbow ring on the dock opens the color picker. Four tabs along the left side
                switch between a color Grid, a Hue/Saturation Disc, HSB Sliders, and a Harmonies
                grid built around your current color. Your last 15 colors stay in the quick row so
                you don&apos;t have to go hunting for the same shade twice.
              </p>
              <p>
                The eyedropper sits next to the hex box. Tap it and drag the loupe over any painted
                area to pick that exact color. On a touch screen you can skip the picker and just
                press and hold on the canvas with one finger for half a second. You can also tap any
                spot inside the <code>i</code> sheet preview to sample colors from the original
                picture.
              </p>
            </div>
            <div className="guide-media-grid">
              <GuideMedia
                src="/guide/color-picker.webp"
                alt="Color Picker open on the Grid tab showing hue rows, recent swatches, hex input, and eyedropper button"
                caption="Switch between Grid, Disc, Sliders, and Harmonies from the left rail, or type a hex code directly."
              />
              <GuideMedia
                src="/guide/color-eyedropper.webp"
                staticSrc="/guide/color-eyedropper-static.webp"
                alt="Animation cycling through Color Picker tabs and using the Eyedropper loupe to pick a color from the canvas"
                caption="The eyedropper loupe zooms into the pixel under your finger and flies the picked color to the dock."
              />
            </div>
          </section>

          {/* 3. SHEET MODES & TRACE */}
          <section id="guide-modes" className="guide-chapter" aria-labelledby="guide-modes-h">
            <div className="guide-chapter-copy">
              <h3 id="guide-modes-h" className="guide-chapter-title">
                Under, Inside, Over, and Trace mode
              </h3>
              <p>
                The mode button up top (next to <code>i</code>) switches between Color and Trace,
                and sets how your brush interacts with the black lines.
              </p>
              <dl className="guide-def-list">
                <div className="guide-def-item">
                  <dt>Under (default)</dt>
                  <dd>
                    Paint goes behind the black outlines so the drawing stays crisp.
                  </dd>
                </div>
                <div className="guide-def-item">
                  <dt>Inside</dt>
                  <dd>
                    Keeps your brush clipped inside whatever shape you started the stroke in. Really
                    handy for shading one spot with Marker or Crayon.
                  </dd>
                </div>
                <div className="guide-def-item">
                  <dt>Over</dt>
                  <dd>
                    Draws straight over the black lines. Good for adding white sparkles, whiskers,
                    or bright highlights.
                  </dd>
                </div>
                <div className="guide-def-item">
                  <dt>Trace</dt>
                  <dd>
                    Fades the whole coloring page into a light blue guide line. Slide the guide
                    opacity and thickness to taste, or toggle the guide off to see your drawing by
                    itself.
                  </dd>
                </div>
              </dl>
            </div>
            <div className="guide-media-grid">
              <GuideMedia
                src="/guide/sheet-modes.webp"
                alt="Sheet Mode popover showing Color vs Trace cards and Under, Inside, and Over line previews"
                caption="Pick Color or Trace at the top, then choose whether strokes stay Under, Inside, or Over the outlines."
              />
              <GuideMedia
                src="/guide/modes-demo.webp"
                staticSrc="/guide/modes-demo-static.webp"
                alt="Animation switching to Inside mode to clip a marker stroke inside the helmet, then switching to Trace mode"
                caption="Inside mode clips strokes to the starting shape. Trace mode fades outlines into a blue guide."
              />
            </div>
          </section>

          {/* 4. QUICKSHAPE */}
          <section
            id="guide-quickshape"
            className="guide-chapter"
            aria-labelledby="guide-quickshape-h"
          >
            <div className="guide-chapter-copy">
              <h3 id="guide-quickshape-h" className="guide-chapter-title">
                QuickShape: snap rough strokes into clean shapes
              </h3>
              <p>
                QuickShape works with Pencil, Ink Pen, Marker, Crayon, and Eraser. It recognizes
                lines, arcs, circles, ovals, triangles, and rectangles. Because you trigger the snap
                yourself, it won&apos;t hijack a normal hand-drawn line by accident.
              </p>
            </div>

            <div className="guide-feature-split">
              <GuideMedia
                src="/guide/quickshape-demo.webp"
                staticSrc="/guide/quickshape-demo-static.webp"
                alt="Animation drawing a wobbly circle and triangle on a blank page, snapping them with QuickShape, resizing, and locking a perfect circle"
                caption="Sketch roughly, keep your pen down, tap a second finger (or Shift) to snap, then tap again to lock a perfect circle or square."
                featured
              />
              <ol className="guide-steps-list">
                <li>
                  <strong>Draw the shape and don&apos;t lift yet.</strong>
                  <span>
                    Sketch a rough line, loop, triangle, or box in one go, and keep holding down on
                    the screen (or mouse button).
                  </span>
                </li>
                <li>
                  <strong>Tap with a second finger (or hit Shift).</strong>
                  <span>
                    The wobbly stroke snaps into a clean shape and a small badge shows up at the
                    top. Keep dragging with your drawing hand to resize or tilt it.
                  </span>
                </li>
                <li>
                  <strong>Tap a second finger (or Shift) a second time to lock it.</strong>
                  <span>
                    Ovals lock into perfect circles, rectangles into squares, triangles into
                    equilateral triangles, arcs into circular arcs, and lines into 15-degree angles.
                    Lift up to finish.
                  </span>
                </li>
              </ol>
            </div>

            <div className="guide-shapes-block" aria-label="Supported QuickShape shapes">
              <h4 className="guide-subheading">Shapes QuickShape recognizes</h4>
              <ul className="guide-shapes-list">
                <li className="guide-shape-item">
                  <svg className="guide-shape-glyph" viewBox="0 0 36 28" aria-hidden="true">
                    <line x1="5" y1="22" x2="31" y2="6" />
                  </svg>
                  <div className="guide-shape-text">
                    <strong>Line</strong>
                    <span>2nd tap / Shift locks to 15° angles</span>
                  </div>
                </li>
                <li className="guide-shape-item">
                  <svg className="guide-shape-glyph" viewBox="0 0 36 28" aria-hidden="true">
                    <path d="M5 21 Q18 3 31 21" />
                  </svg>
                  <div className="guide-shape-text">
                    <strong>Arc</strong>
                    <span>2nd tap / Shift locks to a circular arc</span>
                  </div>
                </li>
                <li className="guide-shape-item">
                  <svg className="guide-shape-glyph" viewBox="0 0 36 28" aria-hidden="true">
                    <circle cx="18" cy="14" r="10" />
                  </svg>
                  <div className="guide-shape-text">
                    <strong>Circle</strong>
                    <span>Drag to resize from center</span>
                  </div>
                </li>
                <li className="guide-shape-item">
                  <svg className="guide-shape-glyph" viewBox="0 0 36 28" aria-hidden="true">
                    <ellipse cx="18" cy="14" rx="13" ry="8.5" />
                  </svg>
                  <div className="guide-shape-text">
                    <strong>Oval</strong>
                    <span>2nd tap / Shift locks into a perfect circle</span>
                  </div>
                </li>
                <li className="guide-shape-item">
                  <svg className="guide-shape-glyph" viewBox="0 0 36 28" aria-hidden="true">
                    <rect x="8.5" y="4.5" width="19" height="19" rx="1.5" />
                  </svg>
                  <div className="guide-shape-text">
                    <strong>Square</strong>
                    <span>Drag to resize and rotate</span>
                  </div>
                </li>
                <li className="guide-shape-item">
                  <svg className="guide-shape-glyph" viewBox="0 0 36 28" aria-hidden="true">
                    <rect x="4.5" y="6" width="27" height="16" rx="1.5" />
                  </svg>
                  <div className="guide-shape-text">
                    <strong>Rectangle</strong>
                    <span>2nd tap / Shift locks into a square</span>
                  </div>
                </li>
                <li className="guide-shape-item">
                  <svg className="guide-shape-glyph" viewBox="0 0 36 28" aria-hidden="true">
                    <polygon points="18,4 31,23.5 5,23.5" />
                  </svg>
                  <div className="guide-shape-text">
                    <strong>Triangle</strong>
                    <span>2nd tap / Shift locks to equilateral</span>
                  </div>
                </li>
              </ul>
            </div>
          </section>

          {/* 5. GESTURES & SHORTCUTS */}
          <section id="guide-gestures" className="guide-chapter" aria-labelledby="guide-gestures-h">
            <div className="guide-chapter-copy">
              <h3 id="guide-gestures-h" className="guide-chapter-title">
                Gestures, Apple Pencil, and keyboard shortcuts
              </h3>
              <p>
                Tap with two fingers to undo, or three fingers to redo. Pinch and twist with two
                fingers to zoom into small corners or spin the sheet around like paper on a desk.
                Tap the zoom badge in the corner to snap back to full page view.
              </p>
              <p>
                On iPad, double-tapping an Apple Pencil swaps between your brush and the eraser, and
                squeezing an Apple Pencil Pro pops up the color picker. Flip on{' '}
                <strong>Pencil Only</strong> in the <code>...</code> menu if you want your hand and
                fingers to strictly pan and zoom with zero stray marks.
              </p>
            </div>

            <div className="guide-feature-split">
              <GuideMedia
                src="/guide/gestures-undo.webp"
                staticSrc="/guide/gestures-undo-static.webp"
                alt="Animation demonstrating 2-finger tap Undo, 3-finger tap Redo, and pinch zoom on the canvas"
                caption="Two-finger tap undoes, three-finger tap redoes, and pinching zooms in smoothly."
              />

              <div className="guide-shortcuts-panel">
                <div className="guide-shortcut-group">
                  <h4>Touch &amp; Apple Pencil</h4>
                  <dl className="guide-shortcut-table">
                    <div className="guide-shortcut-row">
                      <dt>2-finger tap</dt>
                      <dd>Undo</dd>
                    </div>
                    <div className="guide-shortcut-row">
                      <dt>3-finger tap</dt>
                      <dd>Redo</dd>
                    </div>
                    <div className="guide-shortcut-row">
                      <dt>Pinch &amp; twist</dt>
                      <dd>Zoom, pan, and rotate paper</dd>
                    </div>
                    <div className="guide-shortcut-row">
                      <dt>Touch &amp; hold</dt>
                      <dd>Canvas eyedropper loupe</dd>
                    </div>
                    <div className="guide-shortcut-row">
                      <dt>2nd-finger tap while drawing</dt>
                      <dd>Snap QuickShape / lock circle or square</dd>
                    </div>
                    <div className="guide-shortcut-row">
                      <dt>Pencil double-tap / squeeze</dt>
                      <dd>Toggle Eraser / open Color Picker</dd>
                    </div>
                  </dl>
                </div>

                <div className="guide-shortcut-group">
                  <h4>Keyboard &amp; Mouse</h4>
                  <dl className="guide-shortcut-table">
                    <div className="guide-shortcut-row">
                      <dt>
                        <kbd>Cmd</kbd>/<kbd>Ctrl</kbd> + <kbd>Z</kbd>
                      </dt>
                      <dd>Undo (+ <kbd>Shift</kbd> to Redo)</dd>
                    </div>
                    <div className="guide-shortcut-row">
                      <dt>
                        <kbd>F</kbd> <kbd>P</kbd> <kbd>N</kbd> <kbd>M</kbd> <kbd>C</kbd>{' '}
                        <kbd>E</kbd>
                      </dt>
                      <dd>Fill, Pencil, Pen, Marker, Crayon, Eraser</dd>
                    </div>
                    <div className="guide-shortcut-row">
                      <dt>
                        <kbd>1</kbd> to <kbd>0</kbd>
                      </dt>
                      <dd>Pick swatch from palette</dd>
                    </div>
                    <div className="guide-shortcut-row">
                      <dt>
                        <kbd>I</kbd> / <kbd>T</kbd> / <kbd>G</kbd>
                      </dt>
                      <dd>Eyedropper / Trace mode / Show guide</dd>
                    </div>
                    <div className="guide-shortcut-row">
                      <dt>
                        <kbd>Shift</kbd> while drawing
                      </dt>
                      <dd>Snap QuickShape (tap again to lock)</dd>
                    </div>
                    <div className="guide-shortcut-row">
                      <dt>
                        <kbd>Space</kbd> + drag
                      </dt>
                      <dd>Pan canvas (<kbd>Cmd</kbd>/<kbd>Ctrl</kbd>+scroll zooms)</dd>
                    </div>
                    <div className="guide-shortcut-row">
                      <dt>
                        <kbd>Cmd</kbd>/<kbd>Ctrl</kbd> + <kbd>S</kbd> / <kbd>P</kbd>
                      </dt>
                      <dd>Save editable PNG / Print sheet</dd>
                    </div>
                  </dl>
                </div>
              </div>
            </div>
          </section>

          {/* 6. REPLAY & TIME-TRAVEL */}
          <section id="guide-replay" className="guide-chapter" aria-labelledby="guide-replay-h">
            <div className="guide-chapter-copy">
              <h3 id="guide-replay-h" className="guide-chapter-title">
                Replay every stroke and branch from any step
              </h3>
              <p>
                The app stores every fill and stroke in order, so <strong>Replay</strong> in the{' '}
                <code>...</code> menu can play a finished drawing back from a blank page at{' '}
                <code>1x</code>, <code>2x</code>, or <code>4x</code> speed.
              </p>
              <p>
                Pause anywhere along the filmstrip and tap <strong>Save copy from here</strong> to
                branch off a fresh drawing from that earlier step. Your original picture stays
                untouched in My Book.
              </p>
            </div>
            <GuideMedia
              src="/guide/replay-demo.webp"
              staticSrc="/guide/replay-demo-static.webp"
              alt="Animation opening Replay from the More menu, watching strokes play back, and scrubbing the timeline filmstrip"
              caption="Open More -> Replay to play back every step, scrub the filmstrip, or branch a new copy from any point."
              featured
            />
          </section>

          {/* 7. IMPORTING & EDITABLE PNGS */}
          <section id="guide-import" className="guide-chapter" aria-labelledby="guide-import-h">
            <div className="guide-chapter-copy">
              <h3 id="guide-import-h" className="guide-chapter-title">
                Importing your own pages and editable PNGs
              </h3>
              <p>
                You can import your own files from <strong>Pages</strong>, <strong>My Book</strong>,
                or the <code>...</code> menu, or drag and paste a file onto the window. Everything
                converts locally on your device: photos, scans, SVGs, multi-page PDFs, Photoshop{' '}
                <code>.psd</code>, Procreate <code>.procreate</code>, Krita <code>.kra</code>,
                OpenRaster <code>.ora</code>, and HEIC images.
              </p>
              <p>
                Anything you sketch on a Blank Page can become a reusable coloring sheet through{' '}
                <strong>Save as Template</strong> in the <code>...</code> menu. Exported PNGs also
                pack the full stroke history inside the image itself. Send a PNG to another device,
                drop it into My Book, and keep going from your last stroke. Hold (or right-click)
                the Share button to export a plain JPEG or WebP instead.
              </p>
            </div>
            <GuideMedia
              src="/guide/more-menu.webp"
              alt="More options menu open on the canvas showing Save, Print, Import, Blank Page, Replay, Save as Template, Pencil Only, Sounds, Guide, and About"
              caption="Save, Print, Import, Blank Page, Replay, Save as Template, and Pencil Only all live under the ... menu."
              featured
            />
          </section>

          <footer className="guide-footer">
            <p className="guide-footer-note">Ready to try a feature on the canvas?</p>
            <div className="guide-footer-links">
              <button type="button" className="about-link-pill primary" onClick={onClose}>
                <span>Back to Drawing</span>
              </button>
              <button type="button" className="about-link-pill" onClick={onOpenAbout}>
                <span>About &amp; Credits</span>
              </button>
              {isWeb && onOpenBeta && (
                <button type="button" className="about-link-pill" onClick={onOpenBeta}>
                  <Smartphone size={14} aria-hidden="true" />
                  <span>Get the Beta App</span>
                </button>
              )}
            </div>
          </footer>
        </article>
      </div>
    </div>
  );
};
