import React, { useCallback, useEffect, useRef, useState } from 'react';
import { FolderPlus, Link2, Loader2, Upload, X } from 'lucide-react';
import {
  buildSheetsFromFiles,
  fetchRemoteCategoryPack,
  formatSkippedImportFilesMessage,
  formatTemplateImportProgressLabel,
  humanizeFilename,
  isImportAbortError,
  SAMPLE_GITHUB_PACK_PRESETS,
  slugifyCategoryId,
  type CustomCategory,
  type SkippedImportFile,
  type TemplateImportProgress,
} from '../lib/customPacks';
import { reportAppError } from '../lib/errorReporter';
import { TEMPLATE_IMPORT_ACCEPT } from '../lib/importFormats';

export interface CategoryCreatorModalProps {
  open: boolean;
  onClose: () => void;
  onSaveCustomCategory: (cat: CustomCategory) => Promise<void> | void;
  onCategoryCreated: (categoryId: string) => void;
  onSkippedFilesMessage: (message: string) => void;
}

export const CategoryCreatorModal: React.FC<CategoryCreatorModalProps> = ({
  open,
  onClose,
  onSaveCustomCategory,
  onCategoryCreated,
  onSkippedFilesMessage,
}) => {
  const [creatorMode, setCreatorMode] = useState<'local' | 'url'>('local');
  const [packName, setPackName] = useState('');
  const [packUrl, setPackUrl] = useState('');
  const [selectedFiles, setSelectedFiles] = useState<File[]>([]);
  const [busy, setBusy] = useState(false);
  const [packError, setPackError] = useState<string | null>(null);
  const [localImportProgress, setLocalImportProgress] = useState<TemplateImportProgress | null>(null);
  const localCatFilesRef = useRef<HTMLInputElement>(null);
  const localAbortRef = useRef<AbortController | null>(null);
  const requestIdRef = useRef(0);

  const resetAndClose = useCallback(() => {
    requestIdRef.current += 1;
    if (localAbortRef.current) {
      localAbortRef.current.abort();
      localAbortRef.current = null;
    }
    if (localCatFilesRef.current) {
      localCatFilesRef.current.value = '';
    }
    setBusy(false);
    setLocalImportProgress(null);
    setCreatorMode('local');
    setPackName('');
    setPackUrl('');
    setSelectedFiles([]);
    setPackError(null);
    onClose();
  }, [onClose]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        resetAndClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [open, resetAndClose]);

  if (!open) return null;

  const canSubmit =
    !busy && (creatorMode === 'local' ? selectedFiles.length > 0 : packUrl.trim().length > 0);

  const handlePickLocalFiles = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.currentTarget.files;
    if (!files || files.length === 0) return;
    // Keep input value intact until submission/reset so iOS WKWebView preserves temp file handles
    setSelectedFiles(Array.from(files));
    setPackError(null);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (creatorMode === 'local') {
      if (selectedFiles.length === 0) {
        setPackError('Choose at least one image first.');
        return;
      }
      const label = packName.trim() || 'My Category';
      const id = slugifyCategoryId(label);
      const pendingTitles = selectedFiles.map((f) => humanizeFilename(f.name) || 'Custom Page');
      const reqId = ++requestIdRef.current;
      const controller = new AbortController();
      if (localAbortRef.current) {
        localAbortRef.current.abort();
      }
      localAbortRef.current = controller;
      setBusy(true);
      setPackError(null);
      setLocalImportProgress({
        completed: 0,
        total: selectedFiles.length,
        currentTitle: pendingTitles[0],
        stage: 'analyzing',
        pendingTitles,
        targetCategoryId: id,
      });
      await new Promise<void>((resolve) => window.setTimeout(resolve, 24));
      if (requestIdRef.current !== reqId || controller.signal.aborted) return;
      const failedFiles: SkippedImportFile[] = [];
      try {
        const sheets = await buildSheetsFromFiles(
          id,
          selectedFiles,
          (progress) => {
            if (requestIdRef.current === reqId) {
              setLocalImportProgress(progress);
            }
          },
          controller.signal,
          {
            onFileError: (file, err) => {
              const detail =
                err instanceof Error && err.message ? err.message : 'Unsupported or unreadable file';
              failedFiles.push({ name: file.name || 'file', detail });
              reportAppError('Category Import', err);
            },
          },
        );
        if (requestIdRef.current !== reqId || controller.signal.aborted) return;
        const now = Date.now();
        const created: CustomCategory = {
          id,
          label,
          createdAtMs: now,
          updatedAtMs: now,
          sheets,
        };
        await onSaveCustomCategory(created);
        if (requestIdRef.current !== reqId || controller.signal.aborted) return;
        onCategoryCreated(created.id);
        resetAndClose();
        const skippedMsg = formatSkippedImportFilesMessage(failedFiles);
        if (skippedMsg) onSkippedFilesMessage(skippedMsg);
      } catch (err) {
        if (isImportAbortError(err) || requestIdRef.current !== reqId) return;
        const detail =
          err instanceof Error && err.message ? err.message : 'Could not read those files.';
        setPackError(`Could not import files: ${detail}`);
        reportAppError('Category Import', err);
      } finally {
        if (localAbortRef.current === controller) {
          localAbortRef.current = null;
        }
        if (requestIdRef.current === reqId) {
          setBusy(false);
          setLocalImportProgress(null);
        }
      }
      return;
    }

    if (!packUrl.trim()) {
      setPackError('Paste a link to a folder of images.');
      return;
    }
    const reqId = ++requestIdRef.current;
    setBusy(true);
    setPackError(null);
    try {
      const created = await fetchRemoteCategoryPack(packUrl, packName);
      if (requestIdRef.current !== reqId) return;
      await onSaveCustomCategory(created);
      if (requestIdRef.current !== reqId) return;
      onCategoryCreated(created.id);
      resetAndClose();
    } catch (err) {
      if (requestIdRef.current !== reqId) return;
      setPackError(err instanceof Error ? err.message : 'Could not load images from that link.');
    } finally {
      if (requestIdRef.current === reqId) {
        setBusy(false);
      }
    }
  };

  return (
    <div
      className="category-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="new-category-title"
      onClick={resetAndClose}
    >
      <form
        className="category-modal"
        onClick={(e) => e.stopPropagation()}
        onSubmit={handleSubmit}
      >
        <div className="category-modal-header">
          <h2 id="new-category-title" className="category-modal-title">
            New Category
          </h2>
          <button
            type="button"
            className="ios-close-circle"
            onClick={resetAndClose}
            aria-label="Close"
          >
            <X size={14} />
          </button>
        </div>

        <div className="category-modal-body">
          <label className="category-modal-field">
            <span className="category-modal-label">Name</span>
            <input
              type="text"
              className="custom-pack-input"
              value={packName}
              onChange={(e) => setPackName(e.target.value)}
              placeholder="e.g. Dinosaurs, Family Photos"
              autoFocus
            />
          </label>

          <div className="category-modal-field">
            <span className="category-modal-label">Images</span>
            <div className="custom-pack-mode-tabs category-modal-tabs" role="tablist">
              <button
                type="button"
                role="tab"
                aria-selected={creatorMode === 'local'}
                className={`custom-pack-mode-btn ${creatorMode === 'local' ? 'active' : ''}`}
                onClick={() => {
                  setCreatorMode('local');
                  setPackError(null);
                }}
              >
                <FolderPlus size={14} />
                <span>From Files</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={creatorMode === 'url'}
                className={`custom-pack-mode-btn ${creatorMode === 'url' ? 'active' : ''}`}
                onClick={() => {
                  setCreatorMode('url');
                  setPackError(null);
                }}
              >
                <Link2 size={14} />
                <span>From Link</span>
              </button>
            </div>
          </div>

          {creatorMode === 'local' ? (
            <div className="category-modal-picker">
              <input
                ref={localCatFilesRef}
                type="file"
                multiple
                accept={TEMPLATE_IMPORT_ACCEPT}
                style={{ display: 'none' }}
                onChange={handlePickLocalFiles}
              />
              <button
                type="button"
                className="category-modal-file-btn"
                onClick={() => localCatFilesRef.current?.click()}
              >
                <Upload size={16} />
                <span>
                  {selectedFiles.length > 0
                    ? `${selectedFiles.length} file${selectedFiles.length === 1 ? '' : 's'} chosen · Change`
                    : 'Choose Files'}
                </span>
              </button>
              <span className="custom-pack-hint">
                Supports images, SVG, PDF, PSD, Procreate, Krita, OpenRaster, and HEIC.
              </span>
            </div>
          ) : (
            <div className="category-modal-link-box">
              <input
                type="url"
                className="custom-pack-input"
                value={packUrl}
                onChange={(e) => setPackUrl(e.target.value)}
                placeholder="Paste a link to a folder of images"
                aria-label="Link to images"
              />
              <div className="custom-pack-presets">
                <span className="custom-pack-hint">Examples:</span>
                {SAMPLE_GITHUB_PACK_PRESETS.map((preset) => (
                  <button
                    key={preset.url}
                    type="button"
                    className="custom-pack-preset-chip"
                    onClick={() => {
                      if (!packName.trim()) setPackName(preset.categoryName);
                      setPackUrl(preset.url);
                      setPackError(null);
                    }}
                  >
                    <span>{preset.label}</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {packError && (
            <p className="custom-pack-error" role="alert">
              {packError}
            </p>
          )}
        </div>

        <div className="category-modal-footer">
          <button
            type="button"
            className="icon-btn"
            onClick={resetAndClose}
          >
            Cancel
          </button>
          <button
            type="submit"
            className="custom-pack-submit"
            disabled={!canSubmit}
          >
            {busy && <Loader2 size={14} className="gallery-btn-spin" />}
            <span>
              {busy
                ? localImportProgress
                  ? formatTemplateImportProgressLabel(localImportProgress)
                  : 'Adding...'
                : 'Add Category'}
            </span>
          </button>
        </div>
      </form>
    </div>
  );
};
