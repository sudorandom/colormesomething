import React from 'react';
import { StrokeTool } from '../../gen/coloring/v1/artwork_pb';
import {
  BRUSH_RUNTIME_SPECS,
  PICKABLE_BRUSH_TOOLS,
  type ConcreteStrokeTool,
} from '../../lib/brushes/runtimeRegistry';
import type { BrushCategory } from '../../lib/brushes/types';
import type { MessageKey } from '../../lib/i18n';

export interface BrushUiMeta {
  tool: ConcreteStrokeTool;
  category: BrushCategory | 'eraser';
  nameKey: MessageKey;
  descriptionKey: MessageKey;
}

export const BRUSH_UI_META: Record<ConcreteStrokeTool, BrushUiMeta> = {
  [StrokeTool.PENCIL]: {
    tool: StrokeTool.PENCIL,
    category: 'sketch',
    nameKey: 'brushes.pencil.name',
    descriptionKey: 'brushes.pencil.desc',
  },
  [StrokeTool.CHARCOAL]: {
    tool: StrokeTool.CHARCOAL,
    category: 'sketch',
    nameKey: 'brushes.charcoal.name',
    descriptionKey: 'brushes.charcoal.desc',
  },
  [StrokeTool.CRAYON]: {
    tool: StrokeTool.CRAYON,
    category: 'sketch',
    nameKey: 'brushes.crayon.name',
    descriptionKey: 'brushes.crayon.desc',
  },
  [StrokeTool.OIL_PASTEL]: {
    tool: StrokeTool.OIL_PASTEL,
    category: 'sketch',
    nameKey: 'brushes.oilPastel.name',
    descriptionKey: 'brushes.oilPastel.desc',
  },
  [StrokeTool.PEN]: {
    tool: StrokeTool.PEN,
    category: 'ink',
    nameKey: 'brushes.pen.name',
    descriptionKey: 'brushes.pen.desc',
  },
  [StrokeTool.BRUSH_PEN]: {
    tool: StrokeTool.BRUSH_PEN,
    category: 'ink',
    nameKey: 'brushes.brushPen.name',
    descriptionKey: 'brushes.brushPen.desc',
  },
  [StrokeTool.MONOLINE]: {
    tool: StrokeTool.MONOLINE,
    category: 'ink',
    nameKey: 'brushes.monoline.name',
    descriptionKey: 'brushes.monoline.desc',
  },
  [StrokeTool.MARKER]: {
    tool: StrokeTool.MARKER,
    category: 'ink',
    nameKey: 'brushes.marker.name',
    descriptionKey: 'brushes.marker.desc',
  },
  [StrokeTool.WATERCOLOR]: {
    tool: StrokeTool.WATERCOLOR,
    category: 'paint',
    nameKey: 'brushes.watercolor.name',
    descriptionKey: 'brushes.watercolor.desc',
  },
  [StrokeTool.AIRBRUSH]: {
    tool: StrokeTool.AIRBRUSH,
    category: 'paint',
    nameKey: 'brushes.airbrush.name',
    descriptionKey: 'brushes.airbrush.desc',
  },
  [StrokeTool.SMUDGE]: {
    tool: StrokeTool.SMUDGE,
    category: 'paint',
    nameKey: 'brushes.smudge.name',
    descriptionKey: 'brushes.smudge.desc',
  },
  [StrokeTool.GLITTER]: {
    tool: StrokeTool.GLITTER,
    category: 'fun',
    nameKey: 'brushes.glitter.name',
    descriptionKey: 'brushes.glitter.desc',
  },
  [StrokeTool.NEON]: {
    tool: StrokeTool.NEON,
    category: 'fun',
    nameKey: 'brushes.neon.name',
    descriptionKey: 'brushes.neon.desc',
  },
  [StrokeTool.RAINBOW]: {
    tool: StrokeTool.RAINBOW,
    category: 'fun',
    nameKey: 'brushes.rainbow.name',
    descriptionKey: 'brushes.rainbow.desc',
  },
  [StrokeTool.SPLATTER]: {
    tool: StrokeTool.SPLATTER,
    category: 'fun',
    nameKey: 'brushes.splatter.name',
    descriptionKey: 'brushes.splatter.desc',
  },
  [StrokeTool.ERASER]: {
    tool: StrokeTool.ERASER,
    category: 'eraser',
    nameKey: 'brushes.eraser.name',
    descriptionKey: 'brushes.eraser.desc',
  },
};

export function getBrushUiMeta(tool: StrokeTool): BrushUiMeta {
  if (tool !== StrokeTool.UNSPECIFIED && tool in BRUSH_UI_META) {
    return BRUSH_UI_META[tool as ConcreteStrokeTool];
  }
  return BRUSH_UI_META[StrokeTool.MARKER];
}

export function getPickableBrushMetas(): BrushUiMeta[] {
  return PICKABLE_BRUSH_TOOLS.map((tool) => BRUSH_UI_META[tool]);
}

/**
 * Renders the unique upright PencilKit-style SVG illustration for any `StrokeTool`
 * inside a `0 0 44 68` viewBox, reflecting the live `color` and `opacity` on tip/band.
 */
export const BrushToolArtwork: React.FC<{
  tool: ConcreteStrokeTool;
  color: string;
  opacity: number;
  gradId: string;
}> = ({ tool, color, opacity, gradId }) => {
  const paintOpacity = Math.max(0.42, opacity);
  const spec = BRUSH_RUNTIME_SPECS[tool];
  const tipColor = spec.usesColor ? color : '#7B8494';

  switch (tool) {
    case StrokeTool.PENCIL:
      return (
        <>
          <polygon
            points="22,6 15,24 29,24"
            fill="#F3D8B0"
            stroke="var(--pk-tool-stroke)"
            strokeWidth="1.35"
            strokeLinejoin="round"
          />
          <polygon points="22,6 18.8,14.5 25.2,14.5" fill={tipColor} fillOpacity={paintOpacity} />
          <path
            d="M15 24 C17 22 19.5 22 22 24 C24.5 22 27 22 29 24 L29 66 L15 66 Z"
            fill={`url(#${gradId})`}
            stroke="var(--pk-tool-stroke)"
            strokeWidth="1.4"
            strokeLinejoin="round"
          />
          <rect x="15.7" y="29" width="12.6" height="9" fill={tipColor} fillOpacity={paintOpacity} />
          <line x1="19.5" y1="24" x2="19.5" y2="66" stroke="var(--pk-tool-facet)" strokeWidth="1" />
          <line x1="24.5" y1="24" x2="24.5" y2="66" stroke="var(--pk-tool-facet)" strokeWidth="1" />
        </>
      );

    case StrokeTool.CHARCOAL:
      return (
        <>
          {/* Rough compressed charcoal stick with slanted crumbly tip */}
          <path
            d="M14 13 L29 8 L31 24 L13 24 Z"
            fill={tipColor}
            fillOpacity={Math.max(0.75, paintOpacity)}
            stroke="var(--pk-tool-stroke)"
            strokeWidth="1.35"
            strokeLinejoin="round"
          />
          <path d="M16 14 L27 11 L25 18 L15 19 Z" fill="rgba(0,0,0,0.22)" />
          <rect
            x="13"
            y="24"
            width="18"
            height="42"
            rx="1.5"
            fill="#2E3038"
            stroke="var(--pk-tool-stroke)"
            strokeWidth="1.4"
          />
          <rect x="13.7" y="32" width="16.6" height="8" fill={tipColor} fillOpacity={paintOpacity} />
          <circle cx="17" cy="20" r="1" fill="rgba(255,255,255,0.45)" />
          <circle cx="25" cy="15" r="0.9" fill="rgba(255,255,255,0.38)" />
        </>
      );

    case StrokeTool.CRAYON:
      return (
        <>
          <polygon
            points="17.5,10 26.5,10 30,24 14,24"
            fill={tipColor}
            fillOpacity={paintOpacity}
            stroke="var(--pk-tool-stroke)"
            strokeWidth="1.35"
            strokeLinejoin="round"
          />
          <rect
            x="14"
            y="24"
            width="16"
            height="42"
            rx="2"
            fill={`url(#${gradId})`}
            stroke="var(--pk-tool-stroke)"
            strokeWidth="1.4"
          />
          <rect x="14.7" y="29" width="14.6" height="17" fill={tipColor} fillOpacity={paintOpacity} />
          <path
            d="M14.7 32.5 Q18.5 30 22 32.5 T29.3 32.5"
            fill="none"
            stroke="rgba(18, 22, 34, 0.72)"
            strokeWidth="2.1"
          />
          <path
            d="M14.7 42.5 Q18.5 40 22 42.5 T29.3 42.5"
            fill="none"
            stroke="rgba(18, 22, 34, 0.72)"
            strokeWidth="2.1"
          />
        </>
      );

    case StrokeTool.OIL_PASTEL:
      return (
        <>
          {/* Thick rounded creamy oil-pastel tip */}
          <path
            d="M14 23 L14 14 C14 9.5 30 9.5 30 14 L30 23 Z"
            fill={tipColor}
            fillOpacity={Math.max(0.75, paintOpacity)}
            stroke="var(--pk-tool-stroke)"
            strokeWidth="1.35"
            strokeLinejoin="round"
          />
          <path
            d="M17.5 13 C19.5 11.5 24 11.5 26 13"
            fill="none"
            stroke="rgba(255,255,255,0.5)"
            strokeWidth="1.5"
            strokeLinecap="round"
          />
          {/* Paper sleeve with soft diagonal tear */}
          <path
            d="M13.5 23 L30.5 21 L30.5 66 L13.5 66 Z"
            fill={`url(#${gradId})`}
            stroke="var(--pk-tool-stroke)"
            strokeWidth="1.4"
            strokeLinejoin="round"
          />
          <rect x="14.2" y="30" width="15.6" height="13" fill={tipColor} fillOpacity={paintOpacity} />
          <ellipse cx="22" cy="36.5" rx="5.4" ry="3.2" fill="rgba(255,255,255,0.42)" />
        </>
      );

    case StrokeTool.PEN:
      return (
        <>
          <path
            d="M22 6 L16.2 19 L18.2 25 L25.8 25 L27.8 19 Z"
            fill={tipColor}
            fillOpacity={paintOpacity}
            stroke="var(--pk-tool-stroke)"
            strokeWidth="1.3"
            strokeLinejoin="round"
          />
          <line x1="22" y1="7" x2="22" y2="17" stroke="rgba(255,255,255,0.75)" strokeWidth="1.15" />
          <circle cx="22" cy="17.8" r="1.4" fill="rgba(255,255,255,0.85)" />
          <path
            d="M16.5 25 L27.5 25 L29.5 32 L29.5 66 L14.5 66 L14.5 32 Z"
            fill={`url(#${gradId})`}
            stroke="var(--pk-tool-stroke)"
            strokeWidth="1.4"
            strokeLinejoin="round"
          />
          <rect x="15.2" y="34" width="13.6" height="5" fill={tipColor} fillOpacity={paintOpacity} />
        </>
      );

    case StrokeTool.BRUSH_PEN:
      return (
        <>
          {/* Expressive pointed brush-pen tuft */}
          <path
            d="M22 5 C19.5 11.5 16.5 16 17.5 23 L26.5 23 C27.5 16 24.5 11.5 22 5 Z"
            fill={tipColor}
            fillOpacity={Math.max(0.75, paintOpacity)}
            stroke="var(--pk-tool-stroke)"
            strokeWidth="1.3"
            strokeLinejoin="round"
          />
          {/* Sleek metallic collar */}
          <rect
            x="16.2"
            y="23"
            width="11.6"
            height="5.5"
            rx="1"
            fill="#C7CDD8"
            stroke="var(--pk-tool-stroke)"
            strokeWidth="1.2"
          />
          <path
            d="M16 28.5 L28 28.5 L29.4 66 L14.6 66 Z"
            fill={`url(#${gradId})`}
            stroke="var(--pk-tool-stroke)"
            strokeWidth="1.4"
            strokeLinejoin="round"
          />
          <rect x="15.6" y="34" width="12.8" height="10" fill={tipColor} fillOpacity={paintOpacity} />
        </>
      );

    case StrokeTool.MONOLINE:
      return (
        <>
          {/* Fine technical needle nib */}
          <rect
            x="20.7"
            y="6"
            width="2.6"
            height="8.5"
            rx="1"
            fill={tipColor}
            fillOpacity={Math.max(0.8, paintOpacity)}
            stroke="var(--pk-tool-stroke)"
            strokeWidth="1.1"
          />
          <polygon
            points="17.5,24 19.6,14.5 24.4,14.5 26.5,24"
            fill="#CBD2DE"
            stroke="var(--pk-tool-stroke)"
            strokeWidth="1.3"
            strokeLinejoin="round"
          />
          <rect
            x="15.8"
            y="24"
            width="12.4"
            height="42"
            rx="1.5"
            fill={`url(#${gradId})`}
            stroke="var(--pk-tool-stroke)"
            strokeWidth="1.4"
          />
          <rect x="16.5" y="29" width="11" height="4" fill={tipColor} fillOpacity={paintOpacity} />
          <rect x="16.5" y="36" width="11" height="2" fill={tipColor} fillOpacity={paintOpacity} />
        </>
      );

    case StrokeTool.MARKER:
      return (
        <>
          <polygon
            points="18,12 26,8 28,20 16,20"
            fill={tipColor}
            fillOpacity={paintOpacity}
            stroke="var(--pk-tool-stroke)"
            strokeWidth="1.3"
            strokeLinejoin="round"
          />
          <path
            d="M15 20 L29 20 L31 28 L31 66 L13 66 L13 28 Z"
            fill={`url(#${gradId})`}
            stroke="var(--pk-tool-stroke)"
            strokeWidth="1.4"
            strokeLinejoin="round"
          />
          <rect x="13.7" y="32" width="16.6" height="12" fill={tipColor} fillOpacity={paintOpacity} />
        </>
      );

    case StrokeTool.WATERCOLOR:
      return (
        <>
          {/* Full round teardrop watercolor bristles */}
          <path
            d="M22 5 C17 11 14.2 17 16.5 23.5 L27.5 23.5 C29.8 17 27 11 22 5 Z"
            fill={tipColor}
            fillOpacity={Math.max(0.68, paintOpacity)}
            stroke="var(--pk-tool-stroke)"
            strokeWidth="1.35"
            strokeLinejoin="round"
          />
          <path
            d="M20.2 10.5 C18.8 14 18.6 17.5 19.6 20.5"
            fill="none"
            stroke="rgba(255,255,255,0.58)"
            strokeWidth="1.4"
            strokeLinecap="round"
          />
          {/* Brushed silver ferrule */}
          <rect
            x="16.2"
            y="23.5"
            width="11.6"
            height="10.5"
            rx="1.2"
            fill="#D4DAE4"
            stroke="var(--pk-tool-stroke)"
            strokeWidth="1.3"
          />
          <line x1="16.5" y1="27.2" x2="27.5" y2="27.2" stroke="rgba(0,0,0,0.18)" strokeWidth="1" />
          <line x1="16.5" y1="30.5" x2="27.5" y2="30.5" stroke="rgba(0,0,0,0.18)" strokeWidth="1" />
          {/* Tapered lacquered wooden handle */}
          <path
            d="M16.8 34 L27.2 34 L28.4 66 L15.6 66 Z"
            fill="#B7794B"
            stroke="var(--pk-tool-stroke)"
            strokeWidth="1.4"
            strokeLinejoin="round"
          />
          <rect x="16.6" y="40" width="10.8" height="5.5" fill={tipColor} fillOpacity={paintOpacity} />
        </>
      );

    case StrokeTool.AIRBRUSH:
      return (
        <>
          {/* Soft mist fan above metallic spray nozzle */}
          <circle cx="22" cy="7.5" r="2.2" fill={tipColor} fillOpacity={paintOpacity * 0.45} />
          <circle cx="17.5" cy="10.5" r="1.5" fill={tipColor} fillOpacity={paintOpacity * 0.35} />
          <circle cx="26.5" cy="10.5" r="1.5" fill={tipColor} fillOpacity={paintOpacity * 0.35} />
          <circle cx="22" cy="11.5" r="1.7" fill={tipColor} fillOpacity={paintOpacity * 0.65} />
          {/* Chrome nozzle cone */}
          <polygon
            points="20,14 24,14 27.5,24 16.5,24"
            fill="#CFD6E2"
            stroke="var(--pk-tool-stroke)"
            strokeWidth="1.3"
            strokeLinejoin="round"
          />
          {/* Body + side paint cup */}
          <rect
            x="16.5"
            y="24"
            width="11"
            height="42"
            rx="2"
            fill={`url(#${gradId})`}
            stroke="var(--pk-tool-stroke)"
            strokeWidth="1.4"
          />
          <path
            d="M27.5 31 L34 29 L33 39 L27.5 37 Z"
            fill={tipColor}
            fillOpacity={paintOpacity}
            stroke="var(--pk-tool-stroke)"
            strokeWidth="1.25"
            strokeLinejoin="round"
          />
          <rect x="17.2" y="30" width="9.6" height="8" fill={tipColor} fillOpacity={paintOpacity} />
        </>
      );

    case StrokeTool.SMUDGE:
      return (
        <>
          {/* Paper blending stump (tortillon) with rolled spiral paper shading */}
          <polygon
            points="22,6 15,27 29,27"
            fill="#EAE6DC"
            stroke="var(--pk-tool-stroke)"
            strokeWidth="1.35"
            strokeLinejoin="round"
          />
          <polygon points="22,6 18.6,16.5 25.4,16.5" fill="#788296" fillOpacity="0.65" />
          <path
            d="M15 27 L29 27 L30 66 L14 66 Z"
            fill="#F4F1EA"
            stroke="var(--pk-tool-stroke)"
            strokeWidth="1.4"
            strokeLinejoin="round"
          />
          {/* Spiral rolled-paper lines */}
          <path
            d="M15.2 31 L29.2 36 M15 41 L29.4 46 M14.8 51 L29.6 56"
            stroke="rgba(60, 68, 86, 0.28)"
            strokeWidth="1.3"
          />
        </>
      );

    case StrokeTool.GLITTER:
      return (
        <>
          {/* Floating sparkle star above crystal gel wand */}
          <path
            d="M22 4 L23.5 9.2 L28.8 10.6 L23.5 12 L22 17.2 L20.5 12 L15.2 10.6 L20.5 9.2 Z"
            fill={tipColor}
            fillOpacity={Math.max(0.82, paintOpacity)}
            stroke="var(--pk-tool-stroke)"
            strokeWidth="1.05"
            strokeLinejoin="round"
          />
          <circle cx="14.5" cy="18" r="1.4" fill={tipColor} fillOpacity="0.7" />
          <circle cx="29.5" cy="17.5" r="1.2" fill={tipColor} fillOpacity="0.7" />
          <path
            d="M17.5 21 L26.5 21 L28.5 66 L15.5 66 Z"
            fill={`url(#${gradId})`}
            stroke="var(--pk-tool-stroke)"
            strokeWidth="1.4"
            strokeLinejoin="round"
          />
          <rect x="16.7" y="28" width="10.6" height="16" fill={tipColor} fillOpacity={paintOpacity} />
          <circle cx="20" cy="33" r="1.2" fill="rgba(255,255,255,0.88)" />
          <circle cx="24.2" cy="38.5" r="1" fill="rgba(255,255,255,0.82)" />
          <circle cx="19.5" cy="41.5" r="0.9" fill="rgba(255,255,255,0.78)" />
        </>
      );

    case StrokeTool.NEON:
      return (
        <>
          {/* Outer neon halo around glowing bulb tip */}
          <ellipse cx="22" cy="14" rx="9" ry="8.5" fill={tipColor} fillOpacity="0.28" />
          <path
            d="M17.5 22 L17.5 13.5 C17.5 8.8 26.5 8.8 26.5 13.5 L26.5 22 Z"
            fill={tipColor}
            fillOpacity="0.95"
            stroke="var(--pk-tool-stroke)"
            strokeWidth="1.2"
          />
          <path
            d="M20.2 19 L20.2 13.5 C20.2 11.4 23.8 11.4 23.8 13.5 L23.8 19 Z"
            fill="#FFFFFF"
            fillOpacity="0.9"
          />
          <rect
            x="14.5"
            y="22"
            width="15"
            height="44"
            rx="2"
            fill="#232632"
            stroke="var(--pk-tool-stroke)"
            strokeWidth="1.4"
          />
          <rect x="15.3" y="30" width="13.4" height="10" fill={tipColor} fillOpacity="0.92" />
          <rect x="19.5" y="30" width="5" height="10" fill="#FFFFFF" fillOpacity="0.45" />
        </>
      );

    case StrokeTool.RAINBOW:
      return (
        <>
          {/* Multi-band rainbow tip */}
          <path
            d="M16.5 22 L18.5 10 C19.5 7.5 24.5 7.5 25.5 10 L27.5 22 Z"
            fill="#FF595E"
            stroke="var(--pk-tool-stroke)"
            strokeWidth="1.3"
            strokeLinejoin="round"
          />
          <rect x="17.5" y="12.5" width="9" height="3.2" fill="#FFCA3A" />
          <rect x="17" y="15.7" width="10" height="3.2" fill="#8AC926" />
          <rect x="16.7" y="18.9" width="10.6" height="3.1" fill="#1982C4" />
          <rect
            x="15"
            y="22"
            width="14"
            height="44"
            rx="2"
            fill={`url(#${gradId})`}
            stroke="var(--pk-tool-stroke)"
            strokeWidth="1.4"
          />
          <rect x="15.7" y="29" width="12.6" height="3.5" fill="#FF595E" />
          <rect x="15.7" y="32.5" width="12.6" height="3.5" fill="#FFCA3A" />
          <rect x="15.7" y="36" width="12.6" height="3.5" fill="#8AC926" />
          <rect x="15.7" y="39.5" width="12.6" height="3.5" fill="#1982C4" />
          <rect x="15.7" y="43" width="12.6" height="3.5" fill="#6A4C93" />
        </>
      );

    case StrokeTool.SPLATTER:
      return (
        <>
          {/* Flung paint droplets above fan-bristle flick brush */}
          <circle cx="15" cy="8.5" r="2.1" fill={tipColor} fillOpacity={paintOpacity} />
          <circle cx="22.5" cy="6.2" r="1.6" fill={tipColor} fillOpacity={paintOpacity} />
          <circle cx="29.5" cy="9.2" r="2.3" fill={tipColor} fillOpacity={paintOpacity} />
          <circle cx="19" cy="11.5" r="1.2" fill={tipColor} fillOpacity={paintOpacity * 0.8} />
          <circle cx="26.2" cy="12" r="1.1" fill={tipColor} fillOpacity={paintOpacity * 0.8} />
          {/* Fan bristle head */}
          <path
            d="M12.5 16.5 L31.5 16.5 L26.5 26 L17.5 26 Z"
            fill={tipColor}
            fillOpacity={Math.max(0.75, paintOpacity)}
            stroke="var(--pk-tool-stroke)"
            strokeWidth="1.3"
            strokeLinejoin="round"
          />
          <line x1="17" y1="17" x2="19.5" y2="25.5" stroke="rgba(255,255,255,0.4)" strokeWidth="1" />
          <line x1="22" y1="17" x2="22" y2="25.5" stroke="rgba(255,255,255,0.4)" strokeWidth="1" />
          <line x1="27" y1="17" x2="24.5" y2="25.5" stroke="rgba(255,255,255,0.4)" strokeWidth="1" />
          <rect
            x="17"
            y="26"
            width="10"
            height="6.5"
            fill="#CFD6E2"
            stroke="var(--pk-tool-stroke)"
            strokeWidth="1.25"
          />
          <path
            d="M17 32.5 L27 32.5 L28 66 L16 66 Z"
            fill={`url(#${gradId})`}
            stroke="var(--pk-tool-stroke)"
            strokeWidth="1.4"
            strokeLinejoin="round"
          />
        </>
      );

    case StrokeTool.ERASER:
    default:
      return (
        <>
          <path
            d="M14 24 L14 14 C14 10.5 16.8 8 20.5 8 L23.5 8 C27.2 8 30 10.5 30 14 L30 24 Z"
            fill="#F4A8B8"
            stroke="var(--pk-tool-stroke)"
            strokeWidth="1.4"
            strokeLinejoin="round"
          />
          <rect
            x="13"
            y="24"
            width="18"
            height="42"
            rx="2"
            fill={`url(#${gradId})`}
            stroke="var(--pk-tool-stroke)"
            strokeWidth="1.4"
          />
          <rect x="13.7" y="29" width="16.6" height="8" fill="#5D8BF4" />
        </>
      );
  }
};

/**
 * Shared upright paint-bucket illustration used in both the PencilKit dock and the Tool Picker menu.
 */
export const PaintBucketArtwork: React.FC<{ color: string; opacity: number; gradId: string }> = ({
  color,
  opacity,
  gradId,
}) => {
  const paintOpacity = Math.max(0.55, opacity);
  return (
    <>
      <path
        d="M11 28 C11 16.5 33 16.5 33 28"
        fill="none"
        stroke="var(--pk-tool-handle)"
        strokeWidth="1.9"
        strokeLinecap="round"
      />
      <path
        d="M11 28 L33 28 L31.2 50 C30.9 53 28.4 55 24.8 55 L19.2 55 C15.6 55 13.1 53 12.8 50 Z"
        fill={`url(#${gradId})`}
        stroke="var(--pk-tool-stroke)"
        strokeWidth="1.5"
        strokeLinejoin="round"
      />
      <ellipse
        cx="22"
        cy="28"
        rx="11.2"
        ry="3.9"
        fill={color}
        fillOpacity={paintOpacity}
        stroke="var(--pk-tool-rim)"
        strokeWidth="1.7"
      />
      <path
        d="M16 27.6 C18.2 26.2 23.6 26 26.6 27.1"
        fill="none"
        stroke="var(--pk-tool-sheen)"
        strokeWidth="1.4"
        strokeLinecap="round"
      />
      <path
        d="M11.6 29.2 C14.4 31.6 29.6 31.6 32.4 29.2 L32.1 33.4 C30.2 34.4 28.6 33.4 28.2 35.6 L27.9 39.2 C27.8 41.2 24.6 41.2 24.5 39.2 L24.3 34.4 C22.5 34.8 20.6 34.7 19.6 36.2 L19.1 45.2 C19 47.7 15.2 47.7 15.1 45.2 L14.8 35.5 C13.6 34.8 12.4 34.4 11.9 33.5 Z"
        fill={color}
        fillOpacity={paintOpacity}
        stroke="var(--pk-tool-stroke)"
        strokeWidth="1.2"
        strokeLinejoin="round"
      />
      <ellipse cx="16.8" cy="43.8" rx="0.9" ry="1.7" fill="var(--pk-tool-sheen)" />
      <circle cx="26.1" cy="38.4" r="0.85" fill="var(--pk-tool-sheen)" />
      <circle
        cx="10.8"
        cy="28.4"
        r="1.5"
        fill="var(--pk-tool-ring)"
        stroke="var(--pk-tool-stroke)"
        strokeWidth="1"
      />
      <circle
        cx="33.2"
        cy="28.4"
        r="1.5"
        fill="var(--pk-tool-ring)"
        stroke="var(--pk-tool-stroke)"
        strokeWidth="1"
      />
    </>
  );
};
