import React, { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { useI18n } from '../lib/i18n';

export interface ConfirmDialogProps {
  title: string;
  message: string;
  confirmLabel: string;
  cancelLabel?: string;
  destructive?: boolean;
  dontAskAgainLabel?: string;
  onConfirm: (opts: { dontAskAgain: boolean }) => void;
  onCancel: () => void;
}

/**
 * In-app confirmation modal that replaces native `window.confirm()`.
 * Avoids browsers' "Prevent this page from creating additional dialogs" checkbox,
 * which silently returns `false` and permanently blocks delete actions for the tab.
 */
export const ConfirmDialog: React.FC<ConfirmDialogProps> = ({
  title,
  message,
  confirmLabel,
  cancelLabel,
  destructive = true,
  dontAskAgainLabel,
  onConfirm,
  onCancel,
}) => {
  const { t } = useI18n();
  const [dontAskAgain, setDontAskAgain] = useState(false);
  const confirmBtnRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    confirmBtnRef.current?.focus();
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        onCancel();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [onCancel]);

  return (
    <div
      className="category-modal-backdrop confirm-dialog-backdrop"
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="confirm-dialog-title"
      aria-describedby="confirm-dialog-message"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          onCancel();
        }
      }}
    >
      <div className="category-modal confirm-dialog-card">
        <div className="category-modal-header confirm-dialog-header">
          <h3 id="confirm-dialog-title">{title}</h3>
          <button
            type="button"
            className="icon-btn"
            aria-label={t('common.close')}
            onClick={onCancel}
          >
            <X size={18} />
          </button>
        </div>

        <p id="confirm-dialog-message" className="confirm-dialog-message">
          {message}
        </p>

        {dontAskAgainLabel && (
          <label className="confirm-dialog-checkbox">
            <input
              type="checkbox"
              checked={dontAskAgain}
              onChange={(e) => setDontAskAgain(e.target.checked)}
            />
            <span>{dontAskAgainLabel}</span>
          </label>
        )}

        <div className="confirm-dialog-actions">
          <button type="button" className="confirm-dialog-cancel-btn" onClick={onCancel}>
            {cancelLabel ?? t('common.cancel')}
          </button>
          <button
            ref={confirmBtnRef}
            type="button"
            className={`confirm-dialog-confirm-btn ${destructive ? 'is-destructive' : ''}`}
            onClick={() => onConfirm({ dontAskAgain })}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
};
