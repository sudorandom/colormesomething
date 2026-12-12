import React, { useId } from 'react';
import { Check, Eye, EyeOff, X } from 'lucide-react';
import { useI18n, type MessageKey } from '../lib/i18n';
import type { ColorLineMode } from '../lib/studioPrefs';
import { PointerRangeSlider, type SliderMark } from './PointerRangeSlider';

interface SheetModePopoverProps {
  traceMode: boolean;
  colorLineMode: ColorLineMode;
  hasOverLinesPaint?: boolean;
  guideVisible: boolean;
  guideOpacity: number;
  guideStrokeDelta: number;
  pencilOnly?: boolean;
  style?: React.CSSProperties;
  onSelectMode: (wantsTrace: boolean) => void;
  onSelectColorLineMode: (mode: ColorLineMode) => void;
  onToggleGuideVisible: () => void;
  onChangeGuideOpacity: (opacity: number) => void;
  onChangeGuideStrokeDelta: (delta: number) => void;
  onClose: () => void;
}

const GUIDE_OPACITY_MARKS: readonly SliderMark[] = [
  { value: 0.25, label: '25%', tolerance: 0.03 },
  { value: 0.5, label: '50%', tolerance: 0.03 },
  { value: 0.75, label: '75%', tolerance: 0.03 },
];

function formatStrokeDelta(delta: number): string {
  if (Math.abs(delta) < 0.01) return '0';
  const abs = Math.abs(delta);
  const num = Number.isInteger(abs) ? String(abs) : abs.toFixed(1);
  return delta > 0 ? `+${num}` : `\u2212${num}`;
}

/**
 * State-aware bespoke icon for the top-bar Sheet Mode button.
 * Matches Lucide's 18px grid and 1.85px stroke weight.
 */
export const SheetModeGlyph: React.FC<{ traceMode: boolean; size?: number }> = ({
  traceMode,
  size = 17,
}) => {
  if (traceMode) {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 20 20"
        fill="none"
        aria-hidden="true"
        className="sheet-mode-glyph"
      >
        {/* Back blueprint / guide sheet */}
        <rect
          x="2.5"
          y="4.5"
          width="11"
          height="13"
          rx="2.4"
          stroke="currentColor"
          strokeWidth="1.65"
          strokeDasharray="2.5 2"
          strokeOpacity="0.58"
        />
        {/* Translucent tracing sheet layered in front */}
        <rect
          x="6.5"
          y="2.5"
          width="11"
          height="13"
          rx="2.4"
          fill="currentColor"
          fillOpacity="0.12"
          stroke="currentColor"
          strokeWidth="1.75"
        />
        {/* Crisp traced curve on top sheet */}
        <path
          d="M9.6 10.6 C10.4 7.6 13.6 7.4 14.5 9.8"
          stroke="currentColor"
          strokeWidth="1.7"
          strokeLinecap="round"
        />
      </svg>
    );
  }

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 20 20"
      fill="none"
      aria-hidden="true"
      className="sheet-mode-glyph"
    >
      {/* Crisp coloring page frame */}
      <rect
        x="3.2"
        y="2.6"
        width="13.6"
        height="14.8"
        rx="2.6"
        stroke="currentColor"
        strokeWidth="1.75"
      />
      {/* Filled color accent petal/droplet inside bold outline */}
      <path
        d="M10 6.3 C11.9 8.4 13.1 9.8 13.1 11.4 A3.1 3.1 0 1 1 6.9 11.4 C6.9 9.8 8.1 8.4 10 6.3 Z"
        fill="currentColor"
        fillOpacity="0.22"
        stroke="currentColor"
        strokeWidth="1.65"
        strokeLinejoin="round"
      />
    </svg>
  );
};

/**
 * Miniature 5-petal flower sheet illustration (echoing the app logo) used in both mode cards
 * so users immediately see solid coloring outlines vs. the non-photo blue lightbox guide.
 */
const ColorSheetPreview: React.FC = () => (
  <svg viewBox="0 0 116 74" className="sheet-mode-preview-svg" aria-hidden="true">
    {/* Lower leaves & curved stem cleanly below the flower head */}
    <g stroke="#18181B" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path
        d="M56.6 55.8 C51.2 49.8 43.2 49.2 39.2 52.8 C41.6 59 49.2 61.8 56.8 58.2 Z"
        fill="#74C957"
      />
      <path
        d="M59.2 53.6 C64.6 47.4 72.8 46.6 77 50.2 C74.4 56.6 66.8 59.6 59.2 56.2 Z"
        fill="#58B957"
      />
      <path
        d="M56.2 40 C55.4 49 56.2 58 57.6 66.5 C58 68 60.2 67.8 60.4 66.2 C59 57.8 58.6 49 59.4 40 Z"
        fill="#58B957"
      />
    </g>
    {/* 5 joyful petals filled inside crisp black outlines */}
    <g stroke="#18181B" strokeWidth="1.9" strokeLinejoin="round">
      <path d="M58 25 L45.77 17.94 A8.45 8.45 0 0 1 60.94 11.19 Z" fill="#F25C54" />
      <path d="M58 25 L47.51 34.45 A8.45 8.45 0 0 1 45.77 17.94 Z" fill="#F5B731" />
      <path d="M58 25 L63.74 37.90 A8.45 8.45 0 0 1 47.51 34.45 Z" fill="#4AA3E8" />
      <path d="M58 25 L72.04 23.52 A8.45 8.45 0 0 1 63.74 37.90 Z" fill="#1CA89E" />
      <path d="M58 25 L60.94 11.19 A8.45 8.45 0 0 1 72.04 23.52 Z" fill="#7B5CE6" />
      <circle cx="58" cy="25" r="5.65" fill="#FFFDF8" />
    </g>
  </svg>
);

const TraceSheetPreview: React.FC<{
  guideVisible: boolean;
  guideOpacity: number;
  guideStrokeDelta: number;
}> = ({ guideVisible, guideOpacity, guideStrokeDelta }) => {
  // Keep preview faintly legible even at minimum slider setting, and ultra-faint when hidden
  const previewOpacity = guideVisible ? Math.max(0.2, Math.min(0.92, guideOpacity * 1.15)) : 0.08;
  const previewStrokeWidth = Math.max(0.75, Math.min(3.4, 1.9 + guideStrokeDelta * 0.22));
  return (
    <svg viewBox="0 0 116 74" className="sheet-mode-preview-svg" aria-hidden="true">
      {/* Underlying non-photo blue tracing guide (reacts live to strength, visibility, and line size) */}
      <g
        fill="none"
        stroke="#2563EB"
        strokeWidth={previewStrokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{
          opacity: previewOpacity,
          transition: 'opacity 0.16s ease, stroke-width 0.14s ease',
        }}
      >
        <path d="M56.6 55.8 C51.2 49.8 43.2 49.2 39.2 52.8 C41.6 59 49.2 61.8 56.8 58.2 Z" />
        <path d="M59.2 53.6 C64.6 47.4 72.8 46.6 77 50.2 C74.4 56.6 66.8 59.6 59.2 56.2 Z" />
        <path d="M56.2 42.2 C55.6 50.2 56.2 58.5 57.6 66.5 C58 68 60.2 67.8 60.4 66.2 C59 58.2 58.6 50.2 59.3 42.2" />
        <path d="M58 25 L45.77 17.94 A8.45 8.45 0 0 1 60.94 11.19 Z" />
        <path d="M58 25 L47.51 34.45 A8.45 8.45 0 0 1 45.77 17.94 Z" />
        <path d="M58 25 L63.74 37.90 A8.45 8.45 0 0 1 47.51 34.45 Z" />
        <path d="M58 25 L72.04 23.52 A8.45 8.45 0 0 1 63.74 37.90 Z" />
        <path d="M58 25 L60.94 11.19 A8.45 8.45 0 0 1 72.04 23.52 Z" />
        <circle cx="58" cy="25" r="5.65" />
      </g>

      {/* Hand-traced dark charcoal pencil strokes layered cleanly on top */}
      <g
        fill="none"
        stroke="#1C1C1E"
        strokeWidth="2.05"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="M45.77 17.94 A8.45 8.45 0 0 1 60.94 11.19 A8.45 8.45 0 0 1 72.04 23.52" />
        <path d="M59.2 19.45 L60.94 11.19" />
        <circle cx="58" cy="25" r="5.65" fill="#F7FAFF" />
      </g>
    </svg>
  );
};

const COLOR_LINE_MODE_OPTIONS: readonly {
  mode: ColorLineMode;
  labelKey: MessageKey;
  descKey: MessageKey;
}[] = [
  { mode: 'inside', labelKey: 'sheetMode.inside', descKey: 'sheetMode.descInside' },
  { mode: 'under', labelKey: 'sheetMode.under', descKey: 'sheetMode.descUnder' },
  { mode: 'over', labelKey: 'sheetMode.over', descKey: 'sheetMode.descOver' },
];

/**
 * Miniature visual preview showing how brush strokes interact with black outlines
 * for each Color-mode line option (Inside, Under, Over).
 */
const ColorLineModePreview: React.FC<{ mode: ColorLineMode }> = ({ mode }) => {
  const clipId = useId();
  const strokes = (
    <g strokeLinecap="round" fill="none">
      <path d="M12 22 C26 24, 42 29, 66 36" stroke="#F25C54" strokeWidth="9" />
      <path d="M14 34 C28 36, 44 41, 67 47" stroke="#F5B731" strokeWidth="8.5" />
    </g>
  );
  const outline = (
    <circle cx="27" cy="29" r="18" fill="none" stroke="#18181B" strokeWidth="4.4" />
  );

  return (
    <svg viewBox="0 0 80 56" className="sheet-mode-preview-svg" aria-hidden="true">
      {mode === 'inside' && (
        <defs>
          <clipPath id={clipId}>
            <circle cx="27" cy="29" r="18" />
          </clipPath>
        </defs>
      )}
      {mode === 'over' ? (
        <>
          {outline}
          {strokes}
        </>
      ) : mode === 'inside' ? (
        <>
          <g clipPath={`url(#${clipId})`}>{strokes}</g>
          {outline}
        </>
      ) : (
        <>
          {strokes}
          {outline}
        </>
      )}
    </svg>
  );
};

export const SheetModePopover: React.FC<SheetModePopoverProps> = ({
  traceMode,
  colorLineMode,
  hasOverLinesPaint = false,
  guideVisible,
  guideOpacity,
  guideStrokeDelta,
  pencilOnly = false,
  style,
  onSelectMode,
  onSelectColorLineMode,
  onToggleGuideVisible,
  onChangeGuideOpacity,
  onChangeGuideStrokeDelta,
  onClose,
}) => {
  const { t } = useI18n();
  const pct = Math.round(guideOpacity * 100);
  const strokeMarks: readonly SliderMark[] = [
    { value: -3, label: t('sheetMode.markThin'), tolerance: 0.35 },
    { value: 0, label: t('sheetMode.markNormal'), tolerance: 0.35, emphasis: true },
    { value: 3, label: t('sheetMode.markThick'), tolerance: 0.35 },
    { value: 6, label: t('sheetMode.markBold'), tolerance: 0.35 },
  ];
  const activeLineOption =
    COLOR_LINE_MODE_OPTIONS.find((opt) => opt.mode === colorLineMode) ?? COLOR_LINE_MODE_OPTIONS[0];

  return (
    <div
      className="ios-popover sheet-mode-popover"
      role="dialog"
      aria-label={t('sheetMode.dialogAria')}
      style={style}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <div className="popover-header">
        <h2 className="popover-title">{t('sheetMode.title')}</h2>
        <button
          type="button"
          className="ios-close-circle"
          onClick={onClose}
          aria-label={t('sheetMode.close')}
        >
          <X size={15} />
        </button>
      </div>

      {/* Tactile Color vs. Trace visual cards */}
      <div className="sheet-mode-cards" role="radiogroup" aria-label={t('sheetMode.radiogroupAria')}>
        <button
          type="button"
          role="radio"
          aria-checked={!traceMode}
          className={`sheet-mode-card mode-color ${!traceMode ? 'active' : ''}`}
          onClick={() => onSelectMode(false)}
        >
          <div className="sheet-mode-preview">
            <ColorSheetPreview />
            <span className="sheet-mode-check" aria-hidden="true">
              <Check size={11} strokeWidth={3} />
            </span>
          </div>
          <div className="sheet-mode-card-copy">
            <span className="sheet-mode-card-title">{t('sheetMode.color')}</span>
            <span className="sheet-mode-card-desc">{t('sheetMode.colorDesc')}</span>
          </div>
        </button>

        <button
          type="button"
          role="radio"
          aria-checked={traceMode}
          className={`sheet-mode-card mode-trace ${traceMode ? 'active' : ''}`}
          onClick={() => onSelectMode(true)}
        >
          <div className="sheet-mode-preview is-trace">
            <TraceSheetPreview
              guideVisible={guideVisible}
              guideOpacity={guideOpacity}
              guideStrokeDelta={guideStrokeDelta}
            />
            <span className="sheet-mode-check" aria-hidden="true">
              <Check size={11} strokeWidth={3} />
            </span>
          </div>
          <div className="sheet-mode-card-copy">
            <span className="sheet-mode-card-title">{t('sheetMode.trace')}</span>
            <span className="sheet-mode-card-desc">{t('sheetMode.traceDesc')}</span>
          </div>
        </button>
      </div>

      {/* Smoothly revealed Color-mode line behavior controls when Color mode is active */}
      <div
        className={`sheet-mode-guide-collapse ${!traceMode ? 'open' : ''}`}
        aria-hidden={traceMode}
      >
        <div className="sheet-mode-guide-inner">
          <div className="sheet-mode-divider" />

          <div className="sheet-line-mode-section">
            <div className="ios-slider-header">
              <span className="ios-slider-caption">{t('sheetMode.lines')}</span>
            </div>
            <div
              className="sheet-line-mode-cards"
              role="radiogroup"
              aria-label={t('sheetMode.lineBehaviorAria')}
            >
              {COLOR_LINE_MODE_OPTIONS.map(({ mode, labelKey }) => {
                const isSelected = colorLineMode === mode;
                return (
                  <button
                    key={mode}
                    type="button"
                    role="radio"
                    aria-checked={isSelected}
                    className={`sheet-line-mode-card ${isSelected ? 'active' : ''}`}
                    tabIndex={!traceMode ? 0 : -1}
                    onClick={() => onSelectColorLineMode(mode)}
                  >
                    <div className="sheet-line-mode-preview">
                      <ColorLineModePreview mode={mode} />
                      <span className="sheet-line-mode-check" aria-hidden="true">
                        <Check size={10} strokeWidth={3} />
                      </span>
                    </div>
                    <span className="sheet-line-mode-label">{t(labelKey)}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <p className="sheet-guide-footnote">{t(activeLineOption.descKey)}</p>
          {hasOverLinesPaint && colorLineMode !== 'over' && (
            <p className="sheet-over-lines-notice" role="note">
              {t('sheetMode.overLinesNotice')}
            </p>
          )}
        </div>
      </div>

      {/* Smoothly revealed Tracing Guide controls when Trace mode is active */}
      <div
        className={`sheet-mode-guide-collapse ${traceMode ? 'open' : ''}`}
        aria-hidden={!traceMode}
      >
        <div className="sheet-mode-guide-inner">
          <div className="sheet-mode-divider" />

          <button
            type="button"
            className={`sheet-guide-toggle-row ${guideVisible ? 'active' : ''}`}
            aria-pressed={guideVisible}
            tabIndex={traceMode ? 0 : -1}
            onClick={onToggleGuideVisible}
          >
            <span className="sheet-guide-toggle-icon" aria-hidden="true">
              {guideVisible ? <Eye size={15} /> : <EyeOff size={15} />}
            </span>
            <span className="sheet-guide-toggle-label">{t('sheetMode.blueGuide')}</span>
            <span className={`menu-switch trace-switch ${guideVisible ? 'on' : ''}`} aria-hidden="true" />
          </button>

          <div className={`tool-opacity-section ${!guideVisible ? 'is-muted' : ''}`}>
            <div className="ios-slider-header">
              <span className="ios-slider-caption">{t('sheetMode.strength')}</span>
              <span className="ios-slider-readout">
                {guideVisible ? `${pct}%` : t('common.off')}
              </span>
            </div>
            <PointerRangeSlider
              min={0.08}
              max={0.8}
              step={0.01}
              value={guideOpacity}
              disabled={!guideVisible || !traceMode}
              pencilOnly={pencilOnly}
              ariaLabel={t('sheetMode.guideOpacityAria')}
              variant="opacity"
              fillGradient="linear-gradient(to right, rgba(37, 99, 235, 0.1), #2563eb)"
              marks={GUIDE_OPACITY_MARKS}
              accentColor="var(--trace-blue-text)"
              onChange={onChangeGuideOpacity}
            />
          </div>

          <div className={`tool-opacity-section ${!guideVisible ? 'is-muted' : ''}`}>
            <div className="ios-slider-header">
              <span className="ios-slider-caption">{t('sheetMode.lines')}</span>
              <span className="ios-slider-readout">
                {guideVisible ? formatStrokeDelta(guideStrokeDelta) : t('common.off')}
              </span>
            </div>
            <PointerRangeSlider
              min={-5}
              max={6}
              step={0.5}
              value={guideStrokeDelta}
              disabled={!guideVisible || !traceMode}
              pencilOnly={pencilOnly}
              ariaLabel={t('sheetMode.guideThicknessAria')}
              marks={strokeMarks}
              accentColor="var(--trace-blue-text)"
              onChange={onChangeGuideStrokeDelta}
            />
          </div>

          <p className="sheet-guide-footnote">{t('sheetMode.savedOmitGuide')}</p>
        </div>
      </div>
    </div>
  );
};
