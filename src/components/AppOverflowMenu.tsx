import React from 'react';
import {
  BookmarkPlus,
  BookOpen,
  Download,
  FilePlus2,
  FlaskConical,
  ImagePlus,
  Info,
  Palette,
  PenTool,
  Play,
  Printer,
  RotateCcw,
  Settings,
  Smartphone,
  Trash2,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { useI18n } from '../lib/i18n';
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
  onOpenSettings: () => void;
  onOpenGuide: () => void;
  onOpenAbout: () => void;
  onOpenBeta?: () => void;
  onOpenDevLab?: () => void;
  onSaveDevColoredPreview?: () => void;
  savingDevColoredPreview?: boolean;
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
  onOpenSettings,
  onOpenGuide,
  onOpenAbout,
  onOpenBeta,
  onOpenDevLab,
  onSaveDevColoredPreview,
  savingDevColoredPreview = false,
  onClearPage,
  onDeletePage,
}) => {
  const { t } = useI18n();

  return (
    <div
      className="ios-popover menu-popover"
      role="menu"
      onPointerDown={(e) => e.stopPropagation()}
    >
      {/* Compact icon-only quick actions row: Save, Print, Import */}
      <div className="menu-icon-row" role="group" aria-label={t('menu.quickActions')}>
        <button
          type="button"
          className="menu-icon-tile"
          role="menuitem"
          aria-label={t('nav.saveImage')}
          title={t('nav.saveImageHint')}
          {...saveButtonBindProps}
        >
          <Download size={18} />
        </button>
        <button
          type="button"
          className="menu-icon-tile"
          role="menuitem"
          aria-label={t('menu.print')}
          title={t('menu.printHint')}
          onClick={(e) => onPrint(getElementAnchor(e.currentTarget))}
        >
          <Printer size={18} />
        </button>
        <button
          type="button"
          className="menu-icon-tile"
          role="menuitem"
          aria-label={t('menu.importImage')}
          title={t('menu.importImage')}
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
        <span>{t('menu.blankPage')}</span>
      </button>

      <button
        type="button"
        className="menu-item"
        role="menuitem"
        disabled={totalSteps === 0}
        onClick={onToggleReplay}
      >
        <Play size={17} />
        <span className="menu-item-label">
          {isReplaying ? t('menu.stopReplay') : t('menu.replay')}
        </span>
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
        <span>{savingTemplate ? t('common.saving') : t('menu.saveAsTemplate')}</span>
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
        <span className="menu-item-label">{t('menu.pencilOnly')}</span>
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
        <span className="menu-item-label">{t('menu.sounds')}</span>
        <span className={`menu-switch ${soundEnabled ? 'on' : ''}`} aria-hidden="true" />
      </button>

      <button
        type="button"
        className="menu-item"
        role="menuitem"
        onClick={onOpenSettings}
      >
        <Settings size={17} />
        <span className="menu-item-label">{t('menu.settings')}</span>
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
          <span className="menu-item-label">{t('menu.getTheApp')}</span>
          <span className="menu-beta-tag">{t('common.beta')}</span>
        </button>
      )}

      {onSaveDevColoredPreview && (
        <button
          type="button"
          className="menu-item menu-dev-item"
          role="menuitem"
          disabled={savingDevColoredPreview || totalSteps === 0 || isReplaying}
          onClick={onSaveDevColoredPreview}
        >
          <Palette size={17} />
          <span className="menu-item-label">
            {/* i18n-ignore-next-line */}
            {savingDevColoredPreview ? 'Saving Preview...' : 'Save Colored Preview'}
          </span>
          {/* i18n-ignore-next-line */}
          <span className="menu-dev-tag">DEV</span>
        </button>
      )}

      {onOpenDevLab && (
        <button
          type="button"
          className="menu-item menu-dev-item"
          role="menuitem"
          onClick={onOpenDevLab}
        >
          <FlaskConical size={17} />
          {/* i18n-ignore-next-line */}
          <span className="menu-item-label">Dev Lab</span>
          {/* i18n-ignore-next-line */}
          <span className="menu-dev-tag">DEV</span>
        </button>
      )}

      <div className="menu-footer-row">
        <button
          type="button"
          className="menu-footer-btn"
          role="menuitem"
          onClick={onOpenGuide}
        >
          <BookOpen size={15} />
          <span>{t('menu.guide')}</span>
        </button>
        <button
          type="button"
          className="menu-footer-btn"
          role="menuitem"
          onClick={onOpenAbout}
        >
          <Info size={15} />
          <span>{t('menu.about')}</span>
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
        <span>{t('menu.clearPage')}</span>
      </button>

      <button
        type="button"
        className="menu-item danger"
        role="menuitem"
        disabled={!canDeletePage}
        onClick={onDeletePage}
      >
        <Trash2 size={17} />
        <span>{t('menu.deletePage')}</span>
      </button>
    </div>
  );
};
