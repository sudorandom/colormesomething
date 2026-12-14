import { Capacitor, registerPlugin } from '@capacitor/core';

export interface PopoverAnchor {
  x: number;
  y: number;
}

export interface NativeStorageListEntry {
  filename: string;
  byteSize: number;
  modifiedAtMs: number;
  embeddedText?: string;
  filePath?: string;
  previewUrl?: string;
}

export interface NativeStorageWriteResult {
  filename: string;
  byteSize: number;
  modifiedAtMs: number;
  filePath?: string;
  previewUrl?: string;
}

export interface NativeStorageReadResult {
  filename: string;
  byteSize: number;
  base64: string;
}

export interface NativeStorageLocation {
  isCustom: boolean;
  label: string;
  available: boolean;
  pendingDownloads?: number;
}

export interface PickStorageFolderResult {
  cancelled: boolean;
  location?: NativeStorageLocation;
  previousLabel?: string;
  previousCount?: number;
}

export interface ResetStorageFolderResult {
  location: NativeStorageLocation;
  previousLabel?: string;
  previousCount?: number;
}

export interface ColorMeStorageCapacitorPlugin {
  getStorageLocation: () => Promise<{ location?: NativeStorageLocation }>;
  pickStorageFolder: () => Promise<PickStorageFolderResult>;
  resetStorageFolder: () => Promise<ResetStorageFolderResult>;
  copyPreviousFolderPngs: () => Promise<{ copied?: number }>;
  listPngs: () => Promise<{ entries?: NativeStorageListEntry[]; pendingDownloads?: number }>;
  writePng: (options: {
    filename: string;
    base64: string;
    replaceFilename?: string;
  }) => Promise<NativeStorageWriteResult>;
  readPng: (options: { filename: string }) => Promise<NativeStorageReadResult>;
  deletePng: (options: { filename: string }) => Promise<{ ok?: boolean }>;
  shareStoredPng: (options: {
    filename: string;
    exportName?: string;
    title?: string;
  }) => Promise<{ status?: string }>;
  shareFile: (options: {
    dataUrl: string;
    filename: string;
    mimeType?: string;
    title?: string;
  }) => Promise<{ status?: string }>;
  exportZip: (options: {
    zipFilename: string;
    entries: Array<{ filename: string; archiveName: string }>;
  }) => Promise<{ status?: string; count?: number }>;
  printImage: (options: { dataUrl: string; title?: string }) => Promise<{ ok?: boolean }>;
}

const ColorMeStoragePlugin = registerPlugin<ColorMeStorageCapacitorPlugin>('ColorMeStorage');

export function getAndroidNativeStoragePlugin(): ColorMeStorageCapacitorPlugin | null {
  if (typeof window === 'undefined') return null;
  try {
    if (Capacitor.getPlatform() === 'android' && Capacitor.isPluginAvailable('ColorMeStorage')) {
      return ColorMeStoragePlugin;
    }
  } catch {
    return null;
  }
  return null;
}

export function exitNativeAndroidApp(): boolean {
  if (typeof window === 'undefined') return false;
  const inbound = (
    window as Window & { colorMeAndroidInbound?: { exitApp?: () => void } }
  ).colorMeAndroidInbound;
  if (inbound && typeof inbound.exitApp === 'function') {
    inbound.exitApp();
    return true;
  }
  return false;
}

interface WebKitMessageHandler {
  postMessage: (body: unknown) => void;
}

interface WebKitWindow extends Window {
  webkit?: {
    messageHandlers?: {
      colorMeNative?: WebKitMessageHandler;
    };
  };
}

function getIosNativeHandler(): WebKitMessageHandler | null {
  if (typeof window === 'undefined') return null;
  const handler = (window as WebKitWindow).webkit?.messageHandlers?.colorMeNative;
  return handler && typeof handler.postMessage === 'function' ? handler : null;
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
    reader.onerror = () => reject(reader.error ?? new Error('Failed to read image blob'));
    reader.readAsDataURL(blob);
  });
}

function isTouchAppleDevice(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  if (/iPad|iPhone|iPod/i.test(ua)) return true;
  return navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1;
}

export function getElementAnchor(el: EventTarget | null | undefined): PopoverAnchor | undefined {
  if (!(el instanceof Element)) return undefined;
  const rect = el.getBoundingClientRect();
  if (rect.width === 0 && rect.height === 0) return undefined;
  return {
    x: Math.round(rect.left + rect.width / 2),
    y: Math.round(rect.bottom),
  };
}

/**
 * Opens the native Share Sheet (via WKScriptMessageHandler on iOS/macOS, ColorMeStorage Capacitor
 * plugin on Android, or Web Share API on mobile Safari) with the exported file (PNG, ZIP, etc.).
 * Returns 'fallback' on desktop browsers / Electron where standard download should run.
 */
export async function shareFileIfSupported(
  blob: Blob,
  filename: string,
  title: string,
  anchor?: PopoverAnchor,
): Promise<'shared' | 'cancelled' | 'fallback'> {
  const native = getIosNativeHandler();
  if (native) {
    const dataUrl = await blobToDataUrl(blob);
    if (!dataUrl) return 'fallback';
    native.postMessage({
      action: 'shareFile',
      dataUrl,
      filename,
      anchorX: anchor?.x,
      anchorY: anchor?.y,
    });
    return 'shared';
  }

  const androidPlugin = getAndroidNativeStoragePlugin();
  if (androidPlugin) {
    const dataUrl = await blobToDataUrl(blob);
    if (!dataUrl) return 'fallback';
    await androidPlugin.shareFile({
      dataUrl,
      filename,
      mimeType: blob.type || (filename.endsWith('.zip') ? 'application/zip' : 'image/png'),
      title,
    });
    return 'shared';
  }

  if (
    isTouchAppleDevice() &&
    typeof navigator !== 'undefined' &&
    typeof navigator.share === 'function' &&
    typeof File !== 'undefined'
  ) {
    try {
      const file = new File([blob], filename, { type: blob.type || 'application/octet-stream' });
      const canShare =
        typeof navigator.canShare === 'function' ? navigator.canShare({ files: [file] }) : true;
      if (canShare) {
        await navigator.share({ files: [file], title });
        return 'shared';
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        return 'cancelled';
      }
    }
  }

  return 'fallback';
}

export function sharePngIfSupported(
  blob: Blob,
  filename: string,
  title: string,
  anchor?: PopoverAnchor,
): Promise<'shared' | 'cancelled' | 'fallback'> {
  return shareFileIfSupported(blob, filename, title, anchor);
}

/**
 * Presents the native print sheet when running inside iOS/macOS/Android native shells.
 * Returns false on Web / Electron so the caller falls back to window.print().
 */
export function printImageNatively(
  dataUrl: string,
  title: string,
  anchor?: PopoverAnchor,
): boolean {
  const native = getIosNativeHandler();
  if (native) {
    native.postMessage({
      action: 'printImage',
      dataUrl,
      title,
      anchorX: anchor?.x,
      anchorY: anchor?.y,
    });
    return true;
  }

  const androidPlugin = getAndroidNativeStoragePlugin();
  if (androidPlugin) {
    void androidPlugin.printImage({ dataUrl, title }).catch(() => {
      // Ignore user cancellation / print errors gracefully
    });
    return true;
  }

  return false;
}
