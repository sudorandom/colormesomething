import React from 'react';
import {
  BookmarkPlus,
  Download,
  FilePlus2,
  ImagePlus,
  Info,
  PenTool,
  Play,
  Printer,
  RotateCcw,
  Smartphone,
  Sparkles,
  Trash2,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { getElementAnchor, type PopoverAnchor } from '../lib/nativeBridge';

export interface AppOverflowMenuProps {
  saveButtonBindProps: React.ButtonHTMLAttributes<HTMLButtonElement>;
  totalSteps: number;
  isReplaying: boolean;
  savingTemplate: boolean;
  pencilOnly: boolean;
  soundEnabled: boolean;
  canDeletePage: boolean;
  onPrint: (anchor?: PopoverAnchor) => void;
  onImportImage: () => void;
  onNewBlankPage: () => void;
  onToggleReplay: () => void;
  onSaveAsTemplate: () => void;
  onTogglePencilOnly: () => void;
  onToggleSound: () => void;
  onOpenAbout: () => void;
  onOpenCredits: () => void;
  onOpenBeta?: () => void;
  onClearPage: () => void;
  onDeletePage: () => void;
}

export const AppOverflowMenu: React.FC<AppOverflowMenuProps> = ({
  saveButtonBindProps,
  totalSteps,
  isReplaying,
  savingTemplate,
  pencilOnly,
  soundEnabled,
  canDeletePage,
  onPrint,
  onImportImage,
  onNewBlankPage,
  onToggleReplay,
  onSaveAsTemplate,
  onTogglePencilOnly,
  onToggleSound,
  onOpenAbout,
  onOpenCredits,
  onOpenBeta,
  onClearPage,
  onDeletePage,
}) => {
  return (
    <div
      className="ios-popover menu-popover"
      role="menu"
      onPointerDown={(e) => e.stopPropagation()}
    >
      {/* Compact icon-only quick actions row: Save, Print, Import */}
      <div className="menu-icon-row" role="group" aria-label="Quick actions">
        <button
          type="button"
          className="menu-icon-tile"
          role="menuitem"
          aria-label="Save Image"
          title="Save Image (Cmd+S, hold or right-click for formats)"
          {...saveButtonBindProps}
        >
          <Download size={18} />
        </button>
        <button
          type="button"
          className="menu-icon-tile"
          role="menuitem"
          aria-label="Print"
          title="Print (Cmd+P)"
          onClick={(e) => onPrint(getElementAnchor(e.currentTarget))}
        >
          <Printer size={18} />
        </button>
        <button
          type="button"
          className="menu-icon-tile"
          role="menuitem"
          aria-label="Import Image"
          title="Import Image"
          onClick={onImportImage}
        >
          <ImagePlus size={18} />
        </button>
      </div>

      <div className="menu-divider" />

      <button
        type="button"
        className="menu-item"
        role="menuitem"
        onClick={onNewBlankPage}
      >
        <FilePlus2 size={17} />
        <span>Blank Page</span>
      </button>

      <button
        type="button"
        className="menu-item"
        role="menuitem"
        disabled={totalSteps === 0}
        onClick={onToggleReplay}
      >
        <Play size={17} />
        <span className="menu-item-label">{isReplaying ? 'Stop Replay' : 'Replay'}</span>
        {!isReplaying && totalSteps > 0 && <span className="menu-item-badge">{totalSteps}</span>}
      </button>

      <button
        type="button"
        className="menu-item"
        role="menuitem"
        disabled={totalSteps === 0 || isReplaying || savingTemplate}
        onClick={onSaveAsTemplate}
      >
        <BookmarkPlus size={17} />
        <span>{savingTemplate ? 'Saving...' : 'Save as Template'}</span>
      </button>

      <div className="menu-divider" />

      <button
        type="button"
        className="menu-item menu-toggle-item"
        role="menuitemcheckbox"
        aria-checked={pencilOnly}
        onClick={onTogglePencilOnly}
      >
        <PenTool size={17} />
        <span className="menu-item-label">Pencil Only</span>
        <span className={`menu-switch ${pencilOnly ? 'on' : ''}`} aria-hidden="true" />
      </button>

      <button
        type="button"
        className="menu-item menu-toggle-item"
        role="menuitemcheckbox"
        aria-checked={soundEnabled}
        onClick={onToggleSound}
      >
        {soundEnabled ? <Volume2 size={17} /> : <VolumeX size={17} />}
        <span className="menu-item-label">Sounds</span>
        <span className={`menu-switch ${soundEnabled ? 'on' : ''}`} aria-hidden="true" />
      </button>

      <div className="menu-divider" />

      {onOpenBeta && (
        <button
          type="button"
          className="menu-item menu-beta-item"
          role="menuitem"
          onClick={onOpenBeta}
        >
          <Smartphone size={17} />
          <span className="menu-item-label">Get the App</span>
          <span className="menu-beta-tag">Beta</span>
        </button>
      )}

      <div className="menu-footer-row">
        <button
          type="button"
          className="menu-footer-btn"
          role="menuitem"
          onClick={onOpenAbout}
        >
          <Info size={15} />
          <span>About</span>
        </button>
        <button
          type="button"
          className="menu-footer-btn"
          role="menuitem"
          onClick={onOpenCredits}
        >
          <Sparkles size={15} />
          <span>Credits</span>
        </button>
      </div>

      <button
        type="button"
        className="menu-item danger"
        role="menuitem"
        disabled={totalSteps === 0 || isReplaying}
        onClick={onClearPage}
      >
        <RotateCcw size={17} />
        <span>Clear Page</span>
      </button>

      <button
        type="button"
        className="menu-item danger"
        role="menuitem"
        disabled={!canDeletePage}
        onClick={onDeletePage}
      >
        <Trash2 size={17} />
        <span>Delete Page</span>
      </button>
    </div>
  );
};
