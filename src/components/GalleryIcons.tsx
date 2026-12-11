import React from 'react';
import {
  Car,
  FilePlus2,
  Flower2,
  FolderPlus,
  Headphones,
  IceCreamCone,
  LayoutGrid,
  Library,
  Link2,
  Palette,
  PartyPopper,
  PawPrint,
  Rocket,
  Shapes,
  Trees,
  Users,
  WandSparkles,
} from 'lucide-react';
import { CUSTOM_TEMPLATES_CATEGORY_ID } from '../lib/customPacks';
import { INCLUDE_POKEMON, type SheetCategory } from '../types/sheets';

export const CollageIcon: React.FC<{ size?: number }> = ({ size = 14 }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <rect x="4" y="5" width="11" height="13" rx="1.8" transform="rotate(-9 9.5 11.5)" />
    <rect
      x="10"
      y="6.5"
      width="10.5"
      height="12.5"
      rx="1.8"
      fill="var(--saved-layout-icon-bg, var(--surface))"
      transform="rotate(9 15.25 12.75)"
    />
  </svg>
);

export const PokeballIcon: React.FC<{ size?: number }> = ({ size = 14 }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <circle cx="12" cy="12" r="9.5" />
    <line x1="2.5" y1="12" x2="9" y2="12" />
    <line x1="15" y1="12" x2="21.5" y2="12" />
    <circle cx="12" cy="12" r="3" />
  </svg>
);

export const CategoryIcon: React.FC<{ id: SheetCategory; isRemoteCustom?: boolean }> = ({
  id,
  isRemoteCustom,
}) => {
  switch (id) {
    case 'all':
      return <LayoutGrid size={14} aria-hidden="true" />;
    case 'animals':
      return <PawPrint size={14} aria-hidden="true" />;
    case 'vehicles':
      return <Car size={14} aria-hidden="true" />;
    case 'patterns':
      return <Flower2 size={14} aria-hidden="true" />;
    case 'holidays':
      return <PartyPopper size={14} aria-hidden="true" />;
    case 'nature':
      return <Trees size={14} aria-hidden="true" />;
    case 'food':
      return <IceCreamCone size={14} aria-hidden="true" />;
    case 'space':
      return <Rocket size={14} aria-hidden="true" />;
    case 'people':
      return <Users size={14} aria-hidden="true" />;
    case 'everyday':
      return <Headphones size={14} aria-hidden="true" />;
    case 'mythical':
      return <WandSparkles size={14} aria-hidden="true" />;
    case 'pokemon':
      return INCLUDE_POKEMON ? <PokeballIcon size={14} /> : <Shapes size={14} aria-hidden="true" />;
    case 'shapes':
      return <Shapes size={14} aria-hidden="true" />;
    case 'open-archive':
      return <Library size={14} aria-hidden="true" />;
    case 'pastelki':
      return <Palette size={14} aria-hidden="true" />;
    default:
      if (id === CUSTOM_TEMPLATES_CATEGORY_ID) {
        return <FilePlus2 size={14} aria-hidden="true" />;
      }
      return isRemoteCustom ? (
        <Link2 size={14} aria-hidden="true" />
      ) : (
        <FolderPlus size={14} aria-hidden="true" />
      );
  }
};
