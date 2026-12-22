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
 * Renders a cylindrical 3D specular highlight + edge shadow overlay over a colored barrel
 * so any pigment color reads like a tangible lacquered or matte physical instrument.
 */
const BarrelShadingOverlay: React.FC<{ x: number; y: number; width: number; height: number }> = ({
  x,
  y,
  width,
  height,
}) => (
  <>
    <rect
      x={x}
      y={y}
      width={width * 0.18}
      height={height}
      fill="rgba(0,0,0,0.16)"
      pointerEvents="none"
    />
    <rect
      x={x + width * 0.22}
      y={y}
      width={width * 0.2}
      height={height}
      fill="rgba(255,255,255,0.28)"
      pointerEvents="none"
    />
    <rect
      x={x + width * 0.8}
      y={y}
      width={width * 0.2}
      height={height}
      fill="rgba(0,0,0,0.22)"
      pointerEvents="none"
    />
  </>
);

/**
 * Renders the unique upright physical-object SVG illustration for any `StrokeTool`.
 * Tip & collar sit in y=4..36 and the full-length colored barrel extends to y=126 so
 * tools never cut off inside the dock even when lifted out, while still cropping cleanly
 * inside `0 0 44 68` picker previews.
 */
export const BrushToolArtwork: React.FC<{
  tool: ConcreteStrokeTool;
  color: string;
  opacity: number;
  gradId: string;
}> = ({ tool, color, opacity, gradId }) => {
  const paintOpacity = Math.max(0.55, opacity);
  const spec = BRUSH_RUNTIME_SPECS[tool];
  const tipColor = spec.usesColor ? color : '#7B8494';

  switch (tool) {
    case StrokeTool.PENCIL:
      return (
        <>
          {/* Sharpened cedar wood cone */}
          <polygon
            points="22,5 14.5,24 29.5,24"
            fill="#F2D4A7"
            stroke="var(--pk-tool-stroke)"
            strokeWidth="1.25"
            strokeLinejoin="round"
          />
          <polygon points="22,5 18.4,14.5 25.6,14.5" fill={tipColor} fillOpacity={paintOpacity} />
          {/* Full-length colored hexagonal pencil barrel */}
          <path
            d="M14.5 24 C16.8 22 19.4 22 22 24 C24.6 22 27.2 22 29.5 24 L29.5 126 L14.5 126 Z"
            fill={tipColor}
            fillOpacity={paintOpacity}
            stroke="var(--pk-tool-stroke)"
            strokeWidth="1.35"
            strokeLinejoin="round"
          />
          <BarrelShadingOverlay x={15} y={24} width={14} height={102} />
          {/* Crisp hexagonal facet ridges */}
          <line x1="19.3" y1="23.5" x2="19.3" y2="126" stroke="rgba(0,0,0,0.22)" strokeWidth="1" />
          <line x1="24.7" y1="23.5" x2="24.7" y2="126" stroke="rgba(0,0,0,0.22)" strokeWidth="1" />
        </>
      );

    case StrokeTool.CHARCOAL:
      return (
        <>
          {/* Rough compressed charcoal stick with slanted crumbly tip */}
          <path
            d="M14 13 L29 7 L31 24 L13 24 Z"
            fill={tipColor}
            fillOpacity={Math.max(0.82, paintOpacity)}
            stroke="var(--pk-tool-stroke)"
            strokeWidth="1.3"
            strokeLinejoin="round"
          />
          <path d="M16 14 L27 10.5 L25.2 18 L15 19 Z" fill="rgba(0,0,0,0.24)" />
          {/* Matte charcoal grip + colored wrap */}
          <rect
            x="13"
            y="24"
            width="18"
            height="102"
            rx="1.5"
            fill="#2B2D35"
            stroke="var(--pk-tool-stroke)"
            strokeWidth="1.35"
          />
          <rect x="13.7" y="30" width="16.6" height="96" fill={tipColor} fillOpacity={paintOpacity * 0.88} />
          <BarrelShadingOverlay x={13.7} y={30} width={16.6} height={96} />
          <rect x="13.7" y="24.7" width="16.6" height="6" fill="#23252C" />
          <circle cx="17" cy="20" r="1" fill="rgba(255,255,255,0.45)" />
          <circle cx="25" cy="14.5" r="0.9" fill="rgba(255,255,255,0.38)" />
        </>
      );

    case StrokeTool.CRAYON:
      return (
        <>
          <polygon
            points="17,8 27,8 30.5,24 13.5,24"
            fill={tipColor}
            fillOpacity={paintOpacity}
            stroke="var(--pk-tool-stroke)"
            strokeWidth="1.3"
            strokeLinejoin="round"
          />
          {/* Full-length colored wax crayon paper wrapper */}
          <rect
            x="13.5"
            y="24"
            width="17"
            height="102"
            rx="2"
            fill={tipColor}
            fillOpacity={paintOpacity}
            stroke="var(--pk-tool-stroke)"
            strokeWidth="1.35"
          />
          <BarrelShadingOverlay x={14} y={24.5} width={16} height={101} />
          {/* Classic dark wavy crayon paper bands */}
          <rect x="14.2" y="24.5" width="15.6" height="4.5" fill="rgba(255,255,255,0.24)" />
          <path
            d="M14.2 32.5 Q18.1 30 22 32.5 T29.8 32.5"
            fill="none"
            stroke="rgba(18, 22, 34, 0.78)"
            strokeWidth="2.3"
          />
          <path
            d="M14.2 44.5 Q18.1 42 22 44.5 T29.8 44.5"
            fill="none"
            stroke="rgba(18, 22, 34, 0.78)"
            strokeWidth="2.3"
          />
        </>
      );

    case StrokeTool.OIL_PASTEL:
      return (
        <>
          <path
            d="M13.5 23 L13.5 13 C13.5 8.2 30.5 8.2 30.5 13 L30.5 23 Z"
            fill={tipColor}
            fillOpacity={Math.max(0.8, paintOpacity)}
            stroke="var(--pk-tool-stroke)"
            strokeWidth="1.3"
            strokeLinejoin="round"
          />
          <path
            d="M17.5 12 C19.5 10.5 24 10.5 26 12"
            fill="none"
            stroke="rgba(255,255,255,0.52)"
            strokeWidth="1.6"
            strokeLinecap="round"
          />
          {/* Torn paper sleeve over full-color pastel body */}
          <path
            d="M13 23 L31 20.5 L31 126 L13 126 Z"
            fill={tipColor}
            fillOpacity={paintOpacity}
            stroke="var(--pk-tool-stroke)"
            strokeWidth="1.35"
            strokeLinejoin="round"
          />
          <BarrelShadingOverlay x={13.6} y={23} width={16.8} height={103} />
          <path d="M13.6 25.5 L30.4 23.2 L30.4 29 L13.6 31.2 Z" fill="rgba(255,255,255,0.34)" />
          <ellipse cx="22" cy="40" rx="5.5" ry="3.2" fill="rgba(255,255,255,0.44)" />
        </>
      );

    case StrokeTool.PEN:
      return (
        <>
          {/* Fountain pen nib */}
          <path
            d="M22 5 L16 19 L18 25 L26 25 L28 19 Z"
            fill="#D8DEE9"
            stroke="var(--pk-tool-stroke)"
            strokeWidth="1.25"
            strokeLinejoin="round"
          />
          <polygon points="22,5 19.6,11.5 24.4,11.5" fill={tipColor} fillOpacity={paintOpacity} />
          <line x1="22" y1="6.5" x2="22" y2="17" stroke="rgba(28,32,42,0.72)" strokeWidth="1.15" />
          <circle cx="22" cy="17.8" r="1.4" fill="rgba(28,32,42,0.8)" />
          {/* Sculpted dark grip collar */}
          <path
            d="M16.2 25 L27.8 25 L29.5 33 L14.5 33 Z"
            fill="#242730"
            stroke="var(--pk-tool-stroke)"
            strokeWidth="1.3"
            strokeLinejoin="round"
          />
          {/* Full-length colored fountain pen barrel */}
          <rect
            x="14.5"
            y="33"
            width="15"
            height="93"
            fill={tipColor}
            fillOpacity={paintOpacity}
            stroke="var(--pk-tool-stroke)"
            strokeWidth="1.35"
          />
          <BarrelShadingOverlay x={15} y={33.5} width={14} height={92} />
          <rect x="14.8" y="33" width="14.4" height="3.2" fill="#D5DBE6" />
        </>
      );

    case StrokeTool.BRUSH_PEN:
      return (
        <>
          {/* Expressive pointed Flow-style brush-pen tuft */}
          <path
            d="M22 3.5 C19.4 10.5 16.4 15.8 17.4 23 L26.6 23 C27.6 15.8 24.6 10.5 22 3.5 Z"
            fill={tipColor}
            fillOpacity={Math.max(0.82, paintOpacity)}
            stroke="var(--pk-tool-stroke)"
            strokeWidth="1.25"
            strokeLinejoin="round"
          />
          {/* Tapered matte black collar (like Flow's brush pen) */}
          <path
            d="M16.6 23 L27.4 23 L29.6 32 L14.4 32 Z"
            fill="#23252D"
            stroke="var(--pk-tool-stroke)"
            strokeWidth="1.25"
            strokeLinejoin="round"
          />
          <rect x="17.2" y="24" width="2.4" height="7" fill="rgba(255,255,255,0.22)" />
          {/* Bold full-color cylindrical barrel */}
          <rect
            x="13.5"
            y="32"
            width="17"
            height="94"
            rx="1.5"
            fill={tipColor}
            fillOpacity={paintOpacity}
            stroke="var(--pk-tool-stroke)"
            strokeWidth="1.35"
          />
          <BarrelShadingOverlay x={14} y={32.5} width={16} height={93} />
        </>
      );

    case StrokeTool.MONOLINE:
      return (
        <>
          {/* Fine technical needle nib */}
          <rect
            x="20.7"
            y="5"
            width="2.6"
            height="9"
            rx="1"
            fill={tipColor}
            fillOpacity={Math.max(0.85, paintOpacity)}
            stroke="var(--pk-tool-stroke)"
            strokeWidth="1.05"
          />
          <polygon
            points="17.2,24 19.6,14 24.4,14 26.8,24"
            fill="#CBD2DE"
            stroke="var(--pk-tool-stroke)"
            strokeWidth="1.25"
            strokeLinejoin="round"
          />
          {/* Dark technical collar */}
          <path
            d="M15.8 24 L28.2 24 L29 32 L15 32 Z"
            fill="#242730"
            stroke="var(--pk-tool-stroke)"
            strokeWidth="1.3"
          />
          {/* Colored technical pen body */}
          <rect
            x="15"
            y="32"
            width="14"
            height="94"
            fill={tipColor}
            fillOpacity={paintOpacity}
            stroke="var(--pk-tool-stroke)"
            strokeWidth="1.35"
          />
          <BarrelShadingOverlay x={15.5} y={32.5} width={13} height={93} />
          <rect x="15.6" y="36" width="12.8" height="2.4" fill="rgba(255,255,255,0.48)" />
        </>
      );

    case StrokeTool.MARKER:
      return (
        <>
          {/* Chisel felt marker tip */}
          <polygon
            points="17.5,11 26.5,6.5 28.5,20 15.5,20"
            fill={tipColor}
            fillOpacity={paintOpacity}
            stroke="var(--pk-tool-stroke)"
            strokeWidth="1.25"
            strokeLinejoin="round"
          />
          {/* Sculpted dark marker shoulder */}
          <path
            d="M15 20 L29 20 L31.2 30 L12.8 30 Z"
            fill="#23252E"
            stroke="var(--pk-tool-stroke)"
            strokeWidth="1.3"
            strokeLinejoin="round"
          />
          <rect x="16.5" y="21" width="2.6" height="8" fill="rgba(255,255,255,0.22)" />
          {/* Wide full-color marker body */}
          <rect
            x="12.8"
            y="30"
            width="18.4"
            height="96"
            rx="1.5"
            fill={tipColor}
            fillOpacity={paintOpacity}
            stroke="var(--pk-tool-stroke)"
            strokeWidth="1.35"
          />
          <BarrelShadingOverlay x={13.4} y={30.5} width={17.2} height={95} />
        </>
      );

    case StrokeTool.WATERCOLOR:
      return (
        <>
          {/* Full round teardrop watercolor bristles */}
          <path
            d="M22 4.5 C16.8 10.8 14 17 16.4 23.5 L27.6 23.5 C30 17 27.2 10.8 22 4.5 Z"
            fill={tipColor}
            fillOpacity={Math.max(0.72, paintOpacity)}
            stroke="var(--pk-tool-stroke)"
            strokeWidth="1.3"
            strokeLinejoin="round"
          />
          <path
            d="M20 10.5 C18.6 14 18.5 17.5 19.5 20.5"
            fill="none"
            stroke="rgba(255,255,255,0.58)"
            strokeWidth="1.4"
            strokeLinecap="round"
          />
          {/* Brushed silver ferrule */}
          <rect
            x="16"
            y="23.5"
            width="12"
            height="10.5"
            rx="1.2"
            fill="#D4DAE4"
            stroke="var(--pk-tool-stroke)"
            strokeWidth="1.25"
          />
          <line x1="16.4" y1="27.2" x2="27.6" y2="27.2" stroke="rgba(0,0,0,0.2)" strokeWidth="1" />
          <line x1="16.4" y1="30.5" x2="27.6" y2="30.5" stroke="rgba(0,0,0,0.2)" strokeWidth="1" />
          {/* Lacquered color-dipped brush handle */}
          <path
            d="M16.2 34 L27.8 34 L28.8 126 L15.2 126 Z"
            fill={tipColor}
            fillOpacity={paintOpacity}
            stroke="var(--pk-tool-stroke)"
            strokeWidth="1.35"
            strokeLinejoin="round"
          />
          <BarrelShadingOverlay x={16} y={34.5} width={12} height={91} />
        </>
      );

    case StrokeTool.AIRBRUSH:
      return (
        <>
          {/* Soft mist fan above metallic spray nozzle */}
          <circle cx="22" cy="7" r="2.2" fill={tipColor} fillOpacity={paintOpacity * 0.48} />
          <circle cx="17.2" cy="10" r="1.5" fill={tipColor} fillOpacity={paintOpacity * 0.38} />
          <circle cx="26.8" cy="10" r="1.5" fill={tipColor} fillOpacity={paintOpacity * 0.38} />
          <circle cx="22" cy="11.2" r="1.7" fill={tipColor} fillOpacity={paintOpacity * 0.7} />
          {/* Chrome nozzle cone */}
          <polygon
            points="19.8,14 24.2,14 27.6,24 16.4,24"
            fill="#CFD6E2"
            stroke="var(--pk-tool-stroke)"
            strokeWidth="1.25"
            strokeLinejoin="round"
          />
          {/* Body + side paint cup */}
          <rect
            x="16.2"
            y="24"
            width="11.6"
            height="102"
            rx="2"
            fill={`url(#${gradId})`}
            stroke="var(--pk-tool-stroke)"
            strokeWidth="1.35"
          />
          <rect x="16.8" y="29" width="10.4" height="96" fill={tipColor} fillOpacity={paintOpacity} />
          <BarrelShadingOverlay x={16.8} y={29} width={10.4} height={96} />
          <path
            d="M27.8 31 L34.2 29 L33.2 39 L27.8 37 Z"
            fill={tipColor}
            fillOpacity={paintOpacity}
            stroke="var(--pk-tool-stroke)"
            strokeWidth="1.25"
            strokeLinejoin="round"
          />
        </>
      );

    case StrokeTool.SMUDGE:
      return (
        <>
          {/* Paper blending stump (tortillon) with rolled spiral paper shading */}
          <polygon
            points="22,5 14.5,27 29.5,27"
            fill="#EAE6DC"
            stroke="var(--pk-tool-stroke)"
            strokeWidth="1.3"
            strokeLinejoin="round"
          />
          <polygon points="22,5 18.4,16.5 25.6,16.5" fill="#788296" fillOpacity="0.65" />
          <path
            d="M14.5 27 L29.5 27 L30.5 126 L13.5 126 Z"
            fill="#F4F1EA"
            stroke="var(--pk-tool-stroke)"
            strokeWidth="1.35"
            strokeLinejoin="round"
          />
          {/* Spiral rolled-paper lines */}
          <path
            d="M14.8 31 L29.4 36 M14.6 41 L29.6 46 M14.4 51 L29.8 56 M14.2 61 L30 66 M14 71 L30.2 76"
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
            d="M22 3.5 L23.5 8.8 L28.8 10.2 L23.5 11.6 L22 17 L20.5 11.6 L15.2 10.2 L20.5 8.8 Z"
            fill={tipColor}
            fillOpacity={Math.max(0.85, paintOpacity)}
            stroke="var(--pk-tool-stroke)"
            strokeWidth="1.05"
            strokeLinejoin="round"
          />
          <circle cx="14.2" cy="18" r="1.4" fill={tipColor} fillOpacity="0.72" />
          <circle cx="29.8" cy="17.5" r="1.2" fill={tipColor} fillOpacity="0.72" />
          <path
            d="M17.2 21 L26.8 21 L28.8 126 L15.2 126 Z"
            fill={tipColor}
            fillOpacity={paintOpacity}
            stroke="var(--pk-tool-stroke)"
            strokeWidth="1.35"
            strokeLinejoin="round"
          />
          <BarrelShadingOverlay x={16.2} y={22} width={11.6} height={103} />
          <circle cx="20" cy="31" r="1.3" fill="rgba(255,255,255,0.9)" />
          <circle cx="24.5" cy="38" r="1.1" fill="rgba(255,255,255,0.85)" />
          <circle cx="19.5" cy="45" r="1" fill="rgba(255,255,255,0.8)" />
          <circle cx="23.8" cy="54" r="1.2" fill="rgba(255,255,255,0.75)" />
        </>
      );

    case StrokeTool.NEON:
      return (
        <>
          {/* Outer neon halo around glowing bulb tip */}
          <ellipse cx="22" cy="13.5" rx="9" ry="8.5" fill={tipColor} fillOpacity="0.32" />
          <path
            d="M17.2 22 L17.2 13 C17.2 8.2 26.8 8.2 26.8 13 L26.8 22 Z"
            fill={tipColor}
            fillOpacity="0.96"
            stroke="var(--pk-tool-stroke)"
            strokeWidth="1.2"
          />
          <path
            d="M20.1 19 L20.1 13.2 C20.1 11.1 23.9 11.1 23.9 13.2 L23.9 19 Z"
            fill="#FFFFFF"
            fillOpacity="0.92"
          />
          <rect
            x="14.2"
            y="22"
            width="15.6"
            height="104"
            rx="2"
            fill="#20232E"
            stroke="var(--pk-tool-stroke)"
            strokeWidth="1.35"
          />
          <rect x="15" y="29" width="14" height="22" fill={tipColor} fillOpacity="0.94" />
          <rect x="19.5" y="29" width="5" height="22" fill="#FFFFFF" fillOpacity="0.45" />
          <rect x="20.6" y="51" width="2.8" height="74" fill={tipColor} fillOpacity="0.82" />
        </>
      );

    case StrokeTool.RAINBOW:
      return (
        <>
          {/* Multi-band rainbow tip */}
          <path
            d="M16.2 22 L18.4 9.5 C19.4 7 24.6 7 25.6 9.5 L27.8 22 Z"
            fill="#FF595E"
            stroke="var(--pk-tool-stroke)"
            strokeWidth="1.25"
            strokeLinejoin="round"
          />
          <rect x="17.4" y="12.2" width="9.2" height="3.2" fill="#FFCA3A" />
          <rect x="16.9" y="15.4" width="10.2" height="3.2" fill="#8AC926" />
          <rect x="16.5" y="18.6" width="11" height="3.4" fill="#1982C4" />
          <rect
            x="14.6"
            y="22"
            width="14.8"
            height="104"
            rx="2"
            fill={`url(#${gradId})`}
            stroke="var(--pk-tool-stroke)"
            strokeWidth="1.35"
          />
          <rect x="15.3" y="28" width="13.4" height="5" fill="#FF595E" />
          <rect x="15.3" y="33" width="13.4" height="5" fill="#FFCA3A" />
          <rect x="15.3" y="38" width="13.4" height="5" fill="#8AC926" />
          <rect x="15.3" y="43" width="13.4" height="5" fill="#1982C4" />
          <rect x="15.3" y="48" width="13.4" height="5" fill="#6A4C93" />
        </>
      );

    case StrokeTool.SPLATTER:
      return (
        <>
          {/* Flung paint droplets above fan-bristle flick brush */}
          <circle cx="15" cy="8" r="2.1" fill={tipColor} fillOpacity={paintOpacity} />
          <circle cx="22.5" cy="5.8" r="1.6" fill={tipColor} fillOpacity={paintOpacity} />
          <circle cx="29.5" cy="8.8" r="2.3" fill={tipColor} fillOpacity={paintOpacity} />
          <circle cx="19" cy="11.2" r="1.2" fill={tipColor} fillOpacity={paintOpacity * 0.8} />
          <circle cx="26.2" cy="11.6" r="1.1" fill={tipColor} fillOpacity={paintOpacity * 0.8} />
          {/* Fan bristle head */}
          <path
            d="M12.2 16 L31.8 16 L26.6 26 L17.4 26 Z"
            fill={tipColor}
            fillOpacity={Math.max(0.78, paintOpacity)}
            stroke="var(--pk-tool-stroke)"
            strokeWidth="1.25"
            strokeLinejoin="round"
          />
          <line x1="17" y1="16.5" x2="19.5" y2="25.5" stroke="rgba(255,255,255,0.4)" strokeWidth="1" />
          <line x1="22" y1="16.5" x2="22" y2="25.5" stroke="rgba(255,255,255,0.4)" strokeWidth="1" />
          <line x1="27" y1="16.5" x2="24.5" y2="25.5" stroke="rgba(255,255,255,0.4)" strokeWidth="1" />
          <rect
            x="16.8"
            y="26"
            width="10.4"
            height="6.5"
            fill="#CFD6E2"
            stroke="var(--pk-tool-stroke)"
            strokeWidth="1.25"
          />
          <path
            d="M16.5 32.5 L27.5 32.5 L28.5 126 L15.5 126 Z"
            fill={tipColor}
            fillOpacity={paintOpacity}
            stroke="var(--pk-tool-stroke)"
            strokeWidth="1.35"
            strokeLinejoin="round"
          />
          <BarrelShadingOverlay x={16.5} y={33} width={11} height={92} />
        </>
      );

    case StrokeTool.ERASER:
    default:
      return (
        <>
          <path
            d="M13.5 26 L13.5 13 C13.5 9.2 16.5 7 20.5 7 L23.5 7 C27.5 7 30.5 9.2 30.5 13 L30.5 26 Z"
            fill="var(--pk-tool-eraser-tip)"
            stroke="var(--pk-tool-stroke)"
            strokeWidth="1.35"
            strokeLinejoin="round"
          />
          <rect x="16" y="10.5" width="3.2" height="12" rx="1.6" fill="var(--pk-tool-sheen)" />
          <rect
            x="13"
            y="26"
            width="18"
            height="100"
            rx="1.5"
            fill={`url(#${gradId})`}
            stroke="var(--pk-tool-stroke)"
            strokeWidth="1.35"
          />
          <rect x="13.7" y="26.8" width="16.6" height="8" fill="var(--pk-tool-eraser-band)" />
        </>
      );
  }
};

/**
 * Physical straightedge ruler icon for the toolbar (inspired by Flow's machined metal ruler).
 * Extends to y=126 so it never clips awkwardly when lifted out.
 */
export const RulerToolArtwork: React.FC<{ active: boolean }> = ({ active }) => (
  <>
    <rect
      x="9.5"
      y="8"
      width="25"
      height="118"
      rx="3.5"
      fill={active ? 'var(--notes-gold)' : 'var(--pk-tool-ruler-bg, #3a3d46)'}
      stroke="var(--pk-tool-stroke)"
      strokeWidth="1.35"
    />
    {/* Subtle machined metallic ridge lines */}
    <rect
      x="18.5"
      y="9"
      width="7"
      height="116"
      fill={active ? 'rgba(255,255,255,0.18)' : 'rgba(255,255,255,0.08)'}
    />
    {/* Left & right graduation tick marks */}
    {[16, 22, 28, 34, 40, 46, 52, 58, 64, 70, 76, 82, 88].map((y, idx) => {
      const major = idx % 2 === 0;
      const tickLen = major ? 6.5 : 3.8;
      const stroke = active ? 'rgba(28, 28, 30, 0.78)' : 'rgba(255, 255, 255, 0.72)';
      return (
        <React.Fragment key={y}>
          <line
            x1="10.2"
            y1={y}
            x2={10.2 + tickLen}
            y2={y}
            stroke={stroke}
            strokeWidth={major ? 1.35 : 1}
            strokeLinecap="round"
          />
          <line
            x1="33.8"
            y1={y}
            x2={33.8 - tickLen}
            y2={y}
            stroke={stroke}
            strokeWidth={major ? 1.35 : 1}
            strokeLinecap="round"
          />
        </React.Fragment>
      );
    })}
  </>
);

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
