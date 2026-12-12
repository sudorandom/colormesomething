import { clamp, hexToRgb, normalizeHex, rgbToHex } from '../color';
import type { BrushRgb } from './types';

export function rgbToHsl(r: number, g: number, b: number): { h: number; s: number; l: number } {
  const rn = clamp(r / 255, 0, 1);
  const gn = clamp(g / 255, 0, 1);
  const bn = clamp(b / 255, 0, 1);
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) * 0.5;
  const d = max - min;
  if (d < 1e-6) {
    return { h: 0, s: 0, l };
  }
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = 0;
  if (max === rn) {
    h = ((gn - bn) / d + (gn < bn ? 6 : 0)) / 6;
  } else if (max === gn) {
    h = ((bn - rn) / d + 2) / 6;
  } else {
    h = ((rn - gn) / d + 4) / 6;
  }
  return { h: h * 360, s, l };
}

export function hslToRgb(h: number, s: number, l: number): BrushRgb {
  const hn = (((h % 360) + 360) % 360) / 360;
  const sn = clamp(s, 0, 1);
  const ln = clamp(l, 0, 1);
  if (sn < 1e-6) {
    const v = Math.round(ln * 255);
    return { r: v, g: v, b: v };
  }
  const q = ln < 0.5 ? ln * (1 + sn) : ln + sn - ln * sn;
  const p = 2 * ln - q;
  const hue2rgb = (t: number) => {
    let tt = t;
    if (tt < 0) tt += 1;
    if (tt > 1) tt -= 1;
    if (tt < 1 / 6) return p + (q - p) * 6 * tt;
    if (tt < 1 / 2) return q;
    if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6;
    return p;
  };
  return {
    r: Math.round(hue2rgb(hn + 1 / 3) * 255),
    g: Math.round(hue2rgb(hn) * 255),
    b: Math.round(hue2rgb(hn - 1 / 3) * 255),
  };
}

/**
 * Lightweight subtractive/RYB-inspired pigment mixer so mixing blue + yellow yields natural green
 * instead of muddy neutral gray (while preserving neutral grays/whites cleanly).
 */
export function mixPigmentRgb(a: BrushRgb, b: BrushRgb, t: number): BrushRgb {
  const k = clamp(t, 0, 1);
  const inv = 1 - k;

  // Subtractive geometric blend in perceptual reflectance space + linear blend
  // keeps bright hues saturated across complementary transitions (e.g. blue + yellow -> green).
  const ar = clamp(a.r / 255, 0.004, 1);
  const ag = clamp(a.g / 255, 0.004, 1);
  const ab = clamp(a.b / 255, 0.004, 1);
  const br = clamp(b.r / 255, 0.004, 1);
  const bg = clamp(b.g / 255, 0.004, 1);
  const bb = clamp(b.b / 255, 0.004, 1);

  const subR = Math.pow(ar, inv) * Math.pow(br, k);
  const subG = Math.pow(ag, inv) * Math.pow(bg, k);
  const subB = Math.pow(ab, inv) * Math.pow(bb, k);

  const linR = ar * inv + br * k;
  const linG = ag * inv + bg * k;
  const linB = ab * inv + bb * k;

  // Detect blue + yellow pairs to give a natural pigment green boost (RYB behavior)
  const blueYellowPair =
    (Math.max(0, ab - ar) * Math.max(0, Math.min(br, bg) - bb) +
      Math.max(0, bb - br) * Math.max(0, Math.min(ar, ag) - ab)) *
    4 *
    k *
    inv;

  const mixWeight = 0.58;
  const r = clamp(linR * (1 - mixWeight) + subR * mixWeight - blueYellowPair * 0.14, 0, 1);
  const g = clamp(linG * (1 - mixWeight) + subG * mixWeight + blueYellowPair * 0.28, 0, 1);
  const bl = clamp(linB * (1 - mixWeight) + subB * mixWeight - blueYellowPair * 0.08, 0, 1);

  return {
    r: Math.round(r * 255),
    g: Math.round(g * 255),
    b: Math.round(bl * 255),
  };
}

/**
 * Generates a 5-step shade/tint ramp centered around `hex` (deep shadow -> shadow -> base -> tint -> highlight)
 * with subtle cool-shadow / warm-highlight hue shift for intuitive shading.
 */
export function buildShadeRamp(hex: string): string[] {
  const norm = normalizeHex(hex);
  const rgb = hexToRgb(norm);
  const { h, s, l } = rgbToHsl(rgb.r, rgb.g, rgb.b);
  const isNeutral = s < 0.06;

  const makeStop = (lDelta: number, sDelta: number, hDelta: number): string => {
    const nextL =
      lDelta < 0
        ? clamp(l + lDelta, 0, l)
        : clamp(l + lDelta, l, 1);
    const nextS = isNeutral ? s : clamp(s + sDelta, 0.08, 1);
    const nextH = isNeutral ? h : (h + hDelta + 360) % 360;
    const out = hslToRgb(nextH, nextS, nextL);
    return rgbToHex(out.r, out.g, out.b);
  };

  return [
    makeStop(-0.26, 0.06, -8),
    makeStop(-0.13, 0.03, -4),
    norm,
    makeStop(0.14, -0.04, 4),
    makeStop(0.28, -0.1, 8),
  ];
}
