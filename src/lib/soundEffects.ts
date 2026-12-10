import { StrokeTool } from '../gen/coloring/v1/artwork_pb';

export const SOUND_STORAGE_KEY = 'cms.soundEffects.v1';

export type SoundInstrumentId = 'fill' | 'pencil' | 'pen' | 'marker' | 'crayon' | 'eraser';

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

const MASTER_GAIN_LEVEL = 0.22;
/** Global linear gain reduction applied to all freehand brush stroke & touchdown sounds. */
export const BRUSH_VOLUME_SCALE = 0.42;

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
  switch (tool) {
    case StrokeTool.PENCIL:
      return 'pencil';
    case StrokeTool.PEN:
      return 'pen';
    case StrokeTool.MARKER:
      return 'marker';
    case StrokeTool.CRAYON:
      return 'crayon';
    case StrokeTool.ERASER:
      return 'eraser';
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
}

/**
 * Procedural Web Audio Foley synthesizer for Color Me Something.
 * Generates organic, velocity-responsive paper-and-instrument acoustics with zero external audio files.
 */
class InstrumentSoundEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private warmthFilter: BiquadFilterNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private grainModBuffer: AudioBuffer | null = null;
  private activeVoice: ActiveStrokeVoice | null = null;
  private enabled: boolean = readSoundPreference();
  private lastSelectSoundAt = 0;
  private lastHistorySoundAt = 0;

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

  private ensureContext(): AudioContext | null {
    if (!this.enabled) return null;
    if (typeof window === 'undefined') return null;

    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return null;

    if (!this.ctx || this.ctx.state === 'closed') {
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

        this.ctx = ctx;
        this.warmthFilter = warmth;
        this.masterGain = master;
        // Build compact procedural buffers synchronously (<1ms) so the very first gesture
        // unlocks Web Audio and plays immediately on Safari, Chrome, and Firefox.
        this.noiseBuffer = this.buildPaperNoiseBuffer(ctx);
        this.grainModBuffer = this.buildOrganicGrainModBuffer(ctx);
      } catch {
        return null;
      }
    }

    if (this.ctx.state !== 'running') {
      void this.ctx.resume().catch(() => {
        // Autoplay policies may still block until next gesture
      });
    }

    return this.ctx;
  }

  /**
   * Executes a one-shot audio cue immediately when the AudioContext is running,
   * or right after `resume()` resolves so the first click on web is never silently dropped.
   */
  private withRunningContext(play: (ctx: AudioContext) => void): void {
    const ctx = this.ensureContext();
    if (!ctx || !this.warmthFilter) return;
    if (ctx.state === 'running') {
      play(ctx);
      return;
    }
    void ctx
      .resume()
      .then(() => {
        if (!this.enabled || this.ctx !== ctx || !this.warmthFilter || ctx.state !== 'running') {
          return;
        }
        play(ctx);
      })
      .catch(() => {
        // Ignore browser autoplay rejection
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
   */
  endStroke(): void {
    const voice = this.activeVoice;
    if (!voice) return;
    this.activeVoice = null;

    if (voice.stopTimer !== null) {
      clearTimeout(voice.stopTimer);
      voice.stopTimer = null;
    }

    const ctx = this.ctx;
    if (!ctx) return;

    const now = ctx.currentTime;
    try {
      voice.primaryGain.gain.cancelScheduledValues(now);
      voice.secondaryGain.gain.cancelScheduledValues(now);
      voice.primaryGain.gain.setTargetAtTime(0, now, 0.018);
      voice.secondaryGain.gain.setTargetAtTime(0, now, 0.018);

      const cleanupDelayMs = 95;
      setTimeout(() => {
        try {
          voice.source.stop();
          voice.grainSource.stop();
          voice.source.disconnect();
          voice.grainSource.disconnect();
          voice.voiceGain.disconnect();
        } catch {
          // already stopped
        }
      }, cleanupDelayMs);
    } catch {
      // ignore teardown errors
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

  /**
   * Plays a soft tactile pickup cue with subtle natural pitch/timbre jitter when switching tools.
   */
  playToolSelectSound(instrument: SoundInstrumentId): void {
    const nowMs = performance.now();
    if (nowMs - this.lastSelectSoundAt < 70) return;
    this.lastSelectSoundAt = nowMs;

    this.withRunningContext((ctx) => {
      if (!this.warmthFilter || !this.noiseBuffer) return;

      const now = ctx.currentTime;
      const jitter = randRange(0.9, 1.11);

      if (instrument === 'fill') {
        const osc = ctx.createOscillator();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(410 * jitter, now);
        osc.frequency.exponentialRampToValueAtTime(590 * jitter, now + 0.045);
        const gain = ctx.createGain();
        gain.gain.setValueAtTime(0.0001, now);
        gain.gain.linearRampToValueAtTime(0.11, now + 0.006);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.068);
        osc.connect(gain);
        gain.connect(this.warmthFilter);
        osc.start(now);
        osc.stop(now + 0.08);
        return;
      }

      const src = ctx.createBufferSource();
      src.buffer = this.noiseBuffer;
      src.playbackRate.setValueAtTime(randRange(0.9, 1.12), now);
      const filter = ctx.createBiquadFilter();
      filter.type = 'bandpass';
      const gain = ctx.createGain();

      const cfg: Record<
        Exclude<SoundInstrumentId, 'fill'>,
        { freq: number; q: number; dur: number; peak: number }
      > = {
        pencil: { freq: 2400, q: 2.9, dur: 0.024, peak: 0.12 },
        pen: { freq: 1800, q: 2.3, dur: 0.02, peak: 0.06 },
        marker: { freq: 1450, q: 2.3, dur: 0.03, peak: 0.13 },
        crayon: { freq: 680, q: 1.9, dur: 0.032, peak: 0.08 },
        eraser: { freq: 420, q: 1.7, dur: 0.034, peak: 0.13 },
      };

      const { freq, q, dur, peak } = cfg[instrument];
      filter.frequency.setValueAtTime(freq * jitter, now);
      filter.Q.setValueAtTime(q * randRange(0.9, 1.12), now);

      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.linearRampToValueAtTime(peak * randRange(0.9, 1.1), now + 0.004);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + dur);

      src.connect(filter);
      filter.connect(gain);
      gain.connect(this.warmthFilter);
      const offset = Math.random() * Math.max(0.1, this.noiseBuffer.duration - 0.1);
      src.start(now, offset, dur + 0.015);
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
}

export const instrumentSound = new InstrumentSoundEngine();
