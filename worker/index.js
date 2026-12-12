const CANONICAL_ORIGIN = 'https://colormesomething.com';
const ALTERNATE_GB_ORIGIN = 'https://colourmesomething.com';

const LEGACY_REDIRECT_HOSTS = new Set([
  'coloring.kmcd.dev',
  'www.coloring.kmcd.dev',
  'coloring.squirrels.dk',
  'www.coloring.squirrels.dk',
  'www.colormesomething.com',
]);

const STATIC_DIR_ROUTES = new Set(['/privacy/', '/support/']);

const STATIC_ASSET_EXT_RE =
  /\.(?:js|mjs|cjs|css|svg|png|jpe?g|webp|gif|avif|ico|woff2?|ttf|otf|json|xml|txt|webmanifest|map|pdf|zip|mp4|webm|wasm)$/i;

const CORE_NAV_LINKS = [
  { href: '/', label: 'Color Me Something' },
  { href: '/pages', label: 'Browse Coloring Pages' },
  { href: '/guide', label: 'Visual Guide' },
  { href: '/beta', label: 'Get the App' },
  { href: '/sheet/blank-page', label: 'Blank Drawing Page' },
  { href: '/about', label: 'About' },
  { href: '/support/', label: 'Support' },
  { href: '/privacy/', label: 'Privacy Policy' },
  { href: '/credits', label: 'Credits & Licenses' },
];

/**
 * Resolves 301 canonical redirects for legacy hosts, www subdomains,
 * and mismatched trailing slashes on SPA or static directory routes.
 */
export function resolveLegacyRedirect(urlString) {
  const url = new URL(urlString);
  const host = url.hostname.toLowerCase();

  let targetOrigin = null;
  if (LEGACY_REDIRECT_HOSTS.has(host)) {
    targetOrigin = CANONICAL_ORIGIN;
  } else if (host === 'www.colourmesomething.com') {
    targetOrigin = ALTERNATE_GB_ORIGIN;
  }

  let pathname = url.pathname || '/';
  // Static directory pages live at /privacy/ and /support/
  if (pathname === '/privacy' || pathname === '/support') {
    pathname = `${pathname}/`;
  } else if (
    pathname.length > 1 &&
    pathname.endsWith('/') &&
    !STATIC_DIR_ROUTES.has(pathname)
  ) {
    // Strip trailing slashes from SPA routes (/pages/, /sheet/foo/, etc.)
    pathname = pathname.replace(/\/+$/, '') || '/';
  }

  if (targetOrigin || pathname !== url.pathname) {
    const origin = targetOrigin || `${url.protocol}//${url.host}`;
    return `${origin}${pathname}${url.search}`;
  }
  return null;
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function humanizeSheetId(rawId) {
  const decoded = (() => {
    try {
      return decodeURIComponent(rawId);
    } catch {
      return rawId;
    }
  })();
  if (decoded === 'blank-page') return 'Blank Drawing Page';
  return decoded
    .replace(/[-_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\b[a-z]/g, (ch) => ch.toUpperCase());
}

/**
 * Computes self-canonical URL, page title, meta description, and indexing policy for a path.
 */
export function buildRouteSeoMeta(pathname) {
  const clean = pathname === '/' ? '/' : pathname.replace(/\/+$/, '') || '/';

  if (clean === '/') {
    return {
      canonicalPath: '/',
      title: 'Color Me Something | Coloring, Tracing & Drawing Studio',
      description:
        'Color, trace, and draw across 1,000+ pages or import your own photos. Tap-to-fill, 15+ expressive brushes, stroke replay, and Apple Pencil support.',
      heading: 'Color Me Something',
      noindex: false,
    };
  }

  if (clean === '/pages') {
    return {
      canonicalPath: '/pages',
      title: 'Coloring Pages Gallery | Color Me Something',
      description:
        'Browse 1,000+ free coloring pages across Animals, Nature, Space, Vehicles, Mythical, Patterns, and Shapes, or start a Blank Page.',
      heading: 'Coloring Pages Gallery',
      noindex: false,
    };
  }

  if (clean === '/guide' || clean === '/help') {
    return {
      canonicalPath: '/guide',
      title: 'Visual Guide & Shortcuts | Color Me Something',
      description:
        'Learn how to use 15+ expressive brushes, Trace Mode, QuickShape snapping, Stroke Replay, touch gestures, and custom photo imports.',
      heading: 'Visual Guide',
      noindex: false,
    };
  }

  if (clean === '/beta' || clean === '/install') {
    return {
      canonicalPath: '/beta',
      title: 'Get Color Me Something for iOS, iPad & Android',
      description:
        'Install Color Me Something on iPhone, iPad, and Android. Offline coloring studio with 15+ brushes, Apple Pencil support, and zero ads.',
      heading: 'Get Color Me Something',
      noindex: false,
    };
  }

  if (clean === '/about') {
    return {
      canonicalPath: '/about',
      title: 'About | Color Me Something',
      description:
        'About Color Me Something: an ad-free, offline-capable coloring, tracing, and drawing studio built for web, iOS, iPadOS, and Android.',
      heading: 'About Color Me Something',
      noindex: false,
    };
  }

  if (clean === '/credits') {
    return {
      canonicalPath: '/credits',
      title: 'Credits & Sheet Licenses | Color Me Something',
      description:
        'Open-licensed coloring page collections, fonts, and third-party attributions used in Color Me Something.',
      heading: 'Credits & Licenses',
      noindex: false,
    };
  }

  const sheetMatch = clean.match(/^\/sheet\/(.+)$/);
  if (sheetMatch) {
    const encodedId = sheetMatch[1];
    const label = humanizeSheetId(encodedId);
    const isBlank = encodedId === 'blank-page';
    return {
      canonicalPath: `/sheet/${encodedId}`,
      title: isBlank
        ? 'Blank Drawing Page | Color Me Something'
        : `${label} Coloring Page | Color Me Something`,
      description: isBlank
        ? 'Start sketching from scratch on a blank canvas with 15+ brushes including watercolor, oil pastel, charcoal, neon, glitter, and smudge.'
        : `Color, paint, or trace the ${label} coloring page online for free in Color Me Something. Tap-to-fill, 15+ expressive brushes, Trace Mode, and offline support.`,
      heading: isBlank ? 'Blank Drawing Page' : `${label} Coloring Page`,
      noindex: false,
    };
  }

  if (
    clean === '/saved' ||
    clean === '/settings' ||
    clean.startsWith('/drawing/') ||
    clean === '/dev' ||
    clean.startsWith('/dev/')
  ) {
    return {
      canonicalPath: clean,
      title: 'Color Me Something',
      description: 'Color, trace, and draw across 1,000+ pages.',
      heading: 'Color Me Something',
      noindex: true,
    };
  }

  return {
    canonicalPath: clean,
    title: 'Color Me Something | Coloring, Tracing & Drawing Studio',
    description:
      'Color, trace, and draw across 1,000+ pages or import your own photos. Tap-to-fill, 15+ expressive brushes, stroke replay, and Apple Pencil support.',
    heading: 'Color Me Something',
    noindex: false,
  };
}

/**
 * Extracts all `/sheet/<id>` paths in order from `sitemap.xml` so the internal link
 * graph stays automatically synchronized with the generated sitemap.
 */
export function extractSheetPathsFromSitemap(xmlText) {
  const paths = [];
  const seen = new Set();
  const re = /<loc>https?:\/\/[^<]+?(\/sheet\/[^<]+)<\/loc>/g;
  let m;
  while ((m = re.exec(xmlText)) !== null) {
    const p = m[1].trim();
    if (p && !seen.has(p)) {
      seen.add(p);
      paths.push(p);
    }
  }
  return paths;
}

/**
 * Computes a compact, balanced set of related `/sheet/<id>` links so:
 * - Every sheet in the sitemap receives multiple incoming internal links (0 orphan pages)
 * - Every page has ~15-90 outgoing internal links (0 dead-ends, no excessive-link bloat)
 * - Every sheet is reachable within <= 5 hops from `/` and `/pages`
 */
export function selectRelatedSheetPaths(canonicalPath, sheetPaths, sheetIndexMap) {
  const total = sheetPaths.length;
  if (total === 0) return [];

  if (canonicalPath === '/') {
    const targetCount = Math.min(24, total);
    const step = Math.max(1, Math.floor(total / targetCount));
    const picks = [];
    for (let i = 0; i < total && picks.length < targetCount; i += step) {
      picks.push(sheetPaths[i]);
    }
    return picks;
  }

  if (canonicalPath === '/pages') {
    const targetCount = Math.min(96, total);
    const step = Math.max(1, Math.floor(total / targetCount));
    const picks = [];
    for (let i = 0; i < total && picks.length < targetCount; i += step) {
      picks.push(sheetPaths[i]);
    }
    return picks;
  }

  const idx = sheetIndexMap.get(canonicalPath);
  if (idx !== undefined) {
    const picks = [];
    const seen = new Set([canonicalPath]);
    // 8 sequential ring neighbors guarantee every sheet gets 8+ incoming internal links
    for (let offset = 1; offset <= 8; offset++) {
      const candidate = sheetPaths[(idx + offset) % total];
      if (!seen.has(candidate)) {
        seen.add(candidate);
        picks.push(candidate);
      }
    }
    // Two small-world skip links keep crawl depth shallow across 2,400+ sheets
    for (const jump of [41, 211]) {
      if (total > jump) {
        const candidate = sheetPaths[(idx + jump) % total];
        if (!seen.has(candidate)) {
          seen.add(candidate);
          picks.push(candidate);
        }
      }
    }
    return picks;
  }

  // Other informational pages (/guide, /beta, /about, /credits) link to a few featured sheets
  return sheetPaths.slice(0, Math.min(8, total));
}

function buildFallbackRootHtml(meta, relatedSheets) {
  const navHtml = CORE_NAV_LINKS.filter((link) => link.href !== meta.canonicalPath)
    .map((link) => `<a href="${escapeHtml(link.href)}">${escapeHtml(link.label)}</a>`)
    .join(' ');

  const sheetsHtml =
    relatedSheets.length > 0
      ? `<section aria-label="Coloring pages"><ul>${relatedSheets
          .map((sheetPath) => {
            const id = sheetPath.replace(/^\/sheet\//, '');
            const label = humanizeSheetId(id);
            return `<li><a href="${escapeHtml(sheetPath)}">${escapeHtml(label)}</a></li>`;
          })
          .join('')}</ul></section>`
      : '';

  return (
    `<main style="position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap">` +
    `<h1>${escapeHtml(meta.heading)}</h1>` +
    `<p>${escapeHtml(meta.description)}</p>` +
    `<nav aria-label="Primary">${navHtml}</nav>` +
    `${sheetsHtml}` +
    `</main>`
  );
}

/**
 * Rewrites SPA `index.html` head metadata (canonical, hreflang, OG/Twitter, title, description, robots)
 * and injects semantic fallback links inside `<div id="root">` (replaced cleanly by React on mount).
 */
export function rewriteSpaHtml(html, pathname, sheetPaths = [], sheetIndexMap = new Map()) {
  const meta = buildRouteSeoMeta(pathname);
  const canonicalUrl = `${CANONICAL_ORIGIN}${meta.canonicalPath}`;
  const alternateGbUrl = `${ALTERNATE_GB_ORIGIN}${meta.canonicalPath}`;
  const escTitle = escapeHtml(meta.title);
  const escDesc = escapeHtml(meta.description);
  const escCanonical = escapeHtml(canonicalUrl);
  const escAlternateGb = escapeHtml(alternateGbUrl);

  let out = html;
  out = out.replace(/<title>[\s\S]*?<\/title>/i, () => `<title>${escTitle}</title>`);
  out = out.replace(
    /<meta\s+name="description"[\s\S]*?\/?>/i,
    () => `<meta name="description" content="${escDesc}" />`,
  );
  if (meta.noindex) {
    out = out.replace(
      /<meta\s+name="robots"[\s\S]*?\/?>/i,
      () => `<meta name="robots" content="noindex, nofollow" />`,
    );
  }
  out = out.replace(
    /<link\s+rel="canonical"\s+href="[^"]*"\s*\/?>/i,
    () => `<link rel="canonical" href="${escCanonical}" />`,
  );
  out = out.replace(
    /<link\s+rel="alternate"\s+href="[^"]*"\s+hreflang="en"\s*\/?>/i,
    () => `<link rel="alternate" href="${escCanonical}" hreflang="en" />`,
  );
  out = out.replace(
    /<link\s+rel="alternate"\s+href="[^"]*"\s+hreflang="en-GB"\s*\/?>/i,
    () => `<link rel="alternate" href="${escAlternateGb}" hreflang="en-GB" />`,
  );
  out = out.replace(
    /<link\s+rel="alternate"\s+href="[^"]*"\s+hreflang="x-default"\s*\/?>/i,
    () => `<link rel="alternate" href="${escCanonical}" hreflang="x-default" />`,
  );
  out = out.replace(
    /<meta\s+property="og:url"\s+content="[^"]*"\s*\/?>/i,
    () => `<meta property="og:url" content="${escCanonical}" />`,
  );
  out = out.replace(
    /<meta\s+property="og:title"\s+content="[^"]*"\s*\/?>/i,
    () => `<meta property="og:title" content="${escTitle}" />`,
  );
  out = out.replace(
    /<meta\s+property="og:description"[\s\S]*?\/?>/i,
    () => `<meta property="og:description" content="${escDesc}" />`,
  );
  out = out.replace(
    /<meta\s+name="twitter:url"\s+content="[^"]*"\s*\/?>/i,
    () => `<meta name="twitter:url" content="${escCanonical}" />`,
  );
  out = out.replace(
    /<meta\s+name="twitter:title"\s+content="[^"]*"\s*\/?>/i,
    () => `<meta name="twitter:title" content="${escTitle}" />`,
  );
  out = out.replace(
    /<meta\s+name="twitter:description"[\s\S]*?\/?>/i,
    () => `<meta name="twitter:description" content="${escDesc}" />`,
  );

  if (!meta.noindex) {
    const relatedSheets = selectRelatedSheetPaths(meta.canonicalPath, sheetPaths, sheetIndexMap);
    const fallbackHtml = buildFallbackRootHtml(meta, relatedSheets);
    out = out.replace(/<div\s+id="root"><\/div>/i, () => `<div id="root">${fallbackHtml}</div>`);
  }

  return out;
}

// Per-isolate cached sheet index parsed from /sitemap.xml
let cachedSheetIndexPromise = null;

async function getSheetIndex(env, origin) {
  if (!cachedSheetIndexPromise) {
    cachedSheetIndexPromise = (async () => {
      try {
        const res = await env.ASSETS.fetch(new Request(`${origin}/sitemap.xml`));
        if (!res.ok) {
          cachedSheetIndexPromise = null;
          return { paths: [], map: new Map() };
        }
        const xml = await res.text();
        const paths = extractSheetPathsFromSitemap(xml);
        if (paths.length === 0) {
          cachedSheetIndexPromise = null;
          return { paths: [], map: new Map() };
        }
        const map = new Map();
        for (let i = 0; i < paths.length; i++) {
          map.set(paths[i], i);
        }
        return { paths, map };
      } catch {
        cachedSheetIndexPromise = null;
        return { paths: [], map: new Map() };
      }
    })();
  }
  return cachedSheetIndexPromise;
}

export default {
  async fetch(request, env) {
    const redirectTo = resolveLegacyRedirect(request.url);
    if (redirectTo) {
      return Response.redirect(redirectTo, 301);
    }

    const method = request.method.toUpperCase();
    const url = new URL(request.url);
    const isAssetFile = STATIC_ASSET_EXT_RE.test(url.pathname);

    if ((method !== 'GET' && method !== 'HEAD') || isAssetFile) {
      return env.ASSETS.fetch(request);
    }

    const assetResponse = await env.ASSETS.fetch(request);
    const contentType = assetResponse.headers.get('content-type') || '';
    if (!assetResponse.ok || !contentType.includes('text/html')) {
      return assetResponse;
    }

    // Static subpages (/privacy/, /support/) already have dedicated HTML and canonicals
    if (STATIC_DIR_ROUTES.has(url.pathname)) {
      const headers = new Headers(assetResponse.headers);
      headers.set('Cache-Control', 'public, max-age=300, s-maxage=3600, stale-while-revalidate=86400');
      return new Response(method === 'HEAD' ? null : assetResponse.body, {
        status: assetResponse.status,
        statusText: assetResponse.statusText,
        headers,
      });
    }

    const html = await assetResponse.text();
    const { paths, map } = await getSheetIndex(env, url.origin);
    const rewritten = rewriteSpaHtml(html, url.pathname, paths, map);
    const meta = buildRouteSeoMeta(url.pathname);

    const headers = new Headers(assetResponse.headers);
    headers.delete('content-length');
    headers.set(
      'Cache-Control',
      meta.noindex
        ? 'private, no-store'
        : 'public, max-age=300, s-maxage=3600, stale-while-revalidate=86400',
    );

    return new Response(method === 'HEAD' ? null : rewritten, {
      status: assetResponse.status,
      statusText: assetResponse.statusText,
      headers,
    });
  },
};
