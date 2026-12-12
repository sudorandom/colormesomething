import { clamp } from '../../color';
import type { StrokePointLike } from '../../strokePrimitives';
import { hslToRgb, rgbToHsl } from '../pigmentMix';
import type { BrushRenderContext, BrushStrokeState } from '../types';
import { clampCoord, TWO_PI } from './shared';

/**
 * Strokes a single continuous smooth quadratic-midpoint polyline for Neon's 4 layered glow passes
 * so translucent halo rings never double-up or scallop at segment joints.
 */
function drawContinuousNeonTube(state: BrushStrokeState, rc: BrushRenderContext): void {
  const pts = state.pathPoints;
  if (!pts || pts.length < 2) return;

  const { ctx, rgb, baseDiameterPx } = rc;
  const count = pts.length / 2;
  const avgDiam =
    state.pathDiamCount && state.pathDiamCount > 0 && state.pathDiamSum
      ? state.pathDiamSum / state.pathDiamCount
      : Math.max(2, baseDiameterPx * 0.45);

  // Push outer halo saturation so even muted colors glow vividly
  const hsl = rgbToHsl(rgb.r, rgb.g, rgb.b);
  const glowRgb = hslToRgb(hsl.h, clamp(Math.max(hsl.s, 0.82), 0, 1), clamp(hsl.l, 0.45, 0.62));
  const coreRgb = hslToRgb(hsl.h, clamp(hsl.s * 0.25, 0, 0.3), 0.96);

  const traceSmoothPath = () => {
    ctx.beginPath();
    if (count === 1) {
      return false;
    }
    const x0 = pts[0];
    const y0 = pts[1];
    ctx.moveTo(x0, y0);
    if (count === 2) {
      ctx.lineTo(pts[2], pts[3]);
      return true;
    }

    const lastX = pts[(count - 1) * 2];
    const lastY = pts[(count - 1) * 2 + 1];
    const isClosedLoop = count >= 4 && Math.hypot(lastX - x0, lastY - y0) < 2.0;

    for (let i = 1; i < count - 1; i++) {
      const prevX = pts[(i - 1) * 2];
      const prevY = pts[(i - 1) * 2 + 1];
      const px = pts[i * 2];
      const py = pts[i * 2 + 1];
      const nx = pts[(i + 1) * 2];
      const ny = pts[(i + 1) * 2 + 1];

      const v1x = px - prevX;
      const v1y = py - prevY;
      const v2x = nx - px;
      const v2y = ny - py;
      const len1 = Math.hypot(v1x, v1y);
      const len2 = Math.hypot(v2x, v2y);
      const cosAngle =
        len1 > 1e-4 && len2 > 1e-4 ? (v1x * v2x + v1y * v2y) / (len1 * len2) : 1;

      // Preserve crisp corners on QuickShape polygons (squares, rectangles, triangles) and long straight edges
      if (cosAngle < 0.72 || len1 > 36 || len2 > 36) {
        ctx.lineTo(px, py);
      } else {
        ctx.quadraticCurveTo(px, py, (px + nx) * 0.5, (py + ny) * 0.5);
      }
    }

    if (isClosedLoop) {
      ctx.closePath();
    } else {
      ctx.lineTo(lastX, lastY);
    }
    return true;
  };

  const drawPass = (lineWidth: number, style: string) => {
    ctx.strokeStyle = style;
    ctx.fillStyle = style;
    if (count === 1 || (count === 2 && Math.hypot(pts[2] - pts[0], pts[3] - pts[1]) < 0.25)) {
      ctx.beginPath();
      ctx.arc(pts[0], pts[1], lineWidth * 0.5, 0, TWO_PI);
      ctx.fill();
      return;
    }
    ctx.lineWidth = lineWidth;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    traceSmoothPath();
    ctx.stroke();
  };

  ctx.save();
  // Seamless outer bloom halos (single continuous stroke per pass = zero joint scallops)
  drawPass(avgDiam * 3.1, `rgba(${glowRgb.r},${glowRgb.g},${glowRgb.b},0.14)`);
  drawPass(avgDiam * 2.15, `rgba(${glowRgb.r},${glowRgb.g},${glowRgb.b},0.26)`);
  drawPass(avgDiam * 1.42, `rgba(${glowRgb.r},${glowRgb.g},${glowRgb.b},0.52)`);
  // Crisp luminous filament core
  drawPass(avgDiam * 0.72, `rgba(${coreRgb.r},${coreRgb.g},${coreRgb.b},0.96)`);
  ctx.restore();
}

/**
 * Frozen renderer for STROKE_TOOL_NEON.
 * Accumulates stroke geometry so all 4 neon glow passes render as one continuous smooth tube
 * in `flushLiveFrame` (live drawing) and `finalizeStroke` (replay), eliminating joint scallops.
 */
export function renderNeonSegment(
  state: BrushStrokeState,
  prev: StrokePointLike,
  curr: StrokePointLike,
  rc: BrushRenderContext,
): void {
  const { width, height, baseDiameterPx } = rc;
  const x0 = clampCoord(prev.x) * width;
  const y0 = clampCoord(prev.y) * height;
  const x1 = clampCoord(curr.x) * width;
  const y1 = clampCoord(curr.y) * height;
  const dist = Math.hypot(x1 - x0, y1 - y0);

  const p = clamp(Number.isFinite(curr.pressure) ? curr.pressure : 0.7, 0.15, 1);
  const coreDiam = Math.max(2, baseDiameterPx * (0.34 + p * 0.16));

  if (!state.pathPoints) {
    state.pathPoints = [x0, y0];
    state.pathDiamSum = coreDiam;
    state.pathDiamCount = 1;
  }
  if (dist >= 0.25 || state.pathPoints.length === 2) {
    const lastX = state.pathPoints[state.pathPoints.length - 2];
    const lastY = state.pathPoints[state.pathPoints.length - 1];
    if (Math.hypot(x1 - lastX, y1 - lastY) >= 0.25) {
      state.pathPoints.push(x1, y1);
      state.pathDiamSum = (state.pathDiamSum ?? 0) + coreDiam;
      state.pathDiamCount = (state.pathDiamCount ?? 0) + 1;
    }
  }

  state.started = true;
  state.distPx += dist;
}

export function flushLiveNeonFrame(state: BrushStrokeState, rc: BrushRenderContext): void {
  rc.ctx.clearRect(0, 0, rc.width, rc.height);
  drawContinuousNeonTube(state, rc);
}

export function finalizeNeonStroke(state: BrushStrokeState, rc: BrushRenderContext): void {
  drawContinuousNeonTube(state, rc);
}
