export const IOS_BETA_URL = 'https://testflight.apple.com/join/2nHxdUJr';
export const ANDROID_BETA_URL = 'https://groups.google.com/g/colormesomething-testers/c/CFBsSGGvOZU';
export const BETA_BANNER_DISMISSED_KEY = 'cms.webBetaBannerDismissed.v1';

export type VisitorMobilePlatform = 'ios' | 'android' | 'desktop';

/**
 * Lightweight user-agent / touch-capability platform detector used on `/beta` and web
 * banners to subtly highlight the matching store button without hiding either platform.
 */
export function detectVisitorMobilePlatform(
  userAgent?: string,
  platform?: string,
  maxTouchPoints?: number,
): VisitorMobilePlatform {
  const ua =
    userAgent ?? (typeof navigator !== 'undefined' ? navigator.userAgent || '' : '');
  const plat =
    platform ?? (typeof navigator !== 'undefined' ? navigator.platform || '' : '');
  const touchPts =
    maxTouchPoints ?? (typeof navigator !== 'undefined' ? navigator.maxTouchPoints || 0 : 0);

  if (/android/i.test(ua)) {
    return 'android';
  }
  if (/iphone|ipad|ipod/i.test(ua)) {
    return 'ios';
  }
  // Modern iPadOS Safari reports MacIntel with multi-touch points
  if (/mac/i.test(plat || ua) && touchPts > 1) {
    return 'ios';
  }
  return 'desktop';
}

export function isWebBetaBannerDismissed(): boolean {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return false;
    return window.localStorage.getItem(BETA_BANNER_DISMISSED_KEY) === '1';
  } catch {
    return false;
  }
}

export function dismissWebBetaBanner(): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.setItem(BETA_BANNER_DISMISSED_KEY, '1');
  } catch {
    // Ignore storage quota or private-mode errors
  }
}
