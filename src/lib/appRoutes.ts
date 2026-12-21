import type { GalleryTab } from '../components/GalleryModal';

export type DevLabSection = 'home' | 'vectorization' | 'smudge' | 'colored';

export type AppRoute =
  | { view: 'home' }
  | { view: 'pages'; tab: GalleryTab }
  | { view: 'credits' }
  | { view: 'about' }
  | { view: 'settings' }
  | { view: 'inspector' }
  | { view: 'beta' }
  | { view: 'guide' }
  | { view: 'dev'; section: DevLabSection }
  | { view: 'sheet'; sheetId: string; traceMode?: boolean }
  | { view: 'drawing'; artworkId: string };

export function formatAppRouteUrl(route: AppRoute): string {
  if (route.view === 'pages') {
    return route.tab === 'saved' ? '/pages?tab=saved' : '/pages';
  }
  if (route.view === 'credits') {
    return '/credits';
  }
  if (route.view === 'about') {
    return '/about';
  }
  if (route.view === 'settings') {
    return '/settings';
  }
  if (route.view === 'inspector') {
    return '/inspector';
  }
  if (route.view === 'beta') {
    return '/beta';
  }
  if (route.view === 'guide') {
    return '/guide';
  }
  if (route.view === 'dev') {
    if (route.section === 'vectorization') return '/dev/vectorization';
    if (route.section === 'smudge') return '/dev/smudge';
    if (route.section === 'colored') return '/dev/colored';
    return '/dev';
  }
  if (route.view === 'drawing') {
    return `/drawing/${encodeURIComponent(route.artworkId)}`;
  }
  if (route.view === 'sheet') {
    const base = `/sheet/${encodeURIComponent(route.sheetId)}`;
    return route.traceMode ? `${base}?mode=trace` : base;
  }
  return '/';
}

export function parseAppRoute(pathname: string, search = ''): AppRoute {
  const cleanPath = pathname.replace(/\/+$/, '') || '/';
  const params = new URLSearchParams(search);

  if (import.meta.env.DEV) {
    if (cleanPath === '/dev') {
      return { view: 'dev', section: 'home' };
    }
    if (cleanPath === '/dev/vectorization') {
      return { view: 'dev', section: 'vectorization' };
    }
    if (cleanPath === '/dev/smudge') {
      return { view: 'dev', section: 'smudge' };
    }
    if (cleanPath === '/dev/colored') {
      return { view: 'dev', section: 'colored' };
    }
  }

  if (cleanPath === '/credits') {
    return { view: 'credits' };
  }

  if (cleanPath === '/about') {
    return { view: 'about' };
  }

  if (cleanPath === '/settings') {
    return { view: 'settings' };
  }

  if (cleanPath === '/inspector') {
    return { view: 'inspector' };
  }

  if (cleanPath === '/beta' || cleanPath === '/install') {
    return { view: 'beta' };
  }

  if (cleanPath === '/guide' || cleanPath === '/help') {
    return { view: 'guide' };
  }

  if (cleanPath === '/saved') {
    return { view: 'pages', tab: 'saved' };
  }

  if (cleanPath === '/pages') {
    const rawTab = params.get('tab');
    if (rawTab === 'credits') {
      return { view: 'credits' };
    }
    const tab: GalleryTab = rawTab === 'saved' ? 'saved' : 'sheets';
    return { view: 'pages', tab };
  }

  const drawingMatch = cleanPath.match(/^\/drawing\/(.+)$/);
  if (drawingMatch) {
    try {
      const artworkId = decodeURIComponent(drawingMatch[1]);
      if (artworkId) return { view: 'drawing', artworkId };
    } catch {
      // Ignore malformed URI encoding
    }
  }

  const sheetMatch = cleanPath.match(/^\/sheet\/(.+)$/);
  if (sheetMatch) {
    try {
      const sheetId = decodeURIComponent(sheetMatch[1]);
      if (sheetId) {
        return {
          view: 'sheet',
          sheetId,
          traceMode: params.get('mode') === 'trace',
        };
      }
    } catch {
      // Ignore malformed URI encoding
    }
  }

  return { view: 'home' };
}

const CANONICAL_ORIGIN = 'https://colormesomething.com';
const UK_ALTERNATE_ORIGIN = 'https://colourmesomething.com';

export function resolveCanonicalPath(route: AppRoute): string {
  if (route.view === 'sheet') {
    // Strip ?mode=trace query variants so they canonicalize to the sheet URL.
    return `/sheet/${encodeURIComponent(route.sheetId)}`;
  }
  return formatAppRouteUrl(route);
}

export function isNoIndexRoute(route: AppRoute): boolean {
  if (
    route.view === 'drawing' ||
    route.view === 'settings' ||
    route.view === 'inspector' ||
    route.view === 'dev'
  ) {
    return true;
  }
  if (route.view === 'pages' && route.tab === 'saved') {
    return true;
  }
  return false;
}

export function syncDocumentCanonical(route: AppRoute): void {
  if (typeof document === 'undefined' || !document.head) return;
  const canonicalPath = resolveCanonicalPath(route);
  const canonicalUrl = `${CANONICAL_ORIGIN}${canonicalPath}`;
  const ukAlternateUrl = `${UK_ALTERNATE_ORIGIN}${canonicalPath}`;
  const robotsValue = isNoIndexRoute(route)
    ? 'noindex, nofollow'
    : 'index, follow, max-image-preview:large, max-snippet:-1';

  const setLinkHref = (selector: string, href: string) => {
    const el = document.head.querySelector<HTMLLinkElement>(selector);
    if (el) el.setAttribute('href', href);
  };
  const setMetaContent = (selector: string, content: string) => {
    const el = document.head.querySelector<HTMLMetaElement>(selector);
    if (el) el.setAttribute('content', content);
  };

  setLinkHref('link[rel="canonical"]', canonicalUrl);
  setLinkHref('link[rel="alternate"][hreflang="en"]', canonicalUrl);
  setLinkHref('link[rel="alternate"][hreflang="en-GB"]', ukAlternateUrl);
  setLinkHref('link[rel="alternate"][hreflang="x-default"]', canonicalUrl);
  setMetaContent('meta[property="og:url"]', canonicalUrl);
  setMetaContent('meta[name="twitter:url"]', canonicalUrl);
  setMetaContent('meta[name="robots"]', robotsValue);
}

export type NativeBackAction =
  | 'dismiss-confirm'
  | 'dismiss-import-studio'
  | 'close-dev-lab'
  | 'close-inspector'
  | 'close-settings'
  | 'close-beta'
  | 'close-about'
  | 'close-guide'
  | 'close-gallery'
  | 'stop-replay'
  | 'close-popovers'
  | 'exit-app';

export function resolveNativeBackAction(state: {
  hasPendingConfirm: boolean;
  hasImportStudio: boolean;
  devLabOpen: boolean;
  inspectorOpen?: boolean;
  settingsOpen: boolean;
  betaOpen: boolean;
  aboutOpen: boolean;
  guideOpen: boolean;
  galleryOpen: boolean;
  isReplaying: boolean;
  hasOpenPopoverOrPanel: boolean;
}): NativeBackAction {
  if (state.hasPendingConfirm) return 'dismiss-confirm';
  if (state.hasImportStudio) return 'dismiss-import-studio';
  if (state.devLabOpen) return 'close-dev-lab';
  if (state.inspectorOpen) return 'close-inspector';
  if (state.settingsOpen) return 'close-settings';
  if (state.betaOpen) return 'close-beta';
  if (state.aboutOpen) return 'close-about';
  if (state.guideOpen) return 'close-guide';
  if (state.galleryOpen) return 'close-gallery';
  if (state.isReplaying) return 'stop-replay';
  if (state.hasOpenPopoverOrPanel) return 'close-popovers';
  return 'exit-app';
}

export function pushAppRoute(route: AppRoute, mode: 'push' | 'replace' = 'push'): void {
  syncDocumentCanonical(route);
  if (typeof window === 'undefined' || !window.history) return;
  try {
    const url = formatAppRouteUrl(route);
    const current = `${window.location.pathname}${window.location.search}`;
    if (mode === 'replace' || current === url) {
      window.history.replaceState(route, '', url);
    } else {
      window.history.pushState(route, '', url);
    }
  } catch {
    // Ignore SecurityError in restricted/non-HTTP origins
  }
}
