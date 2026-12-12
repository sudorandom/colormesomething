import type { GalleryTab } from '../components/GalleryModal';

export type DevLabSection = 'home' | 'vectorization' | 'smudge';

export type AppRoute =
  | { view: 'home' }
  | { view: 'pages'; tab: GalleryTab }
  | { view: 'credits' }
  | { view: 'about' }
  | { view: 'settings' }
  | { view: 'beta' }
  | { view: 'guide' }
  | { view: 'dev'; section: DevLabSection }
  | { view: 'sheet'; sheetId: string; traceMode?: boolean }
  | { view: 'drawing'; artworkId: string };

export function formatAppRouteUrl(route: AppRoute): string {
  if (route.view === 'pages') {
    return route.tab === 'saved' ? '/saved' : '/pages';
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
  if (route.view === 'beta') {
    return '/beta';
  }
  if (route.view === 'guide') {
    return '/guide';
  }
  if (route.view === 'dev') {
    if (route.section === 'vectorization') return '/dev/vectorization';
    if (route.section === 'smudge') return '/dev/smudge';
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

export function pushAppRoute(route: AppRoute, mode: 'push' | 'replace' = 'push'): void {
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
