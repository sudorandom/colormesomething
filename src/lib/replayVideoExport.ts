import type { DrawingOperation } from '../gen/coloring/v1/artwork_pb';
import { ArtworkEngine } from './artworkEngine';
import { AnimatedGifEncoder, buildAdaptiveGifPalette } from './gifEncoder';
import { translate } from './i18n';
import { getAdjustedTraceGuideCanvas, type PreparedLineArt } from './lineArt';

export type ReplayExportFormat = 'video' | 'gif';

export interface ReplayVideoCodecSpec {
  mimeType: string;
  extension: 'mp4' | 'webm';
  label: 'MP4' | 'WebM';
}

export interface ReplayExportFramePlan {
  step: number;
  holdMs: number;
}

export interface ReplayExportResult {
  blob: Blob;
  extension: 'mp4' | 'webm' | 'gif';
  mimeType: string;
  width: number;
  height: number;
  frameCount: number;
}

export interface ReplayExportOptions {
  lineArt: PreparedLineArt;
  operations: readonly DrawingOperation[];
  total: number;
  format: ReplayExportFormat;
  traceMode: boolean;
  guideOpacity: number;
  guideStrokeDelta: number;
  /** Optional active engine carrying precomputed `replayKeyframes` to avoid re-rendering heavy steps */
  sourceEngine?: ArtworkEngine | null;
  signal?: AbortSignal;
  onProgress?: (completed: number, totalFrames: number) => void;
}

const VIDEO_MIME_CANDIDATES: ReadonlyArray<ReplayVideoCodecSpec> = [
  { mimeType: 'video/mp4;codecs=avc1.42E01E', extension: 'mp4', label: 'MP4' },
  { mimeType: 'video/mp4;codecs=avc1', extension: 'mp4', label: 'MP4' },
  { mimeType: 'video/mp4', extension: 'mp4', label: 'MP4' },
  { mimeType: 'video/webm;codecs=vp9', extension: 'webm', label: 'WebM' },
  { mimeType: 'video/webm;codecs=vp8', extension: 'webm', label: 'WebM' },
  { mimeType: 'video/webm', extension: 'webm', label: 'WebM' },
];

const VIDEO_MAX_DIM = 1080;
const VIDEO_FPS = 30;
const VIDEO_BITRATE_BPS = 3_500_000;
const GIF_MAX_DIM = 480;
const GIF_MAX_ANIMATION_FRAMES = 48;

/**
 * Detects the best browser-supported MediaRecorder video codec (preferring H.264 MP4 for
 * Apple Photos / iMessage / universal playback, with VP9/VP8 WebM fallback).
 */
export function detectSupportedReplayVideoSpec(): ReplayVideoCodecSpec | null {
  if (typeof MediaRecorder === 'undefined' || typeof document === 'undefined') {
    return null;
  }
  const probe = document.createElement('canvas');
  if (typeof probe.captureStream !== 'function') {
    return null;
  }
  if (typeof MediaRecorder.isTypeSupported !== 'function') {
    return { mimeType: 'video/webm', extension: 'webm', label: 'WebM' };
  }
  for (const candidate of VIDEO_MIME_CANDIDATES) {
    try {
      if (MediaRecorder.isTypeSupported(candidate.mimeType)) {
        return candidate;
      }
    } catch {
      // Ignore malformed MIME probes on older engines
    }
  }
  return null;
}

/**
 * Computes proportional export dimensions bounded by `maxDim`, rounded to even integers
 * (required by H.264 / VP9 video encoders).
 */
export function computeReplayExportDimensions(
  srcWidth: number,
  srcHeight: number,
  maxDim: number,
): { width: number; height: number } {
  const safeW = Math.max(2, Math.floor(srcWidth));
  const safeH = Math.max(2, Math.floor(srcHeight));
  const scale = Math.min(1, maxDim / Math.max(safeW, safeH));
  const rawW = Math.max(2, Math.round(safeW * scale));
  const rawH = Math.max(2, Math.round(safeH * scale));
  return {
    width: rawW - (rawW & 1) || 2,
    height: rawH - (rawH & 1) || 2,
  };
}

/**
 * Builds a punchy timelapse frame schedule from step `0` to `total`:
 * - Brief starting beat on the blank/outline sheet (`350ms` video / `400ms` GIF).
 * - Smooth progression through `1..total` scaled to op count (short drawings ~3-5s,
 *   1,000+ op drawings ~9-10s video or ~6s compact GIF).
 * - 1.5s hold on the completed artwork at the end.
 */
export function buildReplayExportSchedule(
  total: number,
  format: ReplayExportFormat,
): ReplayExportFramePlan[] {
  const clampedTotal = Math.max(0, Math.floor(total));
  if (clampedTotal === 0) {
    return [{ step: 0, holdMs: 1000 }];
  }

  if (format === 'gif') {
    const animFrames = Math.min(clampedTotal, GIF_MAX_ANIMATION_FRAMES);
    const targetAnimMs =
      clampedTotal <= 12
        ? Math.max(2200, clampedTotal * 280)
        : clampedTotal <= 80
          ? 4500
          : 5500;
    const perFrameMs = Math.max(70, Math.round(targetAnimMs / animFrames));
    const plan: ReplayExportFramePlan[] = [{ step: 0, holdMs: 400 }];
    let lastStep = 0;
    for (let i = 1; i <= animFrames; i++) {
      const step = Math.max(1, Math.min(clampedTotal, Math.round((i / animFrames) * clampedTotal)));
      if (step <= lastStep) continue;
      lastStep = step;
      plan.push({
        step,
        holdMs: step === clampedTotal ? 1600 : perFrameMs,
      });
    }
    if (plan[plan.length - 1].step !== clampedTotal) {
      plan.push({ step: clampedTotal, holdMs: 1600 });
    }
    return plan;
  }

  // Video (30fps): smooth timelapse capped at ~10s + 1.5s end hold
  const targetAnimMs =
    clampedTotal <= 12
      ? Math.max(2400, clampedTotal * 350)
      : clampedTotal <= 120
        ? 4500 + Math.round(((clampedTotal - 12) / 108) * 3000)
        : Math.min(10000, 7500 + Math.round(((clampedTotal - 120) / 880) * 2500));
  const maxVideoSteps = Math.max(1, Math.round((targetAnimMs / 1000) * VIDEO_FPS));
  const stepCount = Math.min(clampedTotal, maxVideoSteps);
  const perStepMs = Math.max(Math.round(1000 / VIDEO_FPS), Math.round(targetAnimMs / stepCount));

  const plan: ReplayExportFramePlan[] = [{ step: 0, holdMs: 350 }];
  let lastStep = 0;
  for (let i = 1; i <= stepCount; i++) {
    const step = Math.max(1, Math.min(clampedTotal, Math.round((i / stepCount) * clampedTotal)));
    if (step <= lastStep) continue;
    lastStep = step;
    plan.push({
      step,
      holdMs: step === clampedTotal ? 1500 : perStepMs,
    });
  }
  if (plan[plan.length - 1].step !== clampedTotal) {
    plan.push({ step: clampedTotal, holdMs: 1500 });
  }
  return plan;
}

function compositeLayerToExportCanvas(
  exportCtx: CanvasRenderingContext2D,
  width: number,
  height: number,
  lineArt: PreparedLineArt,
  paintSource: CanvasImageSource | null,
  overSource: CanvasImageSource | null,
  traceMode: boolean,
  guideOpacity: number,
  guideCanvas: HTMLCanvasElement | null,
): void {
  exportCtx.save();
  exportCtx.globalCompositeOperation = 'source-over';
  exportCtx.globalAlpha = 1;
  exportCtx.fillStyle = '#FFFFFF';
  exportCtx.fillRect(0, 0, width, height);

  if (traceMode && guideOpacity > 0.005 && guideCanvas) {
    exportCtx.save();
    exportCtx.globalAlpha = guideOpacity;
    exportCtx.drawImage(guideCanvas, 0, 0, width, height);
    exportCtx.restore();
  }

  if (paintSource) {
    exportCtx.drawImage(paintSource, 0, 0, width, height);
  }

  if (!traceMode) {
    exportCtx.drawImage(lineArt.lineOverlayCanvas, 0, 0, width, height);
  }

  if (overSource) {
    exportCtx.drawImage(overSource, 0, 0, width, height);
  }

  exportCtx.restore();
}

function sleepAbortable(ms: number, signal?: AbortSignal): Promise<boolean> {
  if (signal?.aborted) return Promise.resolve(false);
  return new Promise((resolve) => {
    const onAbort = () => {
      globalThis.clearTimeout(timer);
      resolve(false);
    };
    const timer = globalThis.setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve(true);
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function yieldFrame(): Promise<void> {
  return new Promise((resolve) => {
    globalThis.setTimeout(resolve, 0);
  });
}

/**
 * Advances a dedicated export `ArtworkEngine` to `targetStep`, reusing any closer precomputed
 * keyframe from `sourceEngine` when available so mega-strokes never re-render from scratch.
 */
function advanceExportEngineToStep(
  exportEngine: ArtworkEngine,
  sourceEngine: ArtworkEngine | null | undefined,
  operations: readonly DrawingOperation[],
  targetStep: number,
): { paint: HTMLCanvasElement | null; over: HTMLCanvasElement | null } {
  if (targetStep <= 0) {
    return { paint: null, over: null };
  }

  // Exact keyframe hit on sourceEngine -> zero work!
  const bestKey = sourceEngine?.findBestReplayKeyframe(targetStep) ?? null;
  if (bestKey && bestKey.step === targetStep) {
    return { paint: bestKey.paint, over: bestKey.over };
  }

  // If sourceEngine has a closer keyframe ahead of exportEngine's current progress, jump to it
  if (bestKey && bestKey.step > exportEngine.renderedCount) {
    exportEngine.hydrateFromPaintSnapshot(bestKey.paint, bestKey.step, operations, bestKey.over);
  }

  while (exportEngine.renderedCount < targetStep) {
    const op = operations[exportEngine.renderedCount];
    if (!op) break;
    exportEngine.applyReplayStep(op);
  }

  return {
    paint: exportEngine.paintCanvas,
    over: exportEngine.hasOverPaint ? exportEngine.overPaintCanvas : null,
  };
}

/**
 * Exports a drawing's replay history (`0..total`) as either a hardware-encoded MP4/WebM video
 * or a compact dirty-rect animated GIF. Runs against an isolated offscreen canvas and reuses
 * any precomputed `replayKeyframes` on `sourceEngine` without mutating visible canvas state.
 */
export async function exportReplayMedia(
  options: ReplayExportOptions,
): Promise<ReplayExportResult | null> {
  const {
    lineArt,
    operations,
    total,
    format,
    traceMode,
    guideOpacity,
    guideStrokeDelta,
    sourceEngine,
    signal,
    onProgress,
  } = options;
  const clampedTotal = Math.max(0, Math.min(total, operations.length));
  if (clampedTotal === 0 || signal?.aborted) return null;

  const schedule = buildReplayExportSchedule(clampedTotal, format);
  const guideCanvas = traceMode ? getAdjustedTraceGuideCanvas(lineArt, guideStrokeDelta) : null;
  const exportEngine = new ArtworkEngine(lineArt);

  const exportCanvas = document.createElement('canvas');
  const dims = computeReplayExportDimensions(
    lineArt.width,
    lineArt.height,
    format === 'gif' ? GIF_MAX_DIM : VIDEO_MAX_DIM,
  );
  exportCanvas.width = dims.width;
  exportCanvas.height = dims.height;
  const exportCtx = exportCanvas.getContext(
    '2d',
    format === 'gif' ? { willReadFrequently: true } : undefined,
  );
  if (!exportCtx) {
    exportEngine.dispose();
    exportCanvas.width = 0;
    exportCanvas.height = 0;
    throw new Error(translate('importStudio.errorVideoInit'));
  }

  const cleanup = () => {
    exportEngine.dispose();
    exportCanvas.width = 0;
    exportCanvas.height = 0;
  };

  try {
    if (format === 'gif') {
      // Sample final composited frame first to tailor the 256-color palette to the finished artwork
      const finalLayers = advanceExportEngineToStep(
        exportEngine,
        sourceEngine,
        operations,
        clampedTotal,
      );
      if (signal?.aborted) return null;
      compositeLayerToExportCanvas(
        exportCtx,
        dims.width,
        dims.height,
        lineArt,
        finalLayers.paint,
        finalLayers.over,
        traceMode,
        guideOpacity,
        guideCanvas,
      );
      const finalSample = exportCtx.getImageData(0, 0, dims.width, dims.height).data;
      const palette = buildAdaptiveGifPalette(finalSample);
      const encoder = new AnimatedGifEncoder(dims.width, dims.height, palette);

      // Reset exportEngine cleanly to walk forward from step 0 -> clampedTotal
      exportEngine.clear();

      for (let i = 0; i < schedule.length; i++) {
        if (signal?.aborted) return null;
        const entry = schedule[i];
        const layers = advanceExportEngineToStep(
          exportEngine,
          sourceEngine,
          operations,
          entry.step,
        );
        compositeLayerToExportCanvas(
          exportCtx,
          dims.width,
          dims.height,
          lineArt,
          layers.paint,
          layers.over,
          traceMode,
          guideOpacity,
          guideCanvas,
        );
        const rgba = exportCtx.getImageData(0, 0, dims.width, dims.height).data;
        encoder.addFrame(rgba, entry.holdMs);
        onProgress?.(i + 1, schedule.length);
        // Yield periodically so Cancel and progress UI stay fluid
        if (i % 2 === 1) {
          await yieldFrame();
        }
      }

      if (signal?.aborted) return null;
      const gifBytes = encoder.finish();
      return {
        blob: new Blob([gifBytes], { type: 'image/gif' }),
        extension: 'gif',
        mimeType: 'image/gif',
        width: dims.width,
        height: dims.height,
        frameCount: schedule.length,
      };
    }

    // Video export via MediaRecorder + captureStream
    const codec = detectSupportedReplayVideoSpec();
    if (!codec) {
      throw new Error(translate('importStudio.errorVideoUnsupported'));
    }

    // Paint initial frame (step 0) before opening MediaRecorder so frame 0 is never black/blank
    compositeLayerToExportCanvas(
      exportCtx,
      dims.width,
      dims.height,
      lineArt,
      null,
      null,
      traceMode,
      guideOpacity,
      guideCanvas,
    );

    const stream = exportCanvas.captureStream(VIDEO_FPS);
    const videoTrack = stream.getVideoTracks()[0] as
      | (MediaStreamTrack & { requestFrame?: () => void })
      | undefined;

    const chunks: Blob[] = [];
    let recorder: MediaRecorder;
    try {
      recorder = new MediaRecorder(stream, {
        mimeType: codec.mimeType,
        videoBitsPerSecond: VIDEO_BITRATE_BPS,
      });
    } catch {
      recorder = new MediaRecorder(stream);
    }

    const loopAbort = new AbortController();
    const onExternalAbort = () => loopAbort.abort();
    if (signal) {
      if (signal.aborted) {
        loopAbort.abort();
      } else {
        signal.addEventListener('abort', onExternalAbort, { once: true });
      }
    }

    let encoderError: Error | null = null;
    const stoppedPromise = new Promise<Blob>((resolve, reject) => {
      recorder.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) {
          chunks.push(e.data);
        }
      };
      recorder.onerror = () => {
        encoderError = new Error('Video encoder failed');
        loopAbort.abort();
        reject(encoderError);
      };
      recorder.onstop = () => {
        const effectiveMime = recorder.mimeType || codec.mimeType;
        resolve(new Blob(chunks, { type: effectiveMime }));
      };
    });
    // Prevent unhandled promise rejection if MediaRecorder errors mid-sleep before we await stoppedPromise
    stoppedPromise.catch(() => {});

    const stopStreamTracks = () => {
      signal?.removeEventListener('abort', onExternalAbort);
      for (const track of stream.getTracks()) {
        track.stop();
      }
    };

    try {
      recorder.start(250);
      videoTrack?.requestFrame?.();
      onProgress?.(0, schedule.length);

      for (let i = 0; i < schedule.length; i++) {
        if (encoderError) throw encoderError;
        if (signal?.aborted) {
          if (recorder.state !== 'inactive') recorder.stop();
          await stoppedPromise.catch(() => {});
          return null;
        }
        const entry = schedule[i];
        if (i > 0) {
          // Pause recording while rendering non-cached steps so heavy strokes never create freezes
          const isExactKeyframe = Boolean(
            sourceEngine?.hasReplayKeyframe(entry.step),
          );
          const pausedForRender =
            !isExactKeyframe && recorder.state === 'recording' && typeof recorder.pause === 'function';
          if (pausedForRender) {
            try {
              recorder.pause();
            } catch {
              // Ignore browsers without MediaRecorder.pause support
            }
          }

          const layers = advanceExportEngineToStep(
            exportEngine,
            sourceEngine,
            operations,
            entry.step,
          );
          compositeLayerToExportCanvas(
            exportCtx,
            dims.width,
            dims.height,
            lineArt,
            layers.paint,
            layers.over,
            traceMode,
            guideOpacity,
            guideCanvas,
          );

          if (pausedForRender && recorder.state === 'paused') {
            try {
              recorder.resume();
            } catch {
              // Ignore resume errors
            }
          }
          videoTrack?.requestFrame?.();
        }

        onProgress?.(i + 1, schedule.length);
        const keptGoing = await sleepAbortable(entry.holdMs, loopAbort.signal);
        if (encoderError) throw encoderError;
        if (!keptGoing) {
          if (recorder.state !== 'inactive') recorder.stop();
          await stoppedPromise.catch(() => {});
          return null;
        }
      }

      if (encoderError) throw encoderError;
      if (recorder.state !== 'inactive') {
        recorder.stop();
      }
      const blob = await stoppedPromise;
      const outMime = (blob.type || codec.mimeType).toLowerCase();
      const outExt: 'mp4' | 'webm' = outMime.includes('mp4') ? 'mp4' : 'webm';
      return {
        blob,
        extension: outExt,
        mimeType: blob.type || codec.mimeType,
        width: dims.width,
        height: dims.height,
        frameCount: schedule.length,
      };
    } finally {
      stopStreamTracks();
    }
  } finally {
    cleanup();
  }
}
