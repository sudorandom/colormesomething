export interface PopoverAnchor {
  x: number;
  y: number;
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
 * Opens the native iOS/iPadOS Share Sheet (via WKScriptMessageHandler in Capacitor or
 * Web Share API on mobile Safari) with the exported file (PNG, ZIP, etc.). Returns
 * 'fallback' on desktop browsers / Electron / macOS where standard download should run.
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
 * Presents the native iOS/iPadOS AirPrint sheet when running inside Capacitor.
 * Returns false on Web / macOS / Electron so the caller falls back to window.print().
 */
export function printImageNatively(
  dataUrl: string,
  title: string,
  anchor?: PopoverAnchor,
): boolean {
  const native = getIosNativeHandler();
  if (!native) return false;
  native.postMessage({
    action: 'printImage',
    dataUrl,
    title,
    anchorX: anchor?.x,
    anchorY: anchor?.y,
  });
  return true;
}
