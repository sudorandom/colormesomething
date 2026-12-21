import {
  StrokeTool,
  type DrawingOperation,
  type StrokeOperation,
} from '../gen/coloring/v1/artwork_pb';
import { ArtworkEngine } from './artworkEngine';
import { computeArtworkFillRegion } from './artworkOpPrimitives';
import { getBrushRuntimeSpec } from './brushes/runtimeRegistry';
import { normalizeHex } from './color';
import { clampOpOpacity, MIN_SOURCE_OVER_FILL_OPACITY } from './floodFill';
import type { PreparedLineArt } from './lineArt';
import {
  buildContourSvgElement,
  isNonEmptySheetLayer,
  renderSheetLayerToSvg,
} from './sheetLayer';
import {
  advanceInkSpeed,
  computeInkSpeedScale,
  INK_DEFAULT_SPEED,
} from './strokeRenderer';
import {
  vectorizeBinaryMaskToPathD,
  vectorizeInkFieldToPathD,
} from './vectorizeLineArt';

function fmt(n: number): string {
  const r = Math.round(n * 100) / 100;
  return Object.is(r, -0) ? '0' : String(r);
}

function fmtOpacityAttr(attrName: 'fill-opacity' | 'stroke-opacity', opacity: number): string {
  const clamped = Math.max(0.05, Math.min(1, Number.isFinite(opacity) ? opacity : 1));
  if (clamped >= 0.995) return '';
  return ` ${attrName}="${fmt(clamped)}"`;
}

function strokeRadiusPx(
  baseDiameterPx: number,
  pressure: number,
  tilt: number,
  tool: StrokeTool,
  inkSpeed: number,
): number {
  const p = Number.isFinite(pressure) ? Math.max(0.08, Math.min(1, pressure)) : 0.65;
  const t = Number.isFinite(tilt) ? Math.max(0, Math.min(1, tilt)) : 0;
  if (tool === StrokeTool.CRAYON) {
    return Math.max(2, (baseDiameterPx * (0.55 + p * 0.55 + t * 0.75)) / 2);
  }
  if (tool === StrokeTool.PENCIL) {
    return Math.max(1.1, (baseDiameterPx * (0.24 + p * 0.44 + t * 1.15)) / 2);
  }
  if (tool === StrokeTool.PEN) {
    const speedScale = computeInkSpeedScale(inkSpeed);
    return Math.max(0.75, (baseDiameterPx * (0.18 + p * 0.48 + t * 0.14) * speedScale) / 2);
  }
  if (tool === StrokeTool.ERASER) {
    return Math.max(3, (baseDiameterPx * (0.7 + p * 0.45)) / 2);
  }
  if (tool === StrokeTool.MARKER || tool === StrokeTool.UNSPECIFIED) {
    return Math.max(2, (baseDiameterPx * (0.72 + p * 0.3)) / 2);
  }
  const spec = getBrushRuntimeSpec(tool);
  return Math.max(1.2, spec.getPreviewDiameterPx(baseDiameterPx / 1000, 1000, p, t) / 2);
}

/**
 * Converts a single `StrokeOperation` into a clean, metadata-free SVG element (`<circle>` or `<path>`).
 * Uniform-width strokes emit compact quadratic Bezier stroked paths; expressive variable-width
 * strokes (calligraphic Ink Pen, pressure-varied Pencil/Crayon) emit filled vector ribbons.
 */
export function buildStrokeSvgElement(
  stroke: StrokeOperation,
  width: number,
  height: number,
): string | null {
  const rawPts = stroke.points;
  if (!rawPts || rawPts.length === 0) return null;
  if (stroke.tool === StrokeTool.SMUDGE) return null;

  const isEraser = stroke.tool === StrokeTool.ERASER;
  const color = isEraser ? '#FFFFFF' : normalizeHex(stroke.color || '#1C1C1E');
  const opacity = Math.max(0.05, Math.min(1, stroke.opacity || 1));
  const baseDiameterPx = Math.max(2, (stroke.size || 0.025) * width);

  // Deduplicate near-coincident points and compute per-point radii
  const samples: Array<{ x: number; y: number; r: number }> = [];
  let inkSpeed = INK_DEFAULT_SPEED;

  for (let i = 0; i < rawPts.length; i++) {
    const pt = rawPts[i];
    if (i > 0 && stroke.tool === StrokeTool.PEN) {
      inkSpeed = advanceInkSpeed(inkSpeed, rawPts[i - 1], pt);
    }
    const x = pt.x * width;
    const y = pt.y * height;
    const r = strokeRadiusPx(baseDiameterPx, pt.pressure, pt.tilt, stroke.tool, inkSpeed);
    const prev = samples[samples.length - 1];
    if (prev && Math.hypot(x - prev.x, y - prev.y) < 0.75 && i < rawPts.length - 1) {
      continue;
    }
    samples.push({ x, y, r });
  }

  if (samples.length === 0) return null;
  if (samples.length === 1) {
    const p = samples[0];
    return `<circle cx="${fmt(p.x)}" cy="${fmt(p.y)}" r="${fmt(p.r)}" fill="${color}"${fmtOpacityAttr('fill-opacity', opacity)} />`;
  }

  let minR = Infinity;
  let maxR = 0;
  let sumR = 0;
  for (const s of samples) {
    if (s.r < minR) minR = s.r;
    if (s.r > maxR) maxR = s.r;
    sumR += s.r;
  }
  const avgR = sumR / samples.length;
  const widthVariation = minR > 0 ? (maxR - minR) / minR : 0;

  // Compact smooth stroked Bezier path when stroke width is steady
  if (isEraser || stroke.tool === StrokeTool.MARKER || widthVariation < 0.18) {
    const parts: string[] = [`M${fmt(samples[0].x)} ${fmt(samples[0].y)}`];
    if (samples.length === 2) {
      parts.push(`L${fmt(samples[1].x)} ${fmt(samples[1].y)}`);
    } else {
      for (let i = 1; i < samples.length - 1; i++) {
        const curr = samples[i];
        const next = samples[i + 1];
        const mx = (curr.x + next.x) * 0.5;
        const my = (curr.y + next.y) * 0.5;
        parts.push(`Q${fmt(curr.x)} ${fmt(curr.y)} ${fmt(mx)} ${fmt(my)}`);
      }
      const last = samples[samples.length - 1];
      parts.push(`L${fmt(last.x)} ${fmt(last.y)}`);
    }
    return (
      `<path d="${parts.join(' ')}" fill="none" stroke="${color}" ` +
      `stroke-width="${fmt(avgR * 2)}" stroke-linecap="round" stroke-linejoin="round"` +
      `${fmtOpacityAttr('stroke-opacity', opacity)} />`
    );
  }

  // Variable-width closed contour ribbon with smooth rounded caps
  const left: Array<{ x: number; y: number }> = [];
  const right: Array<{ x: number; y: number }> = [];
  let lastNx = 0;
  let lastNy = -1;

  for (let i = 0; i < samples.length; i++) {
    const prev = samples[Math.max(0, i - 1)];
    const next = samples[Math.min(samples.length - 1, i + 1)];
    const dx = next.x - prev.x;
    const dy = next.y - prev.y;
    const len = Math.hypot(dx, dy);
    if (len > 1e-4) {
      lastNx = -dy / len;
      lastNy = dx / len;
    }
    const s = samples[i];
    left.push({ x: s.x + lastNx * s.r, y: s.y + lastNy * s.r });
    right.push({ x: s.x - lastNx * s.r, y: s.y - lastNy * s.r });
  }

  const first = samples[0];
  const last = samples[samples.length - 1];
  const parts: string[] = [`M${fmt(left[0].x)} ${fmt(left[0].y)}`];

  for (let i = 1; i < left.length - 1; i++) {
    const mx = (left[i].x + left[i + 1].x) * 0.5;
    const my = (left[i].y + left[i + 1].y) * 0.5;
    parts.push(`Q${fmt(left[i].x)} ${fmt(left[i].y)} ${fmt(mx)} ${fmt(my)}`);
  }
  const endL = left[left.length - 1];
  const endR = right[right.length - 1];
  parts.push(`L${fmt(endL.x)} ${fmt(endL.y)}`);
  parts.push(`A${fmt(last.r)} ${fmt(last.r)} 0 0 1 ${fmt(endR.x)} ${fmt(endR.y)}`);

  for (let i = right.length - 2; i > 0; i--) {
    const mx = (right[i].x + right[i - 1].x) * 0.5;
    const my = (right[i].y + right[i - 1].y) * 0.5;
    parts.push(`Q${fmt(right[i].x)} ${fmt(right[i].y)} ${fmt(mx)} ${fmt(my)}`);
  }
  parts.push(`L${fmt(right[0].x)} ${fmt(right[0].y)}`);
  parts.push(`A${fmt(first.r)} ${fmt(first.r)} 0 0 1 ${fmt(left[0].x)} ${fmt(left[0].y)}`);
  parts.push('Z');

  return `<path d="${parts.join(' ')}" fill="${color}"${fmtOpacityAttr('fill-opacity', opacity)} />`;
}

function vectorizeLineOverlayToPathElement(
  lineOverlayCanvas: HTMLCanvasElement,
  width: number,
  height: number,
): string {
  const lineCtx = lineOverlayCanvas.getContext('2d', { willReadFrequently: true });
  if (!lineCtx) return '';
  const rgba = lineCtx.getImageData(0, 0, width, height).data;
  const inkField = new Float32Array(width * height);
  let hasInk = false;
  for (let p = 0; p < inkField.length; p++) {
    const a = rgba[p * 4 + 3];
    if (a > 0) {
      inkField[p] = a / 255;
      hasInk = true;
    }
  }
  if (!hasInk) return '';
  const outlineD = vectorizeInkFieldToPathD(inkField, width, height, {
    blurPasses: 1,
    isoLevel: 0.45,
    simplifyEpsilon: 0.55,
    fairingPasses: 2,
    minAreaPx: 1.5,
  });
  return outlineD ? `<path fill="#18181B" fill-rule="evenodd" d="${outlineD}" />` : '';
}

/**
 * Exports a coloring sheet's color-stripped, processed black line art as a clean,
 * scalable, metadata-free SVG vector document.
 */
export function exportLineArtToSvg(lineArt: PreparedLineArt): string {
  if (isNonEmptySheetLayer(lineArt.baseSheet)) {
    return renderSheetLayerToSvg(lineArt.baseSheet, {
      includeWhiteBackground: true,
      buildStrokeSvg: buildStrokeSvgElement,
    });
  }
  const { width, height, lineOverlayCanvas } = lineArt;
  const outlineElement = vectorizeLineOverlayToPathElement(lineOverlayCanvas, width, height);
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">` +
    `<rect width="${width}" height="${height}" fill="#FFFFFF" />` +
    outlineElement +
    `</svg>`
  );
}

/**
 * Exports a coloring or traced artwork as a clean, scalable, metadata-free SVG document.
 * Replays fill regions and strokes into crisp vector `<path>` layers, followed by the
 * vectorized black sheet outlines on top when in Color mode.
 */
export function exportArtworkToSvg(
  lineArt: PreparedLineArt,
  operations: readonly DrawingOperation[],
  cursor: number,
  options?: { traceMode?: boolean },
): string {
  const { width, height, boundaryMask, lineOverlayCanvas } = lineArt;
  const traceMode = options?.traceMode ?? false;
  const target = Math.max(0, Math.min(cursor, operations.length));

  const engine = new ArtworkEngine(lineArt);
  const paintElements: string[] = [];
  const overPaintElements: string[] = [];
  let hasNonPureMaskPaint = false;

  try {
    for (let i = 0; i < target; i++) {
      const op = operations[i];
      if (op.action.case === 'fill') {
        const fill = op.action.value;
        const px = fill.x * width;
        const py = fill.y * height;
        const region = computeArtworkFillRegion(
          engine.paintCtx,
          width,
          height,
          px,
          py,
          fill.color,
          fill.dynamicBoundary,
          hasNonPureMaskPaint,
          boundaryMask,
          true,
        );

        if (region) {
          const alpha = clampOpOpacity(fill.opacity);
          // Composite onto engine.paintCanvas so subsequent dynamic fills see this region
          engine.scratchCtx.clearRect(0, 0, width, height);
          const imgData = new ImageData(
            new Uint8ClampedArray(region.data),
            region.boxWidth,
            region.boxHeight,
          );
          engine.scratchCtx.putImageData(imgData, region.minX, region.minY);
          engine.paintCtx.save();
          engine.paintCtx.globalCompositeOperation = region.compositeMode ?? 'source-over';
          engine.paintCtx.globalAlpha = alpha;
          engine.paintCtx.drawImage(
            engine.scratchCanvas,
            region.minX,
            region.minY,
            region.boxWidth,
            region.boxHeight,
            region.minX,
            region.minY,
            region.boxWidth,
            region.boxHeight,
          );
          engine.paintCtx.restore();
          engine.scratchCtx.clearRect(0, 0, width, height);
          if (fill.dynamicBoundary || alpha < MIN_SOURCE_OVER_FILL_OPACITY) {
            hasNonPureMaskPaint = true;
          }

          // Vectorize filled region mask into smooth C1 Bezier contours
          const mask = new Uint8Array(region.boxWidth * region.boxHeight);
          for (let p = 0; p < mask.length; p++) {
            mask[p] = region.data[p * 4 + 3] >= 128 ? 1 : 0;
          }
          const pathD = vectorizeBinaryMaskToPathD(mask, region.boxWidth, region.boxHeight, {
            blurPasses: 1,
            isoLevel: 0.45,
            simplifyEpsilon: 0.65,
            fairingPasses: 1,
            minAreaPx: 1.5,
            offsetX: region.minX,
            offsetY: region.minY,
          });
          if (pathD) {
            const hex = normalizeHex(fill.color || '#1C1C1E');
            const el = `<path fill="${hex}"${fmtOpacityAttr('fill-opacity', fill.opacity)} fill-rule="evenodd" d="${pathD}" />`;
            if (region.compositeMode === 'destination-over') {
              paintElements.unshift(el);
            } else {
              paintElements.push(el);
            }
          }
        }
        engine.renderedCount = i + 1;
        continue;
      }

      if (op.action.case === 'stroke') {
        const stroke = op.action.value;
        engine.applyOperation(op, false);
        engine.renderedCount = i + 1;
        hasNonPureMaskPaint = true;
        const el = buildStrokeSvgElement(stroke, width, height);
        if (el) {
          if (stroke.paintOverLines && stroke.tool !== StrokeTool.ERASER && !traceMode) {
            overPaintElements.push(el);
          } else {
            paintElements.push(el);
          }
        }
      }
    }
  } finally {
    engine.dispose();
  }

  let outlineElement = '';
  if (!traceMode) {
    if (isNonEmptySheetLayer(lineArt.baseSheet)) {
      const sheetEls: string[] = [];
      for (const op of lineArt.baseSheet.operations) {
        if (op.action.case === 'contour') {
          const el = buildContourSvgElement(op.action.value, width, height);
          if (el) sheetEls.push(el);
        } else if (op.action.case === 'stroke') {
          const el = buildStrokeSvgElement(op.action.value, width, height);
          if (el) sheetEls.push(el);
        }
      }
      outlineElement = sheetEls.join('');
    } else {
      outlineElement = vectorizeLineOverlayToPathElement(lineOverlayCanvas, width, height);
    }
  }
  const layers = `${paintElements.join('')}${outlineElement}${overPaintElements.join('')}`;

  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">` +
    `<rect width="${width}" height="${height}" fill="#FFFFFF" />` +
    layers +
    `</svg>`
  );
}
