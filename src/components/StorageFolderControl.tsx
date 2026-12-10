import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ChevronDown,
  CloudDownload,
  FolderOpen,
  RefreshCw,
  RotateCcw,
} from 'lucide-react';
import {
  getElementAnchor,
  type NativeStorageLocation,
  type PopoverAnchor,
} from '../lib/nativeBridge';

export interface StorageFolderControlProps {
  storageLocation: NativeStorageLocation;
  storageBusy?: boolean;
  onPickStorageFolder?: (anchor?: PopoverAnchor) => void;
  onResetStorageFolder?: () => void;
  onRefreshStorage?: () => void;
}

export const StorageFolderControl: React.FC<StorageFolderControlProps> = ({
  storageLocation,
  storageBusy = false,
  onPickStorageFolder,
  onResetStorageFolder,
  onRefreshStorage,
}) => {
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!menuOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (menuRef.current?.contains(target)) return;
      setMenuOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setMenuOpen(false);
      }
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [menuOpen]);

  return (
    <div className="storage-folder-controls" ref={menuRef}>
      <button
        ref={triggerRef}
        type="button"
        className={`storage-folder-pill${!storageLocation.available ? ' is-unavailable' : ''}`}
        disabled={storageBusy}
        aria-expanded={menuOpen}
        aria-haspopup="menu"
        title={`Storage folder: ${storageLocation.label}`}
        onClick={() => setMenuOpen((open) => !open)}
      >
        {storageLocation.available ? <FolderOpen size={14} /> : <AlertTriangle size={14} />}
        <span className="storage-folder-pill-label">{storageLocation.label}</span>
        <ChevronDown size={13} className="storage-folder-pill-caret" />
      </button>
      {storageLocation.isCustom && onRefreshStorage && (
        <button
          type="button"
          className={`storage-refresh-btn${storageBusy ? ' is-spinning' : ''}`}
          disabled={storageBusy}
          title="Refresh folder"
          aria-label="Refresh folder"
          onClick={() => onRefreshStorage()}
        >
          <RefreshCw size={13} />
        </button>
      )}
      {(storageLocation.pendingDownloads ?? 0) > 0 && (
        <span className="storage-sync-note" role="status">
          <CloudDownload size={13} />
          <span>Downloading {storageLocation.pendingDownloads} from iCloud...</span>
        </span>
      )}
      {menuOpen && (
        <div className="storage-folder-menu" role="menu">
          <div className="storage-folder-menu-header">
            <div className="storage-folder-menu-title">{storageLocation.label}</div>
            <div className="storage-folder-menu-sub">
              {storageLocation.available
                ? 'Drawings save here as PNG files you can open or sync anywhere.'
                : 'This folder is currently unavailable. Edits stay safe on this device.'}
            </div>
          </div>
          {onPickStorageFolder && (
            <button
              type="button"
              role="menuitem"
              className="storage-folder-menu-item"
              disabled={storageBusy}
              onClick={() => {
                const anchor = triggerRef.current
                  ? getElementAnchor(triggerRef.current)
                  : undefined;
                setMenuOpen(false);
                onPickStorageFolder(anchor);
              }}
            >
              <FolderOpen size={15} />
              <span>Choose Folder...</span>
            </button>
          )}
          {storageLocation.isCustom && onResetStorageFolder && (
            <button
              type="button"
              role="menuitem"
              className="storage-folder-menu-item"
              disabled={storageBusy}
              onClick={() => {
                setMenuOpen(false);
                onResetStorageFolder();
              }}
            >
              <RotateCcw size={15} />
              <span>Use Default Storage</span>
            </button>
          )}
        </div>
      )}
    </div>
  );
};
