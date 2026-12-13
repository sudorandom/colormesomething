import { StrokeTool } from '../gen/coloring/v1/artwork_pb';
import { getBrushRuntimeSpec } from './brushes/runtimeRegistry';

export const SOUND_STORAGE_KEY = 'cms.soundEffects.v1';

export type SoundInstrumentId =
  | 'fill'
  | 'pencil'
  | 'pen'
  | 'marker'
  | 'crayon'
  | 'eraser'
  | 'charcoal'
  | 'watercolor'
  | 'airbrush'
  | 'smudge'
  | 'glitter'
  | 'neon'
  | 'splatter';

export interface ToolSelectSoundProfile {
  /** Human-readable foley character for this instrument pickup cue */
  character: string;
  /** Primary tonal or noise anchor frequency (Hz) */
  anchorFreqHz: number;
  /** Approximate total cue duration (ms) */
  durationMs: number;
}

// Dreamy C-Lydian fairy-tale celesta scale (C6 -> G7) for whimsical Glitter sparkles
const GLITTER_SPARKLE_SCALE_HZ = [
  1046.5,  // C6
  1174.66, // D6
  1318.51, // E6
  1479.98, // F#6 (Lydian magic!)
  1567.98, // G6
  1760.0,  // A6
  1975.53, // B6
  2093.0,  // C7
  2349.32, // D7
  2637.02, // E7
  2959.96, // F#7
  3135.96, // G7
] as const;

/**
 * Distinct procedural foley profiles played when switching between drawing tools.
 */
export const TOOL_SELECT_SOUND_PROFILES: Record<SoundInstrumentId, ToolSelectSoundProfile> = {
  fill: { character: 'watercolor-drop', anchorFreqHz: 310, durationMs: 92 },
  marker: { character: 'cap-pop', anchorFreqHz: 260, durationMs: 80 },
  pen: { character: 'retract-click', anchorFreqHz: 1960, durationMs: 70 },
  pencil: { character: 'wood-tap-graphite', anchorFreqHz: 640, durationMs: 60 },
  crayon: { character: 'wax-knock-rustle', anchorFreqHz: 220, durationMs: 80 },
  eraser: { character: 'rubber-bounce-rub', anchorFreqHz: 155, durationMs: 80 },
  charcoal: { character: 'chalk-stick-tap', anchorFreqHz: 480, durationMs: 72 },
  watercolor: { character: 'wet-brush-dip', anchorFreqHz: 390, durationMs: 110 },
  airbrush: { character: 'pneumatic-psst', anchorFreqHz: 2800, durationMs: 88 },
  smudge: { character: 'velvet-finger-swipe', anchorFreqHz: 620, durationMs: 85 },
  glitter: { character: 'crystal-sparkle-chime', anchorFreqHz: 2480, durationMs: 145 },
  neon: { character: 'tube-glow-ignition', anchorFreqHz: 520, durationMs: 115 },
  splatter: { character: 'bristle-flick-pop', anchorFreqHz: 940, durationMs: 85 },
};

export interface StrokeAcousticTargets {
  /** Primary bandpass center frequency (Hz) */
  primaryFreq: number;
  /** Primary bandpass resonance Q */
  primaryQ: number;
  /** Primary voice gain (0..1 before master bus) */
  primaryGain: number;
  /** Secondary texture/harmonic bandpass center frequency (Hz) */
  secondaryFreq: number;
  /** Secondary bandpass resonance Q */
  secondaryQ: number;
  /** Secondary voice gain (0..1 before master bus) */
  secondaryGain: number;
  /** Paper-tooth / wax-grain modulation rate (Hz) */
  grainRate: number;
  /** Modulation depth (0..1) */
  grainDepth: number;
  /** Noise texture playback rate scaling with utensil velocity */
  playbackRate: number;
}

export interface QuickShapeTickAcoustic {
  /** Subtle tonal ping frequency (Hz) */
  toneFreq: number;
  /** Tonal ping peak gain (0..1 before master bus) */
  toneGain: number;
  /** Wooden drafting-dial click center frequency (Hz) */
  clickFreq: number;
  /** Click peak gain (0..1 before master bus) */
  clickGain: number;
  /** Decay duration in seconds */
  durationSec: number;
}

/**
 * Computes subtle precision-dial / drafting-ruler micro-tick acoustics for dragging a snapped
 * QuickShape (resizing, rotating, or aiming), keeping it crisp and geometric instead of brush friction.
 */
export function computeQuickShapeTickAcoustic(
  speedPxPerSec: number,
  constrained: boolean,
): QuickShapeTickAcoustic {
  const speedNorm = clamp(Math.pow(Math.max(0, speedPxPerSec) / 1400, 0.65), 0, 1);
  const baseTone = constrained ? 920 : 740;
  return {
    toneFreq: baseTone * (0.94 + speedNorm * 0.2),
    toneGain: (constrained ? 0.052 : 0.042) * (0.78 + speedNorm * 0.36),
    clickFreq: constrained ? 2450 : 1950,
    clickGain: (constrained ? 0.036 : 0.026) * (0.8 + speedNorm * 0.3),
    durationSec: constrained ? 0.026 : 0.022,
  };
}

/**
 * Maps a hex color into a gentle, warm frequency range (460..780 Hz) for subtle color-select
 * audio feedback so darker tones sound slightly warmer and brighter tones slightly airier.
 */
export function computeColorSelectPitchHz(hex?: string): number {
  const clean = typeof hex === 'string' ? hex.trim().replace(/^#/, '') : '';
  if (!/^[0-9a-f]{6}$/i.test(clean)) return 590;
  const r = parseInt(clean.slice(0, 2), 16) / 255;
  const g = parseInt(clean.slice(2, 4), 16) / 255;
  const b = parseInt(clean.slice(4, 6), 16) / 255;
  const lum = 0.299 * r + 0.587 * g + 0.114 * b;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const delta = max - min;
  let hueNorm = 0;
  if (delta > 0.01) {
    let h = 0;
    if (max === r) h = ((g - b) / delta + 6) % 6;
    else if (max === g) h = (b - r) / delta + 2;
    else h = (r - g) / delta + 4;
    hueNorm = h / 6;
  }
  const hueOffset = Math.sin(hueNorm * Math.PI * 2) * 38;
  return clamp(480 + lum * 240 + hueOffset, 460, 780);
}

const MASTER_GAIN_LEVEL = 0.22;
/** Global linear gain reduction applied to all freehand brush stroke & touchdown sounds. */
export const BRUSH_VOLUME_SCALE = 0.42;
/** Wall-clock window (ms) after which an unchanging running AudioContext.currentTime is treated as stalled. */
const AUDIO_CLOCK_STALL_MS = 350;
/** Timeout (ms) after which a hanging AudioContext.resume() marks the context for rebuild on the next gesture. */
const AUDIO_RESUME_TIMEOUT_MS = 300;
/** Native iOS/iPadOS lifecycle event dispatched from CapacitorView.swift on background/active transitions. */
export const APP_LIFECYCLE_EVENT_NAME = 'colormesomething:applifecycle';

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function randRange(min: number, max: number): number {
  return min + Math.random() * (max - min);
}

/**
 * Ornstein-Uhlenbeck step: nudges a value randomly while gently pulling it back toward 0.
 */
function stepWander(current: number, stepScale: number, maxAbs: number): number {
  const pulled = current * 0.84 + (Math.random() * 2 - 1) * stepScale;
  return clamp(pulled, -maxAbs, maxAbs);
}

export function readSoundPreference(): boolean {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return true;
    const raw = window.localStorage.getItem(SOUND_STORAGE_KEY);
    if (raw === '0' || raw === 'false' || raw === 'off') return false;
    return true;
  } catch {
    return true;
  }
}

export function writeSoundPreference(enabled: boolean): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.setItem(SOUND_STORAGE_KEY, enabled ? '1' : '0');
  } catch {
    // ignore storage quota/privacy failures
  }
}

export function strokeToolToSoundInstrument(tool: StrokeTool): SoundInstrumentId {
  const profile = getBrushRuntimeSpec(tool).soundProfile;
  switch (profile) {
    case 'pencil':
    case 'charcoal':
      return 'pencil';
    case 'pen':
      return 'pen';
    case 'crayon':
      return 'crayon';
    case 'eraser':
    case 'smudge':
      return 'eraser';
    case 'watercolor':
    case 'splatter':
      return 'fill';
    case 'marker':
    case 'airbrush':
    case 'glitter':
    default:
      return 'marker';
  }
}

/**
 * Computes physically grounded acoustic filter, playback-rate, and gain targets for each
 * drawing instrument given current stroke speed (canonical px/sec), stylus pressure (0..1),
 * and brush size (0..1).
 */
export function computeStrokeAcousticTargets(
  tool: StrokeTool,
  speedPxPerSec: number,
  pressure: number,
  brushSize: number,
): StrokeAcousticTargets {
  // Expressive velocity response separating slow careful lines from brisk shading sweeps
  const speedNorm = clamp(Math.pow(Math.max(0, speedPxPerSec) / 1450, 0.72), 0, 1);
  // Subtle fade-in threshold so tiny pointer jitter produces silence
  const motionGate = speedPxPerSec < 12 ? 0 : clamp((speedPxPerSec - 12) / 55, 0, 1);
  const p = clamp(pressure || 0.5, 0.15, 1);
  const sizeNorm = clamp(brushSize, 0.004, 0.08) / 0.08;
  // Larger tips sound deeper and fuller; fine tips sound crisper
  const sizePitchScale = 1.14 - sizeNorm * 0.26;

  // Wide velocity envelope so slow strokes stay delicate and fast strokes swell naturally
  const env = motionGate * (0.16 + 0.84 * speedNorm) * (0.64 + 0.48 * p) * BRUSH_VOLUME_SCALE;

  switch (tool) {
    case StrokeTool.PENCIL:
      // Crisp, dry graphite grain scratching across toothy paper
      return {
        primaryFreq: (1750 + speedNorm * 2350) * sizePitchScale,
        primaryQ: 1.85 + speedNorm * 0.45,
        primaryGain: env * 0.34,
        secondaryFreq: (4100 + speedNorm * 2600) * sizePitchScale,
        secondaryQ: 2.3,
        secondaryGain: env * 0.12,
        grainRate: 16 + speedNorm * 48,
        grainDepth: 0.34 + p * 0.16,
        playbackRate: 0.74 + speedNorm * 0.76,
      };

    case StrokeTool.PEN:
      // Smooth, quiet ink-nib glide on paper (warmer and softer than dry graphite pencil)
      return {
        primaryFreq: (1350 + speedNorm * 1250) * sizePitchScale,
        primaryQ: 1.9 + speedNorm * 0.35,
        primaryGain: env * 0.15,
        secondaryFreq: (1100 + speedNorm * 950) * sizePitchScale,
        secondaryQ: 2.4,
        secondaryGain: env * 0.05,
        grainRate: 16 + speedNorm * 40,
        grainDepth: 0.14 + speedNorm * 0.06,
        playbackRate: 0.78 + speedNorm * 0.58,
      };

    case StrokeTool.MARKER:
      // Soft damp felt-tip swoosh with subtle warm felt fiber resonance that brightens with speed
      return {
        primaryFreq: (760 + speedNorm * 1300) * sizePitchScale,
        primaryQ: 1.25 + speedNorm * 0.25,
        primaryGain: env * 0.36,
        secondaryFreq: (1750 + speedNorm * 1450) * sizePitchScale,
        secondaryQ: 6.2,
        secondaryGain: env * 0.085,
        grainRate: 11 + speedNorm * 28,
        grainDepth: 0.16 + speedNorm * 0.06,
        playbackRate: 0.76 + speedNorm * 0.68,
      };

    case StrokeTool.CRAYON:
      // Warm waxy rumble + bumpy paper-tooth drag
      return {
        primaryFreq: (380 + speedNorm * 720) * sizePitchScale,
        primaryQ: 1.35,
        primaryGain: env * 0.22,
        secondaryFreq: (1100 + speedNorm * 1400) * sizePitchScale,
        secondaryQ: 1.7,
        secondaryGain: env * 0.08,
        grainRate: 11 + speedNorm * 36,
        grainDepth: 0.3 + p * 0.14,
        playbackRate: 0.7 + speedNorm * 0.78,
      };

    case StrokeTool.ERASER:
      // Cushioned soft rubbery friction rub across paper
      return {
        primaryFreq: (260 + speedNorm * 520) * sizePitchScale,
        primaryQ: 1.45,
        primaryGain: env * 0.45,
        secondaryFreq: (780 + speedNorm * 920) * sizePitchScale,
        secondaryQ: 1.2,
        secondaryGain: env * 0.17,
        grainRate: 9 + speedNorm * 26,
        grainDepth: 0.26 + speedNorm * 0.08,
        playbackRate: 0.72 + speedNorm * 0.66,
      };

    case StrokeTool.CHARCOAL:
      // Broad, velvety, coarse dry-charcoal stick rumbling across heavy cold-press tooth
      return {
        primaryFreq: (960 + speedNorm * 1380) * sizePitchScale,
        primaryQ: 1.45 + speedNorm * 0.3,
        primaryGain: env * 0.36,
        secondaryFreq: (2850 + speedNorm * 2350) * sizePitchScale,
        secondaryQ: 1.9,
        secondaryGain: env * 0.14,
        grainRate: 13 + speedNorm * 40,
        grainDepth: 0.42 + p * 0.18,
        playbackRate: 0.68 + speedNorm * 0.74,
      };

    case StrokeTool.OIL_PASTEL:
      // Thick, buttery oil-pastel drag: deeper and creamier than dry wax crayon
      return {
        primaryFreq: (290 + speedNorm * 420) * sizePitchScale,
        primaryQ: 1.15,
        primaryGain: env * 0.25,
        secondaryFreq: (860 + speedNorm * 920) * sizePitchScale,
        secondaryQ: 1.5,
        secondaryGain: env * 0.08,
        grainRate: 9 + speedNorm * 26,
        grainDepth: 0.22 + p * 0.1,
        playbackRate: 0.66 + speedNorm * 0.64,
      };

    case StrokeTool.BRUSH_PEN:
      // Supple flexible nylon-bristle ink glide
      return {
        primaryFreq: (1040 + speedNorm * 1160) * sizePitchScale,
        primaryQ: 1.65 + speedNorm * 0.25,
        primaryGain: env * 0.18,
        secondaryFreq: (2050 + speedNorm * 1250) * sizePitchScale,
        secondaryQ: 2.8,
        secondaryGain: env * 0.06,
        grainRate: 14 + speedNorm * 32,
        grainDepth: 0.12 + speedNorm * 0.05,
        playbackRate: 0.76 + speedNorm * 0.62,
      };

    case StrokeTool.MONOLINE:
      // Crisp, steady technical fineliner tip on smooth paper
      return {
        primaryFreq: (2100 + speedNorm * 1550) * sizePitchScale,
        primaryQ: 2.4 + speedNorm * 0.35,
        primaryGain: env * 0.14,
        secondaryFreq: (3600 + speedNorm * 1450) * sizePitchScale,
        secondaryQ: 2.9,
        secondaryGain: env * 0.045,
        grainRate: 18 + speedNorm * 44,
        grainDepth: 0.16 + speedNorm * 0.06,
        playbackRate: 0.84 + speedNorm * 0.56,
      };

    case StrokeTool.WATERCOLOR:
      // Soft wet sable-brush swoosh across damp cotton paper
      return {
        primaryFreq: (540 + speedNorm * 860) * sizePitchScale,
        primaryQ: 0.95,
        primaryGain: env * 0.28,
        secondaryFreq: (1680 + speedNorm * 1150) * sizePitchScale,
        secondaryQ: 1.6,
        secondaryGain: env * 0.09,
        grainRate: 8 + speedNorm * 18,
        grainDepth: 0.1 + speedNorm * 0.04,
        playbackRate: 0.72 + speedNorm * 0.54,
      };

    case StrokeTool.AIRBRUSH:
      // Continuous soft pneumatic air-nozzle hiss
      return {
        primaryFreq: (3350 + speedNorm * 1850) * sizePitchScale,
        primaryQ: 0.85,
        primaryGain: env * 0.26,
        secondaryFreq: (1450 + speedNorm * 950) * sizePitchScale,
        secondaryQ: 1.1,
        secondaryGain: env * 0.11,
        grainRate: 6 + speedNorm * 12,
        grainDepth: 0.05,
        playbackRate: 0.92 + speedNorm * 0.38,
      };

    case StrokeTool.SMUDGE:
      // Quiet, velvety fingertip / blending-stump rub across paper
      return {
        primaryFreq: (340 + speedNorm * 440) * sizePitchScale,
        primaryQ: 1.1,
        primaryGain: env * 0.24,
        secondaryFreq: (1060 + speedNorm * 780) * sizePitchScale,
        secondaryQ: 1.35,
        secondaryGain: env * 0.09,
        grainRate: 10 + speedNorm * 22,
        grainDepth: 0.18 + p * 0.08,
        playbackRate: 0.7 + speedNorm * 0.56,
      };

    case StrokeTool.GLITTER:
      // Whisper-soft airy stardust bed (paired with whimsical celesta sparkle bells during strokes)
      return {
        primaryFreq: (2400 + speedNorm * 1400) * sizePitchScale,
        primaryQ: 1.6,
        primaryGain: env * 0.085,
        secondaryFreq: (4600 + speedNorm * 1900) * sizePitchScale,
        secondaryQ: 3.4,
        secondaryGain: env * 0.065,
        grainRate: 24 + speedNorm * 38,
        grainDepth: 0.22 + speedNorm * 0.1,
        playbackRate: 0.9 + speedNorm * 0.52,
      };

    case StrokeTool.NEON:
      // Luminous resonant glass-marker hum + silky high sheen
      return {
        primaryFreq: (680 + speedNorm * 620) * sizePitchScale,
        primaryQ: 4.2,
        primaryGain: env * 0.22,
        secondaryFreq: (2800 + speedNorm * 1550) * sizePitchScale,
        secondaryQ: 3.6,
        secondaryGain: env * 0.09,
        grainRate: 10 + speedNorm * 18,
        grainDepth: 0.08,
        playbackRate: 0.82 + speedNorm * 0.48,
      };

    case StrokeTool.RAINBOW:
      // Bright, airy felt-ribbon swoosh with playful harmonic sheen
      return {
        primaryFreq: (960 + speedNorm * 1280) * sizePitchScale,
        primaryQ: 1.4,
        primaryGain: env * 0.29,
        secondaryFreq: (2400 + speedNorm * 1650) * sizePitchScale,
        secondaryQ: 4.5,
        secondaryGain: env * 0.095,
        grainRate: 12 + speedNorm * 28,
        grainDepth: 0.12 + speedNorm * 0.05,
        playbackRate: 0.78 + speedNorm * 0.68,
      };

    case StrokeTool.SPLATTER:
      // Brisk wet bristle flick and rapid droplet patter
      return {
        primaryFreq: (1250 + speedNorm * 1680) * sizePitchScale,
        primaryQ: 1.65,
        primaryGain: env * 0.26,
        secondaryFreq: (3250 + speedNorm * 2200) * sizePitchScale,
        secondaryQ: 2.8,
        secondaryGain: env * 0.13,
        grainRate: 28 + speedNorm * 52,
        grainDepth: 0.44 + speedNorm * 0.12,
        playbackRate: 0.84 + speedNorm * 0.78,
      };

    default:
      return {
        primaryFreq: 1100 + speedNorm * 1100,
        primaryQ: 1.4,
        primaryGain: env * 0.32,
        secondaryFreq: 2200 + speedNorm * 1000,
        secondaryQ: 2.6,
        secondaryGain: env * 0.08,
        grainRate: 15 + speedNorm * 30,
        grainDepth: 0.2,
        playbackRate: 0.78 + speedNorm * 0.64,
      };
  }
}

interface ActiveStrokeVoice {
  tool: StrokeTool;
  source: AudioBufferSourceNode;
  primaryFilter: BiquadFilterNode;
  primaryGain: GainNode;
  secondaryFilter: BiquadFilterNode;
  secondaryGain: GainNode;
  grainSource: AudioBufferSourceNode;
  grainDepthGain: GainNode;
  voiceGain: GainNode;
  stopTimer: ReturnType<typeof setTimeout> | null;
  /** Per-stroke organic timbre biases so repeated strokes never sound identical */
  pitchBias: number;
  qBias: number;
  rateBias: number;
  gainBias: number;
  /** Smoothed velocity and stochastic random-walk drift updated during movement */
  smoothedSpeed: number;
  freqWander: number;
  gainWander: number;
  rateWander: number;
  lastUpdateAt: number;
  lastGlitterSparkleAt: number;
  glitterNoteIndex: number;
}

/**
 * Procedural Web Audio Foley synthesizer for Color Me Something.
 * Generates organic, velocity-responsive paper-and-instrument acoustics with zero external audio files.
 */
export class InstrumentSoundEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private warmthFilter: BiquadFilterNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private grainModBuffer: AudioBuffer | null = null;
  private activeVoice: ActiveStrokeVoice | null = null;
  private enabled: boolean = readSoundPreference();
  private lastSelectSoundAt = 0;
  private lastColorSelectSoundAt = 0;
  private lastPageFlipSoundAt = 0;
  private lastHistorySoundAt = 0;
  private lastQuickShapeTickAt = 0;
  private lastQuickShapeConstraintAt = 0;
  private hasInitializedContext = false;
  private ctxNeedsRebuild = false;
  private wasHiddenOrBackgrounded = false;
  private lastClockAudioTime: number | null = null;
  private lastClockWallMs = 0;
  private resumeWatchdogTimer: ReturnType<typeof setTimeout> | null = null;
  private ctxStateChangeCleanup: (() => void) | null = null;
  private lifecycleBound = false;

  constructor() {
    this.installLifecycleListeners();
  }

  private getWallNowMs(): number {
    return typeof performance !== 'undefined' && typeof performance.now === 'function'
      ? performance.now()
      : Date.now();
  }

  private installLifecycleListeners(): void {
    if (this.lifecycleBound || typeof window === 'undefined') return;
    this.lifecycleBound = true;

    const onVisibilityChange = () => {
      if (typeof document === 'undefined') return;
      if (document.hidden) {
        this.handleAppBackgrounded();
      } else if (this.wasHiddenOrBackgrounded) {
        this.handleAppResumed();
      }
    };

    const onPageHide = () => {
      this.handleAppBackgrounded();
    };

    const onPageShow = (e: PageTransitionEvent) => {
      if (e.persisted || this.wasHiddenOrBackgrounded) {
        this.handleAppResumed();
      }
    };

    const onNativeLifecycle = (e: Event) => {
      const detail = (e as CustomEvent<{ state?: string; afterBackground?: boolean }>).detail;
      if (!detail) return;
      if (detail.state === 'background') {
        this.handleAppBackgrounded();
      } else if (detail.state === 'active' && (detail.afterBackground || this.wasHiddenOrBackgrounded)) {
        this.handleAppResumed();
      }
    };

    const onGestureUnlock = () => {
      if (!this.enabled || !this.hasInitializedContext) return;
      const state = this.ctx ? (this.ctx.state as string) : null;
      if (!this.ctx || this.ctxNeedsRebuild || state !== 'running') {
        this.ensureContext();
      }
    };

    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibilityChange);
    }
    window.addEventListener('pagehide', onPageHide);
    window.addEventListener('pageshow', onPageShow);
    window.addEventListener(APP_LIFECYCLE_EVENT_NAME, onNativeLifecycle);
    window.addEventListener('pointerdown', onGestureUnlock, { capture: true, passive: true });
    window.addEventListener('touchstart', onGestureUnlock, { capture: true, passive: true });
    window.addEventListener('keydown', onGestureUnlock, { capture: true, passive: true });
  }

  /**
   * Tears down the active AudioContext when the app backgrounds or the device sleeps so
   * iPadOS/WebKit never leaves a wedged `'interrupted'` or frozen-clock CoreAudio session.
   */
  handleAppBackgrounded(): void {
    this.wasHiddenOrBackgrounded = true;
    this.endStroke(true);
    this.resetContext();
  }

  /**
   * Clears any pre-sleep AudioContext on wake/foreground (covering the case where iOS froze
   * the WebContent process before the background event could run) so the next gesture builds
   * a fresh, healthy AudioContext.
   */
  handleAppResumed(): void {
    this.wasHiddenOrBackgrounded = false;
    this.endStroke(true);
    this.resetContext();
  }

  private clearResumeWatchdog(): void {
    if (this.resumeWatchdogTimer !== null) {
      clearTimeout(this.resumeWatchdogTimer);
      this.resumeWatchdogTimer = null;
    }
  }

  /**
   * Closes and discards the current AudioContext and cached nodes so the next call creates
   * a fresh context. Safe to call repeatedly or from unit tests.
   */
  resetContext(): void {
    this.clearResumeWatchdog();
    this.ctxNeedsRebuild = false;
    this.lastClockAudioTime = null;
    this.lastClockWallMs = 0;

    if (this.ctxStateChangeCleanup) {
      this.ctxStateChangeCleanup();
      this.ctxStateChangeCleanup = null;
    }

    const oldCtx = this.ctx;
    this.ctx = null;
    this.masterGain = null;
    this.warmthFilter = null;
    this.noiseBuffer = null;
    this.grainModBuffer = null;

    if (oldCtx && (oldCtx.state as string) !== 'closed' && typeof oldCtx.close === 'function') {
      try {
        void oldCtx.close().catch(() => {
          // Ignore close errors on already-interrupted contexts
        });
      } catch {
        // Ignore synchronous close errors
      }
    }
  }

  private isClockStalled(ctx: AudioContext): boolean {
    if ((ctx.state as string) !== 'running') return false;
    const nowWall = this.getWallNowMs();
    const audioTime = Number.isFinite(ctx.currentTime) ? ctx.currentTime : 0;

    if (this.lastClockAudioTime === null) {
      this.lastClockAudioTime = audioTime;
      this.lastClockWallMs = nowWall;
      return false;
    }

    if (audioTime > this.lastClockAudioTime + 0.0001) {
      this.lastClockAudioTime = audioTime;
      this.lastClockWallMs = nowWall;
      return false;
    }

    return nowWall - this.lastClockWallMs >= AUDIO_CLOCK_STALL_MS;
  }

  private requestResumeWithWatchdog(ctx: AudioContext): Promise<void> {
    this.clearResumeWatchdog();
    this.resumeWatchdogTimer = setTimeout(() => {
      this.resumeWatchdogTimer = null;
      if (this.ctx === ctx && (ctx.state as string) !== 'running') {
        this.ctxNeedsRebuild = true;
      }
    }, AUDIO_RESUME_TIMEOUT_MS);

    try {
      return ctx
        .resume()
        .then(() => {
          if (this.ctx !== ctx) return;
          if ((ctx.state as string) === 'running') {
            this.clearResumeWatchdog();
            this.lastClockAudioTime = Number.isFinite(ctx.currentTime) ? ctx.currentTime : 0;
            this.lastClockWallMs = this.getWallNowMs();
          } else if ((ctx.state as string) === 'interrupted') {
            this.ctxNeedsRebuild = true;
          }
        })
        .catch(() => {
          if (this.ctx === ctx) {
            this.ctxNeedsRebuild = true;
          }
        });
    } catch {
      this.ctxNeedsRebuild = true;
      return Promise.resolve();
    }
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  setEnabled(next: boolean): void {
    this.enabled = next;
    writeSoundPreference(next);
    if (!next) {
      this.endStroke();
    } else {
      this.ensureContext();
    }
    if (this.masterGain && this.ctx) {
      const now = this.ctx.currentTime;
      this.masterGain.gain.cancelScheduledValues(now);
      this.masterGain.gain.setTargetAtTime(next ? MASTER_GAIN_LEVEL : 0, now, 0.02);
    }
  }

  /** Primes/unlocks the AudioContext inside a user gesture for slightly deferred cues (e.g. droplet landing). */
  prime(): void {
    this.ensureContext();
  }

  private ensureContext(skipAutoResume = false): AudioContext | null {
    if (!this.enabled) return null;
    if (typeof window === 'undefined') return null;

    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return null;

    if (this.ctx) {
      const state = this.ctx.state as string;
      if (
        state === 'closed' ||
        state === 'interrupted' ||
        this.ctxNeedsRebuild ||
        this.isClockStalled(this.ctx)
      ) {
        this.endStroke(true);
        this.resetContext();
      }
    }

    if (!this.ctx) {
      try {
        const ctx = new AudioCtx();
        const warmth = ctx.createBiquadFilter();
        warmth.type = 'lowpass';
        warmth.frequency.value = 8400;
        warmth.Q.value = 0.65;

        const master = ctx.createGain();
        master.gain.value = this.enabled ? MASTER_GAIN_LEVEL : 0;

        // Gentle soft-limiter keeps rapid strokes and fills lush without clipping
        const compressor = ctx.createDynamicsCompressor();
        compressor.threshold.value = -10;
        compressor.knee.value = 18;
        compressor.ratio.value = 3;
        compressor.attack.value = 0.004;
        compressor.release.value = 0.08;

        warmth.connect(master);
        master.connect(compressor);
        compressor.connect(ctx.destination);

        const onStateChange = () => {
          if (this.ctx !== ctx) return;
          const nextState = ctx.state as string;
          if (nextState === 'interrupted' || nextState === 'closed') {
            this.endStroke(true);
            this.ctxNeedsRebuild = true;
          } else if (nextState === 'running') {
            this.clearResumeWatchdog();
            this.ctxNeedsRebuild = false;
            this.lastClockAudioTime = Number.isFinite(ctx.currentTime) ? ctx.currentTime : 0;
            this.lastClockWallMs = this.getWallNowMs();
          }
        };
        if (typeof ctx.addEventListener === 'function') {
          ctx.addEventListener('statechange', onStateChange);
          this.ctxStateChangeCleanup = () => {
            ctx.removeEventListener('statechange', onStateChange);
          };
        }

        this.ctx = ctx;
        this.warmthFilter = warmth;
        this.masterGain = master;
        this.hasInitializedContext = true;
        this.ctxNeedsRebuild = false;
        this.lastClockAudioTime =
          (ctx.state as string) === 'running' && Number.isFinite(ctx.currentTime)
            ? ctx.currentTime
            : null;
        this.lastClockWallMs = this.getWallNowMs();
        // Build compact procedural buffers synchronously (<1ms) so the very first gesture
        // unlocks Web Audio and plays immediately on Safari, Chrome, and Firefox.
        this.noiseBuffer = this.buildPaperNoiseBuffer(ctx);
        this.grainModBuffer = this.buildOrganicGrainModBuffer(ctx);
      } catch {
        return null;
      }
    }

    if (!skipAutoResume && (this.ctx.state as string) !== 'running') {
      void this.requestResumeWithWatchdog(this.ctx);
    }

    return this.ctx;
  }

  /**
   * Executes a one-shot audio cue immediately when the AudioContext is running,
   * or right after `resume()` resolves so the first click on web is never silently dropped.
   */
  private withRunningContext(play: (ctx: AudioContext) => void): void {
    const ctx = this.ensureContext(true);
    if (!ctx || !this.warmthFilter) return;
    if ((ctx.state as string) === 'running') {
      play(ctx);
      return;
    }
    void this.requestResumeWithWatchdog(ctx).then(() => {
      if (
        !this.enabled ||
        this.ctx !== ctx ||
        !this.warmthFilter ||
        (ctx.state as string) !== 'running'
      ) {
        return;
      }
      play(ctx);
    });
  }

  /**
   * Builds a 1.2-second seamless pink-tilted paper-grain noise buffer with irregular fiber texture.
   * Fast enough (<1ms) to construct synchronously on the first user gesture without stalling pointerdown.
   */
  private buildPaperNoiseBuffer(ctx: AudioContext): AudioBuffer {
    const durationSec = 1.2;
    const length = Math.floor(ctx.sampleRate * durationSec);
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);

    let seed = ((Date.now() ^ 0x9e3779b9) >>> 0) || 1;
    const nextRand = () => {
      seed ^= seed << 13;
      seed ^= seed >>> 17;
      seed ^= seed << 5;
      return (seed >>> 0) / 4294967296;
    };

    let b0 = 0;
    let b1 = 0;
    let b2 = 0;
    let b3 = 0;
    let b4 = 0;
    let b5 = 0;
    let b6 = 0;
    let fiberEnv = 1;
    let maxAbs = 0.001;

    for (let i = 0; i < length; i++) {
      const white = nextRand() * 2 - 1;
      b0 = 0.99886 * b0 + white * 0.0555179;
      b1 = 0.99332 * b1 + white * 0.0750759;
      b2 = 0.96900 * b2 + white * 0.1538520;
      b3 = 0.86650 * b3 + white * 0.3104856;
      b4 = 0.55000 * b4 + white * 0.5329522;
      b5 = -0.7616 * b5 - white * 0.0168980;
      const pink = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.16;
      b6 = white * 0.115926;

      // Subtle slow paper-fiber density fluctuations + tiny occasional paper-tooth micro-snags
      fiberEnv = fiberEnv * 0.997 + (0.82 + nextRand() * 0.36) * 0.003;
      const toothGrains = nextRand() < 0.0035 ? (nextRand() * 2 - 1) * 0.45 : 0;

      const sample = (pink * 0.78 + white * 0.22) * fiberEnv + toothGrains;
      data[i] = sample;
      const abs = Math.abs(sample);
      if (abs > maxAbs) maxAbs = abs;
    }

    // Normalize peak to ~0.92 for strong headroom through narrow bandpass filters
    const norm = 0.92 / maxAbs;
    for (let i = 0; i < length; i++) {
      data[i] = clamp(data[i] * norm, -0.95, 0.95);
    }

    // Crossfade the last 25ms into the start for seamless looping
    const fadeLen = Math.min(Math.floor(ctx.sampleRate * 0.025), Math.floor(length / 4));
    for (let i = 0; i < fadeLen; i++) {
      const t = i / fadeLen;
      data[length - fadeLen + i] = data[length - fadeLen + i] * (1 - t) + data[i] * t;
    }

    return buffer;
  }

  /**
   * Builds a 1.5-second aperiodic low-frequency roughness buffer (in [-1, 1]) used to modulate
   * paper-tooth amplitude organically instead of a mechanical periodic sine LFO.
   */
  private buildOrganicGrainModBuffer(ctx: AudioContext): AudioBuffer {
    const durationSec = 1.0;
    const length = Math.floor(ctx.sampleRate * durationSec);
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);

    let seed = (((Date.now() + 1337) ^ 0x85ebca6b) >>> 0) || 7;
    const nextRand = () => {
      seed ^= seed << 13;
      seed ^= seed >>> 17;
      seed ^= seed << 5;
      return (seed >>> 0) / 4294967296;
    };

    // Two-pole smoothed random walk gives irregular ~12-40 Hz fibrous paper texture
    const alphaFast = 0.012;
    const alphaSlow = 0.0018;
    let fast = 0;
    let slow = 0;
    let maxAbs = 0.001;

    for (let i = 0; i < length; i++) {
      const r = nextRand() * 2 - 1;
      fast += (r - fast) * alphaFast;
      slow += (fast - slow) * alphaSlow;
      // High-pass subtract DC drift so the modulator stays centered around 0
      const val = fast - slow;
      data[i] = val;
      const abs = Math.abs(val);
      if (abs > maxAbs) maxAbs = abs;
    }

    const norm = 0.95 / maxAbs;
    for (let i = 0; i < length; i++) {
      data[i] *= norm;
    }

    const fadeLen = Math.min(Math.floor(ctx.sampleRate * 0.04), Math.floor(length / 4));
    for (let i = 0; i < fadeLen; i++) {
      const t = i / fadeLen;
      data[length - fadeLen + i] = data[length - fadeLen + i] * (1 - t) + data[i] * t;
    }

    return buffer;
  }

  /**
   * Plays a gentle, varied touchdown contact sound when a stylus/finger first touches paper.
   */
  private playTouchdown(ctx: AudioContext, tool: StrokeTool, pressure: number): void {
    if (!this.warmthFilter || !this.noiseBuffer) return;
    const now = ctx.currentTime;
    const p = clamp(pressure || 0.5, 0.2, 1);

    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    src.playbackRate.setValueAtTime(randRange(0.88, 1.14), now);
    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    const gain = ctx.createGain();

    let freq = 1800;
    let q = 2.0;
    let peak = 0.11;
    let dur = 0.028;

    switch (tool) {
      case StrokeTool.PENCIL:
        freq = randRange(2350, 3150);
        q = randRange(2.0, 2.8);
        peak = 0.13 * p * randRange(0.88, 1.12);
        dur = randRange(0.02, 0.03);
        break;
      case StrokeTool.PEN:
        freq = randRange(1550, 2150);
        q = randRange(1.8, 2.5);
        peak = 0.06 * p * randRange(0.88, 1.12);
        dur = randRange(0.015, 0.022);
        break;
      case StrokeTool.MARKER:
        freq = randRange(820, 1180);
        q = randRange(1.2, 1.7);
        peak = 0.13 * p * randRange(0.88, 1.12);
        dur = randRange(0.028, 0.038);
        break;
      case StrokeTool.CRAYON:
        freq = randRange(390, 560);
        q = randRange(1.3, 1.9);
        peak = 0.085 * p * randRange(0.88, 1.12);
        dur = randRange(0.03, 0.042);
        break;
      case StrokeTool.ERASER:
        freq = randRange(280, 400);
        q = randRange(1.3, 1.8);
        peak = 0.15 * p * randRange(0.88, 1.12);
        dur = randRange(0.032, 0.044);
        break;
      case StrokeTool.CHARCOAL:
        freq = randRange(1050, 1550);
        q = randRange(1.4, 2.0);
        peak = 0.13 * p * randRange(0.88, 1.12);
        dur = randRange(0.026, 0.038);
        break;
      case StrokeTool.OIL_PASTEL:
        freq = randRange(310, 460);
        q = randRange(1.1, 1.6);
        peak = 0.09 * p * randRange(0.88, 1.12);
        dur = randRange(0.032, 0.044);
        break;
      case StrokeTool.BRUSH_PEN:
        freq = randRange(1150, 1650);
        q = randRange(1.5, 2.1);
        peak = 0.075 * p * randRange(0.88, 1.12);
        dur = randRange(0.018, 0.026);
        break;
      case StrokeTool.MONOLINE:
        freq = randRange(2100, 2800);
        q = randRange(2.2, 2.9);
        peak = 0.06 * p * randRange(0.88, 1.12);
        dur = randRange(0.012, 0.019);
        break;
      case StrokeTool.WATERCOLOR:
        freq = randRange(540, 820);
        q = randRange(0.9, 1.3);
        peak = 0.095 * p * randRange(0.88, 1.12);
        dur = randRange(0.036, 0.05);
        break;
      case StrokeTool.AIRBRUSH:
        freq = randRange(3200, 4400);
        q = randRange(0.8, 1.2);
        peak = 0.07 * p * randRange(0.88, 1.12);
        dur = randRange(0.034, 0.048);
        break;
      case StrokeTool.SMUDGE:
        freq = randRange(340, 500);
        q = randRange(1.0, 1.5);
        peak = 0.08 * p * randRange(0.88, 1.12);
        dur = randRange(0.03, 0.042);
        break;
      case StrokeTool.GLITTER: {
        // Delicate ascending 2-note celesta fairy-bell twinkle on touchdown
        const baseIdx = Math.floor(Math.random() * 5) + 2;
        const n1 = GLITTER_SPARKLE_SCALE_HZ[baseIdx];
        const n2 = GLITTER_SPARKLE_SCALE_HZ[Math.min(GLITTER_SPARKLE_SCALE_HZ.length - 1, baseIdx + 2)];
        this.playGlitterBell(ctx, now, n1, 0.068 * p, 0.14);
        this.playGlitterBell(ctx, now + 0.028, n2, 0.056 * p, 0.17);
        return;
      }
      case StrokeTool.NEON:
        freq = randRange(740, 1020);
        q = randRange(3.2, 4.4);
        peak = 0.08 * p * randRange(0.88, 1.12);
        dur = randRange(0.024, 0.034);
        break;
      case StrokeTool.RAINBOW:
        freq = randRange(1020, 1480);
        q = randRange(1.4, 2.0);
        peak = 0.11 * p * randRange(0.88, 1.12);
        dur = randRange(0.026, 0.036);
        break;
      case StrokeTool.SPLATTER:
        freq = randRange(1650, 2600);
        q = randRange(1.8, 2.6);
        peak = 0.11 * p * randRange(0.88, 1.12);
        dur = randRange(0.02, 0.032);
        break;
      default:
        break;
    }

    filter.frequency.setValueAtTime(freq, now);
    filter.Q.setValueAtTime(q, now);

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(peak * BRUSH_VOLUME_SCALE, now + 0.004);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + dur);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.warmthFilter);

    const offset = Math.random() * Math.max(0.1, this.noiseBuffer.duration - 0.1);
    src.start(now, offset, dur + 0.015);
  }

  /**
   * Synthesizes a dreamy, glassy celesta / fairy-dust bell twinkle with gentle octave overtone.
   */
  private playGlitterBell(
    ctx: AudioContext,
    startAt: number,
    freqHz: number,
    peak: number,
    decayDur: number,
  ): void {
    const jitter = randRange(0.994, 1.006);
    const fundamental = clamp(freqHz * jitter, 600, 4200);
    this.scheduleToneBurst(ctx, {
      type: 'sine',
      startAt,
      startFreq: fundamental,
      endFreq: fundamental * 1.012,
      rampDur: Math.min(0.04, decayDur * 0.35),
      decayDur,
      peak: peak * BRUSH_VOLUME_SCALE,
      attackDur: 0.003,
    });
    // Whisper-soft crystalline octave shimmer overtone
    if (fundamental * 2 <= 6800) {
      this.scheduleToneBurst(ctx, {
        type: 'sine',
        startAt: startAt + 0.002,
        startFreq: fundamental * 2,
        endFreq: fundamental * 2.02,
        rampDur: Math.min(0.03, decayDur * 0.25),
        decayDur: decayDur * 0.65,
        peak: peak * 0.26 * BRUSH_VOLUME_SCALE,
        attackDur: 0.002,
      });
    }
  }

  /**
   * Starts a continuous velocity- and pressure-responsive stroke Foley voice with per-stroke variation.
   */
  beginStroke(
    tool: StrokeTool,
    brushSize: number,
    pressure = 0.5,
    options?: { skipTouchdown?: boolean },
  ): void {
    this.endStroke();
    const ctx = this.ensureContext();
    if (!ctx || !this.warmthFilter) return;

    this.startStrokeVoice(ctx, tool, brushSize, pressure, Boolean(options?.skipTouchdown));
  }

  private startStrokeVoice(
    ctx: AudioContext,
    tool: StrokeTool,
    brushSize: number,
    pressure: number,
    skipTouchdown = false,
  ): void {
    if (!this.warmthFilter || !this.noiseBuffer || !this.grainModBuffer) return;

    const now = ctx.currentTime;
    if (!skipTouchdown) {
      this.playTouchdown(ctx, tool, pressure);
    }

    const pitchBias = randRange(0.91, 1.09);
    const qBias = randRange(0.88, 1.12);
    const rateBias = randRange(0.9, 1.1);
    const gainBias = randRange(0.9, 1.1);

    const initial = computeStrokeAcousticTargets(tool, 0, pressure, brushSize);

    const source = ctx.createBufferSource();
    source.buffer = this.noiseBuffer;
    source.loop = true;
    source.playbackRate.setValueAtTime(initial.playbackRate * rateBias, now);

    const primaryFilter = ctx.createBiquadFilter();
    primaryFilter.type = 'bandpass';
    primaryFilter.frequency.setValueAtTime(clamp(initial.primaryFreq * pitchBias, 120, 7800), now);
    primaryFilter.Q.setValueAtTime(initial.primaryQ * qBias, now);

    const primaryGain = ctx.createGain();
    primaryGain.gain.setValueAtTime(0, now);

    const secondaryFilter = ctx.createBiquadFilter();
    secondaryFilter.type = 'bandpass';
    secondaryFilter.frequency.setValueAtTime(
      clamp(initial.secondaryFreq * pitchBias, 180, 8200),
      now,
    );
    secondaryFilter.Q.setValueAtTime(initial.secondaryQ * qBias, now);

    const secondaryGain = ctx.createGain();
    secondaryGain.gain.setValueAtTime(0, now);

    // Organic aperiodic paper-tooth / wax-grain AM modulation on the combined voice gain
    const voiceGain = ctx.createGain();
    voiceGain.gain.setValueAtTime(1.0, now);

    const grainSource = ctx.createBufferSource();
    grainSource.buffer = this.grainModBuffer;
    grainSource.loop = true;
    grainSource.playbackRate.setValueAtTime(clamp((initial.grainRate / 22) * rateBias, 0.35, 3.2), now);

    const grainDepthGain = ctx.createGain();
    grainDepthGain.gain.setValueAtTime(initial.grainDepth * 0.42, now);

    grainSource.connect(grainDepthGain);
    grainDepthGain.connect(voiceGain.gain);

    source.connect(primaryFilter);
    primaryFilter.connect(primaryGain);
    primaryGain.connect(voiceGain);

    source.connect(secondaryFilter);
    secondaryFilter.connect(secondaryGain);
    secondaryGain.connect(voiceGain);

    voiceGain.connect(this.warmthFilter);

    const noiseOffset = Math.random() * Math.max(0.1, this.noiseBuffer.duration - 0.1);
    const grainOffset = Math.random() * Math.max(0.1, this.grainModBuffer.duration - 0.1);
    source.start(now, noiseOffset);
    grainSource.start(now, grainOffset);

    this.activeVoice = {
      tool,
      source,
      primaryFilter,
      primaryGain,
      secondaryFilter,
      secondaryGain,
      grainSource,
      grainDepthGain,
      voiceGain,
      stopTimer: null,
      pitchBias,
      qBias,
      rateBias,
      gainBias,
      smoothedSpeed: 0,
      freqWander: 0,
      gainWander: 0,
      rateWander: 0,
      lastUpdateAt: 0,
      lastGlitterSparkleAt: now,
      glitterNoteIndex: Math.floor(Math.random() * 5) + 1,
    };
  }

  /**
   * Modulates the active stroke sound in real time based on drawing speed, acceleration,
   * stylus pressure, and organic random-walk micro-variation.
   */
  updateStroke(speedPxPerSec: number, pressure: number, brushSize: number): void {
    const voice = this.activeVoice;
    const ctx = this.ctx;
    if (!voice || !ctx || !this.enabled) return;
    if (ctx.state !== 'running') {
      void ctx.resume().catch(() => {});
    }

    const now = ctx.currentTime;
    // Throttle AudioParam automation to ~32Hz (matching the 18-30ms smoothing constants)
    // so long 240Hz Apple Pencil strokes do not enqueue thousands of CoreAudio events.
    if (voice.lastUpdateAt > 0 && now - voice.lastUpdateAt < 0.03) {
      return;
    }
    voice.lastUpdateAt = now;
    const rawSpeed = Math.max(0, speedPxPerSec);
    // Track acceleration bursts (e.g. quick scribbling or direction changes)
    const speedDelta = Math.max(0, rawSpeed - voice.smoothedSpeed);
    const accelBoost = clamp(speedDelta / 1600, 0, 0.24);
    voice.smoothedSpeed =
      voice.smoothedSpeed === 0 ? rawSpeed : voice.smoothedSpeed * 0.58 + rawSpeed * 0.42;

    // Continuously breathe pitch, texture rate, and gain with a bounded random walk
    voice.freqWander = stepWander(voice.freqWander, 0.045, 0.11);
    voice.gainWander = stepWander(voice.gainWander, 0.06, 0.16);
    voice.rateWander = stepWander(voice.rateWander, 0.035, 0.08);

    const targets = computeStrokeAcousticTargets(
      voice.tool,
      voice.smoothedSpeed,
      pressure,
      brushSize,
    );

    const freqMult = voice.pitchBias * (1 + voice.freqWander + accelBoost * 0.35);
    const gainMult = voice.gainBias * (1 + voice.gainWander + accelBoost * 0.55);
    const rateMult = voice.rateBias * (1 + voice.rateWander + accelBoost * 0.25);

    const primaryFreq = clamp(targets.primaryFreq * freqMult, 120, 7800);
    const secondaryFreq = clamp(targets.secondaryFreq * freqMult, 180, 8200);
    const playbackRate = clamp(targets.playbackRate * rateMult, 0.5, 2.2);
    const grainPlaybackRate = clamp((targets.grainRate / 22) * rateMult, 0.35, 3.6);

    voice.source.playbackRate.setTargetAtTime(playbackRate, now, 0.022);
    voice.primaryFilter.frequency.setTargetAtTime(primaryFreq, now, 0.022);
    voice.primaryFilter.Q.setTargetAtTime(targets.primaryQ * voice.qBias, now, 0.03);
    voice.primaryGain.gain.setTargetAtTime(Math.max(0, targets.primaryGain * gainMult), now, 0.018);

    voice.secondaryFilter.frequency.setTargetAtTime(secondaryFreq, now, 0.022);
    voice.secondaryFilter.Q.setTargetAtTime(targets.secondaryQ * voice.qBias, now, 0.03);
    voice.secondaryGain.gain.setTargetAtTime(
      Math.max(0, targets.secondaryGain * gainMult),
      now,
      0.018,
    );

    voice.grainSource.playbackRate.setTargetAtTime(grainPlaybackRate, now, 0.03);
    voice.grainDepthGain.gain.setTargetAtTime(targets.grainDepth * 0.42, now, 0.03);

    // Whimsical cascading fairy-dust celesta chimes while drawing with Glitter
    if (voice.tool === StrokeTool.GLITTER && voice.smoothedSpeed > 28) {
      const speedNorm = clamp(Math.pow(voice.smoothedSpeed / 1350, 0.72), 0, 1);
      const minIntervalSec = 0.118 - speedNorm * 0.062; // ~118ms slow -> ~56ms brisk sweep
      if (now - voice.lastGlitterSparkleAt >= minIntervalSec) {
        voice.lastGlitterSparkleAt = now;
        // Walk melodically along the C-Lydian fairy scale, rising gently with stroke speed
        const stepChoices = speedNorm > 0.45 ? [1, 1, 2, 2, -1] : [1, 2, -1, 1, -2];
        const step = stepChoices[Math.floor(Math.random() * stepChoices.length)];
        const maxIdx = GLITTER_SPARKLE_SCALE_HZ.length - 1;
        let nextIdx = voice.glitterNoteIndex + step;
        if (nextIdx > maxIdx) nextIdx = Math.max(2, maxIdx - 3 - Math.floor(Math.random() * 3));
        if (nextIdx < 0) nextIdx = 1 + Math.floor(Math.random() * 3);
        voice.glitterNoteIndex = nextIdx;

        const baseHz = GLITTER_SPARKLE_SCALE_HZ[nextIdx];
        const p = clamp(pressure || 0.65, 0.2, 1);
        const bellPeak = (0.048 + speedNorm * 0.042) * (0.72 + p * 0.35);
        const bellDecay = 0.13 + (1 - speedNorm) * 0.08;
        this.playGlitterBell(ctx, now, baseHz, bellPeak, bellDecay);

        // Occasional paired upper-harmony star twinkle on wider or livelier strokes
        if (speedNorm > 0.32 || brushSize > 0.05) {
          const echoIdx = Math.min(maxIdx, nextIdx + (Math.random() < 0.6 ? 2 : 3));
          const echoHz = GLITTER_SPARKLE_SCALE_HZ[echoIdx];
          this.playGlitterBell(ctx, now + randRange(0.02, 0.038), echoHz, bellPeak * 0.58, bellDecay * 0.9);
        }
      }
    }

    // If the pointer stops moving while still held down, fade friction smoothly to silence
    if (voice.stopTimer !== null) {
      clearTimeout(voice.stopTimer);
    }
    voice.stopTimer = setTimeout(() => {
      if (this.activeVoice !== voice || !this.ctx) return;
      const t = this.ctx.currentTime;
      voice.smoothedSpeed = 0;
      voice.primaryGain.gain.setTargetAtTime(0, t, 0.032);
      voice.secondaryGain.gain.setTargetAtTime(0, t, 0.032);
    }, 65);
  }

  /**
   * Smoothly fades out and disposes the active stroke voice on pointerup / cancel.
   * Pass `immediate = true` when tearing down across sleep/background or context rebuild.
   */
  endStroke(immediate = false): void {
    const voice = this.activeVoice;
    if (!voice) return;
    this.activeVoice = null;

    if (voice.stopTimer !== null) {
      clearTimeout(voice.stopTimer);
      voice.stopTimer = null;
    }

    const stopNodes = () => {
      try {
        voice.source.stop();
        voice.grainSource.stop();
        voice.source.disconnect();
        voice.grainSource.disconnect();
        voice.voiceGain.disconnect();
      } catch {
        // already stopped
      }
    };

    const ctx = this.ctx;
    if (!ctx || immediate) {
      stopNodes();
      return;
    }

    const now = ctx.currentTime;
    try {
      voice.primaryGain.gain.cancelScheduledValues(now);
      voice.secondaryGain.gain.cancelScheduledValues(now);
      voice.primaryGain.gain.setTargetAtTime(0, now, 0.018);
      voice.secondaryGain.gain.setTargetAtTime(0, now, 0.018);

      const cleanupDelayMs = 95;
      setTimeout(stopNodes, cleanupDelayMs);
    } catch {
      stopNodes();
    }
  }

  /**
   * Plays a gentle, organically varied paint-drop + soft watercolor paper-soak sound for Fill Bucket.
   */
  playFillSound(opacity = 1): void {
    this.withRunningContext((ctx) => {
      if (!this.warmthFilter || !this.noiseBuffer) return;

      const now = ctx.currentTime;
      const pitchJitter = randRange(0.88, 1.13);
      const durJitter = randRange(0.86, 1.16);
      const opScale = (0.72 + 0.28 * clamp(opacity, 0.1, 1)) * randRange(0.9, 1.1);

      // 1. Soft liquid paint drop ("ploop") rising smoothly in pitch
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      const startFreq = 265 * pitchJitter;
      const endFreq = randRange(500, 580) * pitchJitter;
      osc.frequency.setValueAtTime(startFreq, now);
      osc.frequency.exponentialRampToValueAtTime(endFreq, now + 0.082 * durJitter);

      const dropGain = ctx.createGain();
      dropGain.gain.setValueAtTime(0.0001, now);
      dropGain.gain.linearRampToValueAtTime(0.24 * opScale, now + 0.01);
      dropGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.135 * durJitter);

      osc.connect(dropGain);
      dropGain.connect(this.warmthFilter);
      osc.start(now);
      osc.stop(now + 0.15 * durJitter);

      // 2. Soft watery wash puff (paint spreading across paper fibers)
      const wash = ctx.createBufferSource();
      wash.buffer = this.noiseBuffer;
      wash.playbackRate.setValueAtTime(randRange(0.86, 1.18), now);

      const washFilter = ctx.createBiquadFilter();
      washFilter.type = 'bandpass';
      washFilter.frequency.setValueAtTime(randRange(1020, 1380) * pitchJitter, now);
      washFilter.frequency.exponentialRampToValueAtTime(
        randRange(620, 820) * pitchJitter,
        now + 0.13 * durJitter,
      );
      washFilter.Q.setValueAtTime(randRange(1.15, 1.65), now);

      const washGain = ctx.createGain();
      washGain.gain.setValueAtTime(0.0001, now);
      washGain.gain.linearRampToValueAtTime(0.18 * opScale, now + 0.015);
      washGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.145 * durJitter);

      wash.connect(washFilter);
      washFilter.connect(washGain);
      washGain.connect(this.warmthFilter);

      const offset = Math.random() * Math.max(0.1, this.noiseBuffer.duration - 0.25);
      wash.start(now, offset, 0.17 * durJitter);
    });
  }

  private scheduleToneBurst(
    ctx: AudioContext,
    opts: {
      type: OscillatorType;
      startAt: number;
      startFreq: number;
      endFreq: number;
      rampDur: number;
      decayDur: number;
      peak: number;
      attackDur?: number;
      lowpassHz?: number;
    },
  ): void {
    if (!this.warmthFilter) return;
    const osc = ctx.createOscillator();
    osc.type = opts.type;
    osc.frequency.setValueAtTime(Math.max(40, opts.startFreq), opts.startAt);
    osc.frequency.exponentialRampToValueAtTime(
      Math.max(40, opts.endFreq),
      opts.startAt + Math.max(0.005, opts.rampDur),
    );

    const gain = ctx.createGain();
    const attack = opts.attackDur ?? 0.004;
    gain.gain.setValueAtTime(0.0001, opts.startAt);
    gain.gain.linearRampToValueAtTime(opts.peak, opts.startAt + attack);
    gain.gain.exponentialRampToValueAtTime(0.0001, opts.startAt + Math.max(attack + 0.006, opts.decayDur));

    if (opts.lowpassHz) {
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.setValueAtTime(opts.lowpassHz, opts.startAt);
      osc.connect(lp);
      lp.connect(gain);
    } else {
      osc.connect(gain);
    }
    gain.connect(this.warmthFilter);
    osc.start(opts.startAt);
    osc.stop(opts.startAt + opts.decayDur + 0.012);
  }

  private scheduleNoiseBurst(
    ctx: AudioContext,
    opts: {
      startAt: number;
      startFreq: number;
      endFreq?: number;
      q: number;
      dur: number;
      peak: number;
      attackDur?: number;
      playbackRate?: number;
    },
  ): void {
    if (!this.warmthFilter || !this.noiseBuffer) return;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    src.playbackRate.setValueAtTime(opts.playbackRate ?? randRange(0.92, 1.08), opts.startAt);

    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(opts.startFreq, opts.startAt);
    if (opts.endFreq && opts.endFreq !== opts.startFreq) {
      filter.frequency.exponentialRampToValueAtTime(opts.endFreq, opts.startAt + opts.dur);
    }
    filter.Q.setValueAtTime(opts.q, opts.startAt);

    const gain = ctx.createGain();
    const attack = opts.attackDur ?? 0.003;
    gain.gain.setValueAtTime(0.0001, opts.startAt);
    gain.gain.linearRampToValueAtTime(opts.peak, opts.startAt + attack);
    gain.gain.exponentialRampToValueAtTime(0.0001, opts.startAt + Math.max(attack + 0.005, opts.dur));

    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.warmthFilter);

    const offset = Math.random() * Math.max(0.1, this.noiseBuffer.duration - opts.dur - 0.05);
    src.start(opts.startAt, offset, opts.dur + 0.015);
  }

  /**
   * Plays a distinct, tool-specific physical foley cue when switching drawing tools:
   * - fill: watery paint droplet bloop
   * - marker: plastic cap slide + hollow uncapping pop
   * - pen: crisp two-stage retractable click-clack
   * - pencil: cedar wood tap + dry graphite scratch flick
   * - crayon: paper-sleeve rustle + soft dull wax barrel knocks
   * - eraser: cushioned pink-rubber bounce + soft friction rub
   */
  playToolSelectSound(instrument: SoundInstrumentId): void {
    const nowMs = performance.now();
    if (nowMs - this.lastSelectSoundAt < 70) return;
    this.lastSelectSoundAt = nowMs;

    this.withRunningContext((ctx) => {
      if (!this.warmthFilter || !this.noiseBuffer) return;

      const now = ctx.currentTime;
      const jitter = randRange(0.94, 1.06);

      switch (instrument) {
        case 'fill': {
          // Gentle watercolor droplet "bloop" + tiny liquid shimmer
          this.scheduleToneBurst(ctx, {
            type: 'sine',
            startAt: now,
            startFreq: 310 * jitter,
            endFreq: 620 * jitter,
            rampDur: 0.054,
            decayDur: 0.082,
            peak: 0.16,
            attackDur: 0.006,
          });
          this.scheduleToneBurst(ctx, {
            type: 'sine',
            startAt: now + 0.012,
            startFreq: 860 * jitter,
            endFreq: 1080 * jitter,
            rampDur: 0.036,
            decayDur: 0.055,
            peak: 0.045,
          });
          this.scheduleNoiseBurst(ctx, {
            startAt: now + 0.006,
            startFreq: 1150 * jitter,
            endFreq: 720 * jitter,
            q: 1.5,
            dur: 0.052,
            peak: 0.06,
            attackDur: 0.008,
          });
          break;
        }

        case 'marker': {
          // Uncapping a felt-tip marker: brief plastic slide followed by hollow tube POP!
          this.scheduleNoiseBurst(ctx, {
            startAt: now,
            startFreq: 1950 * jitter,
            endFreq: 2550 * jitter,
            q: 2.5,
            dur: 0.022,
            peak: 0.065,
            attackDur: 0.004,
          });
          this.scheduleToneBurst(ctx, {
            type: 'sine',
            startAt: now + 0.018,
            startFreq: 260 * jitter,
            endFreq: 690 * jitter,
            rampDur: 0.026,
            decayDur: 0.052,
            peak: 0.17,
            attackDur: 0.003,
          });
          this.scheduleNoiseBurst(ctx, {
            startAt: now + 0.018,
            startFreq: 1320 * jitter,
            q: 5.8,
            dur: 0.036,
            peak: 0.11,
            attackDur: 0.002,
          });
          break;
        }

        case 'pen': {
          // Crisp two-stage retractable ballpoint pen "clik-clack!"
          this.scheduleNoiseBurst(ctx, {
            startAt: now,
            startFreq: 3400 * jitter,
            q: 3.2,
            dur: 0.011,
            peak: 0.11,
            attackDur: 0.0015,
          });
          this.scheduleToneBurst(ctx, {
            type: 'triangle',
            startAt: now,
            startFreq: 1420 * jitter,
            endFreq: 1040 * jitter,
            rampDur: 0.012,
            decayDur: 0.016,
            peak: 0.06,
            attackDur: 0.0015,
          });
          // Second latch click
          this.scheduleNoiseBurst(ctx, {
            startAt: now + 0.034,
            startFreq: 4400 * jitter,
            q: 3.6,
            dur: 0.013,
            peak: 0.14,
            attackDur: 0.0015,
          });
          this.scheduleToneBurst(ctx, {
            type: 'sine',
            startAt: now + 0.034,
            startFreq: 1960 * jitter,
            endFreq: 1620 * jitter,
            rampDur: 0.016,
            decayDur: 0.024,
            peak: 0.075,
            attackDur: 0.0015,
          });
          break;
        }

        case 'pencil': {
          // Dry cedar wood barrel tap + crisp graphite tip flick on paper
          this.scheduleToneBurst(ctx, {
            type: 'triangle',
            startAt: now,
            startFreq: 640 * jitter,
            endFreq: 530 * jitter,
            rampDur: 0.024,
            decayDur: 0.034,
            peak: 0.13,
            attackDur: 0.002,
            lowpassHz: 1900,
          });
          this.scheduleToneBurst(ctx, {
            type: 'sine',
            startAt: now,
            startFreq: 1260 * jitter,
            endFreq: 1080 * jitter,
            rampDur: 0.018,
            decayDur: 0.026,
            peak: 0.065,
            attackDur: 0.002,
          });
          this.scheduleNoiseBurst(ctx, {
            startAt: now + 0.017,
            startFreq: 3000 * jitter,
            endFreq: 3900 * jitter,
            q: 2.8,
            dur: 0.026,
            peak: 0.09,
            attackDur: 0.003,
          });
          break;
        }

        case 'crayon': {
          // Paper sleeve rustle + two soft, dull waxy-barrel knocks
          this.scheduleNoiseBurst(ctx, {
            startAt: now,
            startFreq: 820 * jitter,
            endFreq: 620 * jitter,
            q: 1.3,
            dur: 0.048,
            peak: 0.075,
            attackDur: 0.006,
          });
          this.scheduleToneBurst(ctx, {
            type: 'triangle',
            startAt: now + 0.005,
            startFreq: 220 * jitter,
            endFreq: 155 * jitter,
            rampDur: 0.028,
            decayDur: 0.036,
            peak: 0.15,
            attackDur: 0.003,
            lowpassHz: 620,
          });
          this.scheduleToneBurst(ctx, {
            type: 'triangle',
            startAt: now + 0.036,
            startFreq: 268 * jitter,
            endFreq: 192 * jitter,
            rampDur: 0.024,
            decayDur: 0.034,
            peak: 0.12,
            attackDur: 0.003,
            lowpassHz: 650,
          });
          break;
        }

        case 'eraser': {
          // Cushioned pink rubber bounce + soft rubber-on-paper rub
          this.scheduleToneBurst(ctx, {
            type: 'sine',
            startAt: now,
            startFreq: 165 * jitter,
            endFreq: 92 * jitter,
            rampDur: 0.048,
            decayDur: 0.068,
            peak: 0.21,
            attackDur: 0.004,
          });
          this.scheduleNoiseBurst(ctx, {
            startAt: now + 0.012,
            startFreq: 460 * jitter,
            endFreq: 720 * jitter,
            q: 2.3,
            dur: 0.056,
            peak: 0.12,
            attackDur: 0.007,
          });
          break;
        }

        case 'charcoal': {
          // Dry chalky stick knock + gritty dusty scrape
          this.scheduleToneBurst(ctx, {
            type: 'triangle',
            startAt: now,
            startFreq: 480 * jitter,
            endFreq: 310 * jitter,
            rampDur: 0.022,
            decayDur: 0.036,
            peak: 0.16,
            attackDur: 0.002,
            lowpassHz: 1400,
          });
          this.scheduleNoiseBurst(ctx, {
            startAt: now + 0.01,
            startFreq: 1650 * jitter,
            endFreq: 2350 * jitter,
            q: 1.7,
            dur: 0.048,
            peak: 0.11,
            attackDur: 0.004,
          });
          break;
        }

        case 'watercolor': {
          // Soft wet brush dip + bright water surface ripple
          this.scheduleToneBurst(ctx, {
            type: 'sine',
            startAt: now,
            startFreq: 340 * jitter,
            endFreq: 740 * jitter,
            rampDur: 0.064,
            decayDur: 0.095,
            peak: 0.17,
            attackDur: 0.006,
          });
          this.scheduleToneBurst(ctx, {
            type: 'sine',
            startAt: now + 0.032,
            startFreq: 690 * jitter,
            endFreq: 980 * jitter,
            rampDur: 0.044,
            decayDur: 0.068,
            peak: 0.08,
            attackDur: 0.005,
          });
          this.scheduleNoiseBurst(ctx, {
            startAt: now + 0.008,
            startFreq: 1400 * jitter,
            endFreq: 860 * jitter,
            q: 1.4,
            dur: 0.065,
            peak: 0.065,
            attackDur: 0.008,
          });
          break;
        }

        case 'airbrush': {
          // Crisp pneumatic nozzle psst-puff + tiny valve click
          this.scheduleToneBurst(ctx, {
            type: 'triangle',
            startAt: now,
            startFreq: 1850 * jitter,
            endFreq: 1320 * jitter,
            rampDur: 0.01,
            decayDur: 0.016,
            peak: 0.075,
            attackDur: 0.0015,
          });
          this.scheduleNoiseBurst(ctx, {
            startAt: now + 0.008,
            startFreq: 3200 * jitter,
            endFreq: 2100 * jitter,
            q: 1.1,
            dur: 0.078,
            peak: 0.115,
            attackDur: 0.006,
          });
          break;
        }

        case 'smudge': {
          // Warm velvet fingertip swipe across soft paper
          this.scheduleNoiseBurst(ctx, {
            startAt: now,
            startFreq: 520 * jitter,
            endFreq: 940 * jitter,
            q: 1.9,
            dur: 0.074,
            peak: 0.115,
            attackDur: 0.012,
          });
          this.scheduleToneBurst(ctx, {
            type: 'sine',
            startAt: now + 0.008,
            startFreq: 210 * jitter,
            endFreq: 280 * jitter,
            rampDur: 0.048,
            decayDur: 0.062,
            peak: 0.09,
            attackDur: 0.01,
          });
          break;
        }

        case 'glitter': {
          // Whimsical four-note C-Lydian fairy-dust arpeggio shimmer
          const notes = [1318.51, 1479.98, 1975.53, 2637.02];
          notes.forEach((hz, idx) => {
            this.playGlitterBell(ctx, now + idx * 0.028, hz * jitter, 0.11 - idx * 0.012, 0.15 + idx * 0.02);
          });
          break;
        }

        case 'neon': {
          // Warm glowing tube ignition hum + crisp upward harmonic bloom
          this.scheduleToneBurst(ctx, {
            type: 'triangle',
            startAt: now,
            startFreq: 290 * jitter,
            endFreq: 580 * jitter,
            rampDur: 0.055,
            decayDur: 0.092,
            peak: 0.13,
            attackDur: 0.005,
            lowpassHz: 2400,
          });
          this.scheduleToneBurst(ctx, {
            type: 'sine',
            startAt: now + 0.016,
            startFreq: 880 * jitter,
            endFreq: 1320 * jitter,
            rampDur: 0.045,
            decayDur: 0.08,
            peak: 0.075,
            attackDur: 0.004,
          });
          break;
        }

        case 'splatter': {
          // Bristle flick + three tiny staggered droplet pops
          this.scheduleNoiseBurst(ctx, {
            startAt: now,
            startFreq: 2200 * jitter,
            endFreq: 1200 * jitter,
            q: 2.0,
            dur: 0.024,
            peak: 0.09,
            attackDur: 0.002,
          });
          const drops = [
            { t: 0.012, f0: 420, f1: 790, pk: 0.12 },
            { t: 0.032, f0: 560, f1: 960, pk: 0.095 },
            { t: 0.052, f0: 680, f1: 1120, pk: 0.075 },
          ];
          for (const d of drops) {
            this.scheduleToneBurst(ctx, {
              type: 'sine',
              startAt: now + d.t,
              startFreq: d.f0 * jitter,
              endFreq: d.f1 * jitter,
              rampDur: 0.022,
              decayDur: 0.034,
              peak: d.pk,
              attackDur: 0.002,
            });
          }
          break;
        }
      }
    });
  }

  /**
   * Subtle tactile pop when opening/closing tool menus or switching categories.
   */
  playMenuClickSound(pitchMultiplier = 1): void {
    const nowMs = performance.now();
    if (nowMs - this.lastSelectSoundAt < 35) return;
    this.lastSelectSoundAt = nowMs;

    this.withRunningContext((ctx) => {
      if (!this.warmthFilter) return;
      const now = ctx.currentTime;
      const mul = clamp(pitchMultiplier, 0.75, 1.45);
      this.scheduleToneBurst(ctx, {
        type: 'sine',
        startAt: now,
        startFreq: 520 * mul,
        endFreq: 740 * mul,
        rampDur: 0.022,
        decayDur: 0.036,
        peak: 0.09,
        attackDur: 0.002,
      });
    });
  }

  /**
   * Gentle musical marimba tick as the pointer glides across swatches in the quick color arc.
   */
  playQuickColorTickSound(index: number, total: number): void {
    const nowMs = performance.now();
    if (nowMs - this.lastSelectSoundAt < 28) return;
    this.lastSelectSoundAt = nowMs;

    this.withRunningContext((ctx) => {
      if (!this.warmthFilter) return;
      const now = ctx.currentTime;
      const frac = total > 1 ? clamp(index / (total - 1), 0, 1) : 0.5;
      // Pentatonic-feeling upward arc from ~440Hz to ~880Hz
      const freq = 440 * Math.pow(2, frac * 0.85);
      this.scheduleToneBurst(ctx, {
        type: 'sine',
        startAt: now,
        startFreq: freq,
        endFreq: freq * 1.06,
        rampDur: 0.018,
        decayDur: 0.044,
        peak: 0.085,
        attackDur: 0.002,
      });
    });
  }

  /**
   * Plays a subtle, warm ceramic-droplet cue when a color is selected or lands in the dock ring.
   */
  playColorSelectSound(hex?: string): void {
    const nowMs = performance.now();
    if (nowMs - this.lastColorSelectSoundAt < 60) return;
    this.lastColorSelectSoundAt = nowMs;

    const baseFreq = computeColorSelectPitchHz(hex);
    this.withRunningContext((ctx) => {
      if (!this.warmthFilter) return;

      const now = ctx.currentTime;
      const jitter = randRange(0.97, 1.03);

      // Delicate, quiet soft droplet chime
      this.scheduleToneBurst(ctx, {
        type: 'sine',
        startAt: now,
        startFreq: baseFreq * 0.96 * jitter,
        endFreq: baseFreq * 1.06 * jitter,
        rampDur: 0.032,
        decayDur: 0.056,
        peak: 0.075,
        attackDur: 0.004,
      });

      // Whisper-soft ceramic palette tap
      if (this.noiseBuffer) {
        this.scheduleNoiseBurst(ctx, {
          startAt: now,
          startFreq: 2600 * jitter,
          q: 3.4,
          dur: 0.009,
          peak: 0.025,
          attackDur: 0.0015,
        });
      }
    });
  }

  /**
   * Plays a crisp, tactile paper-rustle and page-flip foley cue when creating a new coloring sheet.
   */
  playPageFlipSound(): void {
    const nowMs = performance.now();
    if (nowMs - this.lastPageFlipSoundAt < 240) return;
    this.lastPageFlipSoundAt = nowMs;

    this.withRunningContext((ctx) => {
      if (!this.warmthFilter || !this.noiseBuffer) return;

      const now = ctx.currentTime;
      const jitter = randRange(0.94, 1.06);
      const speedJitter = randRange(0.94, 1.06);

      // 1. Light corner lift / edge rustle
      this.scheduleNoiseBurst(ctx, {
        startAt: now,
        startFreq: 2050 * jitter,
        endFreq: 3050 * jitter,
        q: 2.3,
        dur: 0.088 * speedJitter,
        peak: 0.078,
        attackDur: 0.018,
        playbackRate: randRange(0.92, 1.08),
      });

      // 2. Full airy page-turn swoosh (warm body + crisp paper surface)
      this.scheduleNoiseBurst(ctx, {
        startAt: now + 0.056 * speedJitter,
        startFreq: 500 * jitter,
        endFreq: 1080 * jitter,
        q: 1.1,
        dur: 0.225 * speedJitter,
        peak: 0.155,
        attackDur: 0.064 * speedJitter,
        playbackRate: randRange(0.84, 0.98),
      });
      this.scheduleNoiseBurst(ctx, {
        startAt: now + 0.072 * speedJitter,
        startFreq: 1680 * jitter,
        endFreq: 2750 * jitter,
        q: 1.7,
        dur: 0.195 * speedJitter,
        peak: 0.098,
        attackDur: 0.052 * speedJitter,
        playbackRate: randRange(0.92, 1.1),
      });

      // 3. Mid-arc paper flex & crinkle flutter
      this.scheduleNoiseBurst(ctx, {
        startAt: now + 0.16 * speedJitter,
        startFreq: 2620 * jitter,
        endFreq: 1680 * jitter,
        q: 2.5,
        dur: 0.082 * speedJitter,
        peak: 0.072,
        attackDur: 0.014,
        playbackRate: randRange(0.95, 1.12),
      });

      // 4. Fresh sheet settling flat on the desk (cushioned low air puff + soft settle)
      this.scheduleNoiseBurst(ctx, {
        startAt: now + 0.268 * speedJitter,
        startFreq: 360 * jitter,
        endFreq: 195 * jitter,
        q: 1.2,
        dur: 0.098 * speedJitter,
        peak: 0.11,
        attackDur: 0.016,
        playbackRate: randRange(0.76, 0.92),
      });
      this.scheduleToneBurst(ctx, {
        type: 'sine',
        startAt: now + 0.276 * speedJitter,
        startFreq: 140 * jitter,
        endFreq: 82 * jitter,
        rampDur: 0.058 * speedJitter,
        decayDur: 0.076 * speedJitter,
        peak: 0.064,
        attackDur: 0.008,
      });
    });
  }

  /**
   * Plays a warm sketchbook-open foley cue (two quick soft page ruffles + cushioned bound-book
   * cover settle) when opening a saved artwork from My Book.
   */
  playBookOpenSound(): void {
    const nowMs = performance.now();
    if (nowMs - this.lastPageFlipSoundAt < 220) return;
    this.lastPageFlipSoundAt = nowMs;

    this.withRunningContext((ctx) => {
      if (!this.warmthFilter || !this.noiseBuffer) return;

      const now = ctx.currentTime;
      const jitter = randRange(0.95, 1.05);
      const speedJitter = randRange(0.95, 1.05);

      // 1. Brief double-leaf book ruffle (thumbing open to a bookmarked page)
      this.scheduleNoiseBurst(ctx, {
        startAt: now,
        startFreq: 1180 * jitter,
        endFreq: 1750 * jitter,
        q: 1.9,
        dur: 0.068 * speedJitter,
        peak: 0.088,
        attackDur: 0.014,
        playbackRate: randRange(0.9, 1.05),
      });
      this.scheduleNoiseBurst(ctx, {
        startAt: now + 0.068 * speedJitter,
        startFreq: 1480 * jitter,
        endFreq: 960 * jitter,
        q: 1.7,
        dur: 0.095 * speedJitter,
        peak: 0.105,
        attackDur: 0.018,
        playbackRate: randRange(0.86, 1.0),
      });

      // 2. Soft bound-book cover & stack settling open on the desk
      this.scheduleNoiseBurst(ctx, {
        startAt: now + 0.15 * speedJitter,
        startFreq: 420 * jitter,
        endFreq: 220 * jitter,
        q: 1.15,
        dur: 0.115 * speedJitter,
        peak: 0.115,
        attackDur: 0.02,
        playbackRate: randRange(0.74, 0.88),
      });
      this.scheduleToneBurst(ctx, {
        type: 'triangle',
        startAt: now + 0.156 * speedJitter,
        startFreq: 118 * jitter,
        endFreq: 68 * jitter,
        rampDur: 0.065 * speedJitter,
        decayDur: 0.092 * speedJitter,
        peak: 0.095,
        attackDur: 0.008,
        lowpassHz: 340,
      });

      // 3. Subtle warm wooden-desk/bookmark harmonic resonance
      this.scheduleToneBurst(ctx, {
        type: 'sine',
        startAt: now + 0.162 * speedJitter,
        startFreq: 310 * jitter,
        endFreq: 370 * jitter,
        rampDur: 0.055 * speedJitter,
        decayDur: 0.095 * speedJitter,
        peak: 0.038,
        attackDur: 0.012,
      });
    });
  }

  private playHistoryStepSound(direction: 'undo' | 'redo'): void {
    const nowMs = performance.now();
    if (nowMs - this.lastHistorySoundAt < 40) return;
    this.lastHistorySoundAt = nowMs;

    this.withRunningContext((ctx) => {
      if (!this.warmthFilter) return;

      const now = ctx.currentTime;
      const jitter = randRange(0.95, 1.05);
      const isUndo = direction === 'undo';

      // 1. Soft tonal step (gentle downward glide for undo, complementary upward lift for redo)
      const osc = ctx.createOscillator();
      osc.type = 'triangle';
      const startFreq = (isUndo ? 420 : 310) * jitter;
      const endFreq = (isUndo ? 280 : 460) * jitter;
      osc.frequency.setValueAtTime(startFreq, now);
      osc.frequency.exponentialRampToValueAtTime(endFreq, now + 0.072);

      const toneFilter = ctx.createBiquadFilter();
      toneFilter.type = 'lowpass';
      toneFilter.frequency.setValueAtTime(1600, now);

      const toneGain = ctx.createGain();
      toneGain.gain.setValueAtTime(0.0001, now);
      toneGain.gain.linearRampToValueAtTime(0.11 * randRange(0.92, 1.08), now + 0.008);
      toneGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.095);

      osc.connect(toneFilter);
      toneFilter.connect(toneGain);
      toneGain.connect(this.warmthFilter);
      osc.start(now);
      osc.stop(now + 0.11);

      // 2. Subtle paper-flick brush transient
      if (this.noiseBuffer) {
        const flick = ctx.createBufferSource();
        flick.buffer = this.noiseBuffer;
        flick.playbackRate.setValueAtTime(randRange(0.92, 1.1), now);

        const flickFilter = ctx.createBiquadFilter();
        flickFilter.type = 'bandpass';
        flickFilter.frequency.setValueAtTime((isUndo ? 1450 : 880) * jitter, now);
        flickFilter.frequency.exponentialRampToValueAtTime((isUndo ? 820 : 1550) * jitter, now + 0.045);
        flickFilter.Q.setValueAtTime(1.8, now);

        const flickGain = ctx.createGain();
        flickGain.gain.setValueAtTime(0.0001, now);
        flickGain.gain.linearRampToValueAtTime(0.065 * randRange(0.9, 1.1), now + 0.006);
        flickGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.052);

        flick.connect(flickFilter);
        flickFilter.connect(flickGain);
        flickGain.connect(this.warmthFilter);

        const offset = Math.random() * Math.max(0.1, this.noiseBuffer.duration - 0.15);
        flick.start(now, offset, 0.065);
      }
    });
  }

  /** Plays a soft downward tonal + paper-flick cue when undoing a step. */
  playUndoSound(): void {
    this.playHistoryStepSound('undo');
  }

  /** Plays a soft upward tonal + paper-flick cue when redoing a step. */
  playRedoSound(): void {
    this.playHistoryStepSound('redo');
  }

  /**
   * Plays a crisp geometric drafting-snap cue when a freehand stroke locks into QuickShape.
   */
  playQuickShapeSnapSound(): void {
    this.withRunningContext((ctx) => {
      if (!this.warmthFilter) return;

      const now = ctx.currentTime;
      const jitter = randRange(0.97, 1.03);

      // 1. Warm harmonic fifth pluck (like a wooden compass or magnetic ruler snapping clean)
      const fundamental = ctx.createOscillator();
      fundamental.type = 'sine';
      fundamental.frequency.setValueAtTime(440 * jitter, now);
      fundamental.frequency.exponentialRampToValueAtTime(660 * jitter, now + 0.048);

      const overtone = ctx.createOscillator();
      overtone.type = 'triangle';
      overtone.frequency.setValueAtTime(880 * jitter, now);
      overtone.frequency.exponentialRampToValueAtTime(1320 * jitter, now + 0.048);

      const toneFilter = ctx.createBiquadFilter();
      toneFilter.type = 'lowpass';
      toneFilter.frequency.setValueAtTime(2400, now);

      const toneGain = ctx.createGain();
      toneGain.gain.setValueAtTime(0.0001, now);
      toneGain.gain.linearRampToValueAtTime(0.14, now + 0.006);
      toneGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.115);

      const overtoneGain = ctx.createGain();
      overtoneGain.gain.setValueAtTime(0.28, now);

      fundamental.connect(toneFilter);
      overtone.connect(overtoneGain);
      overtoneGain.connect(toneFilter);
      toneFilter.connect(toneGain);
      toneGain.connect(this.warmthFilter);

      fundamental.start(now);
      overtone.start(now);
      fundamental.stop(now + 0.125);
      overtone.stop(now + 0.125);

      // 2. Crisp mechanical ruler-click transient
      if (this.noiseBuffer) {
        const click = ctx.createBufferSource();
        click.buffer = this.noiseBuffer;
        click.playbackRate.setValueAtTime(randRange(0.95, 1.08), now);

        const clickFilter = ctx.createBiquadFilter();
        clickFilter.type = 'bandpass';
        clickFilter.frequency.setValueAtTime(2200 * jitter, now);
        clickFilter.Q.setValueAtTime(3.2, now);

        const clickGain = ctx.createGain();
        clickGain.gain.setValueAtTime(0.0001, now);
        clickGain.gain.linearRampToValueAtTime(0.085, now + 0.002);
        clickGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.018);

        click.connect(clickFilter);
        clickFilter.connect(clickGain);
        clickGain.connect(this.warmthFilter);

        const offset = Math.random() * Math.max(0.1, this.noiseBuffer.duration - 0.1);
        click.start(now, offset, 0.025);
      }
    });
  }

  /**
   * Plays a crisp magnetic lock or soft release click when toggling QuickShape Perfect constraints.
   */
  playQuickShapeConstraintSound(locked: boolean): void {
    const nowMs = performance.now();
    if (nowMs - this.lastQuickShapeConstraintAt < 35) return;
    this.lastQuickShapeConstraintAt = nowMs;

    this.withRunningContext((ctx) => {
      if (!this.warmthFilter) return;

      const now = ctx.currentTime;
      const jitter = randRange(0.97, 1.03);

      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime((locked ? 600 : 640) * jitter, now);
      osc.frequency.exponentialRampToValueAtTime((locked ? 900 : 480) * jitter, now + 0.042);

      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.linearRampToValueAtTime(locked ? 0.11 : 0.08, now + 0.005);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + (locked ? 0.068 : 0.056));

      osc.connect(gain);
      gain.connect(this.warmthFilter);
      osc.start(now);
      osc.stop(now + 0.075);

      if (locked && this.noiseBuffer) {
        const click = ctx.createBufferSource();
        click.buffer = this.noiseBuffer;
        const clickFilter = ctx.createBiquadFilter();
        clickFilter.type = 'bandpass';
        clickFilter.frequency.setValueAtTime(2800 * jitter, now);
        clickFilter.Q.setValueAtTime(3.6, now);

        const clickGain = ctx.createGain();
        clickGain.gain.setValueAtTime(0.0001, now);
        clickGain.gain.linearRampToValueAtTime(0.055, now + 0.002);
        clickGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.012);

        click.connect(clickFilter);
        clickFilter.connect(clickGain);
        clickGain.connect(this.warmthFilter);
        const offset = Math.random() * Math.max(0.1, this.noiseBuffer.duration - 0.1);
        click.start(now, offset, 0.018);
      }
    });
  }

  /**
   * Plays a delicate drafting-compass / precision-dial micro-tick while resizing or rotating a
   * snapped QuickShape, replacing freehand paper friction while adjusting geometry.
   */
  playQuickShapeAdjustTick(speedPxPerSec: number, constrained: boolean): void {
    const nowMs = performance.now();
    if (nowMs - this.lastQuickShapeTickAt < 55) return;
    this.lastQuickShapeTickAt = nowMs;

    const acoustic = computeQuickShapeTickAcoustic(speedPxPerSec, constrained);
    this.withRunningContext((ctx) => {
      if (!this.warmthFilter) return;

      const now = ctx.currentTime;
      const jitter = randRange(0.96, 1.04);

      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(acoustic.toneFreq * jitter, now);
      osc.frequency.exponentialRampToValueAtTime(
        acoustic.toneFreq * 0.86 * jitter,
        now + acoustic.durationSec,
      );

      const toneGain = ctx.createGain();
      toneGain.gain.setValueAtTime(0.0001, now);
      toneGain.gain.linearRampToValueAtTime(acoustic.toneGain, now + 0.003);
      toneGain.gain.exponentialRampToValueAtTime(0.0001, now + acoustic.durationSec);

      osc.connect(toneGain);
      toneGain.connect(this.warmthFilter);
      osc.start(now);
      osc.stop(now + acoustic.durationSec + 0.006);

      if (this.noiseBuffer) {
        const tick = ctx.createBufferSource();
        tick.buffer = this.noiseBuffer;
        tick.playbackRate.setValueAtTime(randRange(0.94, 1.08), now);

        const tickFilter = ctx.createBiquadFilter();
        tickFilter.type = 'bandpass';
        tickFilter.frequency.setValueAtTime(acoustic.clickFreq * jitter, now);
        tickFilter.Q.setValueAtTime(3.5, now);

        const tickGain = ctx.createGain();
        tickGain.gain.setValueAtTime(0.0001, now);
        tickGain.gain.linearRampToValueAtTime(acoustic.clickGain, now + 0.0015);
        tickGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.011);

        tick.connect(tickFilter);
        tickFilter.connect(tickGain);
        tickGain.connect(this.warmthFilter);

        const offset = Math.random() * Math.max(0.1, this.noiseBuffer.duration - 0.1);
        tick.start(now, offset, 0.016);
      }
    });
  }

  /**
   * Plays a soft warm paper-settle stamp when lifting to commit a snapped QuickShape.
   */
  playQuickShapeCommitSound(): void {
    this.withRunningContext((ctx) => {
      if (!this.warmthFilter) return;

      const now = ctx.currentTime;
      const jitter = randRange(0.95, 1.05);

      const osc = ctx.createOscillator();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(245 * jitter, now);
      osc.frequency.exponentialRampToValueAtTime(145 * jitter, now + 0.048);

      const filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.setValueAtTime(900, now);

      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.linearRampToValueAtTime(0.1, now + 0.006);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.062);

      osc.connect(filter);
      filter.connect(gain);
      gain.connect(this.warmthFilter);
      osc.start(now);
      osc.stop(now + 0.07);

      if (this.noiseBuffer) {
        const settle = ctx.createBufferSource();
        settle.buffer = this.noiseBuffer;
        settle.playbackRate.setValueAtTime(randRange(0.92, 1.08), now);

        const settleFilter = ctx.createBiquadFilter();
        settleFilter.type = 'bandpass';
        settleFilter.frequency.setValueAtTime(980 * jitter, now);
        settleFilter.Q.setValueAtTime(1.5, now);

        const settleGain = ctx.createGain();
        settleGain.gain.setValueAtTime(0.0001, now);
        settleGain.gain.linearRampToValueAtTime(0.052, now + 0.005);
        settleGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.038);

        settle.connect(settleFilter);
        settleFilter.connect(settleGain);
        settleGain.connect(this.warmthFilter);

        const offset = Math.random() * Math.max(0.1, this.noiseBuffer.duration - 0.1);
        settle.start(now, offset, 0.045);
      }
    });
  }
}

export const instrumentSound = new InstrumentSoundEngine();
