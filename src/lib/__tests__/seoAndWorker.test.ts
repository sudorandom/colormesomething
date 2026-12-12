import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import workerDefault, {
  buildRouteSeoMeta,
  extractSheetPathsFromSitemap,
  humanizeSheetId,
  resolveLegacyRedirect,
  rewriteSpaHtml,
  selectRelatedSheetPaths,
} from '../../../worker/index.js';
import { isNoIndexRoute, parseAppRoute, resolveCanonicalPath } from '../appRoutes';

const REPO_ROOT = path.resolve(__dirname, '../../..');
const INDEX_HTML = readFileSync(path.join(REPO_ROOT, 'index.html'), 'utf8');
const SITEMAP_XML = readFileSync(path.join(REPO_ROOT, 'public/sitemap.xml'), 'utf8');
const PRIVACY_HTML = readFileSync(path.join(REPO_ROOT, 'public/privacy/index.html'), 'utf8');
const SUPPORT_HTML = readFileSync(path.join(REPO_ROOT, 'public/support/index.html'), 'utf8');

function extractSitemapLocs(xml: string): string[] {
  const locs: string[] = [];
  const re = /<loc>([^<]+)<\/loc>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml)) !== null) {
    locs.push(m[1].trim());
  }
  return locs;
}

function extractCanonicalHref(html: string): string | null {
  const m = html.match(/<link\s+rel="canonical"\s+href="([^"]+)"/i);
  return m ? m[1] : null;
}

function extractInternalHrefs(html: string): string[] {
  const hrefs: string[] = [];
  const re = /<a\b[^>]*\bhref="(\/[^"]*)"/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) !== null) {
    hrefs.push(m[1]);
  }
  return hrefs;
}

describe('SEO, sitemap, and Cloudflare Worker edge rewriting', () => {
  it('canonicalizes legacy hosts and trailing slashes without redirecting canonical URLs', () => {
    expect(resolveLegacyRedirect('https://coloring.squirrels.dk/pages')).toBe(
      'https://colormesomething.com/pages',
    );
    expect(resolveLegacyRedirect('https://www.colormesomething.com/guide')).toBe(
      'https://colormesomething.com/guide',
    );
    expect(resolveLegacyRedirect('https://www.colourmesomething.com/sheet/squirrel')).toBe(
      'https://colourmesomething.com/sheet/squirrel',
    );
    expect(resolveLegacyRedirect('https://colormesomething.com/privacy')).toBe(
      'https://colormesomething.com/privacy/',
    );
    expect(resolveLegacyRedirect('https://colormesomething.com/support')).toBe(
      'https://colormesomething.com/support/',
    );
    expect(resolveLegacyRedirect('https://colormesomething.com/pages/')).toBe(
      'https://colormesomething.com/pages',
    );
    expect(resolveLegacyRedirect('https://colormesomething.com/sheet/squirrel/')).toBe(
      'https://colormesomething.com/sheet/squirrel',
    );

    // Already-canonical URLs must never redirect
    expect(resolveLegacyRedirect('https://colormesomething.com/')).toBeNull();
    expect(resolveLegacyRedirect('https://colormesomething.com/pages')).toBeNull();
    expect(resolveLegacyRedirect('https://colormesomething.com/privacy/')).toBeNull();
    expect(resolveLegacyRedirect('https://colormesomething.com/support/')).toBeNull();
    expect(resolveLegacyRedirect('https://colormesomething.com/sheet/squirrel')).toBeNull();
  });

  it('has zero redirecting URLs in sitemap.xml and matching canonicals on /privacy/ and /support/', () => {
    const locs = extractSitemapLocs(SITEMAP_XML);
    expect(locs.length).toBeGreaterThan(2000);

    for (const loc of locs) {
      expect(resolveLegacyRedirect(loc), `Sitemap URL redirects: ${loc}`).toBeNull();
    }

    const privacyCanonical = extractCanonicalHref(PRIVACY_HTML);
    const supportCanonical = extractCanonicalHref(SUPPORT_HTML);

    expect(privacyCanonical).toBe('https://colormesomething.com/privacy/');
    expect(supportCanonical).toBe('https://colormesomething.com/support/');
    expect(resolveLegacyRedirect(privacyCanonical!)).toBeNull();
    expect(resolveLegacyRedirect(supportCanonical!)).toBeNull();
    expect(locs).toContain(privacyCanonical);
    expect(locs).toContain(supportCanonical);
  });

  it('rewrites self-canonical, hreflang, OG/Twitter tags, title, and robots per route', () => {
    const sheetPaths = extractSheetPathsFromSitemap(SITEMAP_XML);
    const sheetMap = new Map(sheetPaths.map((p, i) => [p, i]));

    const samplePaths = [
      '/',
      '/pages',
      '/guide',
      '/beta',
      '/about',
      '/credits',
      '/sheet/blank-page',
      sheetPaths[0],
      sheetPaths[Math.floor(sheetPaths.length / 2)],
    ];

    for (const pathname of samplePaths) {
      const html = rewriteSpaHtml(INDEX_HTML, pathname, sheetPaths, sheetMap);
      const expectedCanonical = `https://colormesomething.com${pathname}`;
      const expectedUk = `https://colourmesomething.com${pathname}`;

      expect(extractCanonicalHref(html)).toBe(expectedCanonical);
      expect(html).toContain(`<link rel="alternate" href="${expectedCanonical}" hreflang="en" />`);
      expect(html).toContain(`<link rel="alternate" href="${expectedUk}" hreflang="en-GB" />`);
      expect(html).toContain(
        `<link rel="alternate" href="${expectedCanonical}" hreflang="x-default" />`,
      );
      expect(html).toContain(`<meta property="og:url" content="${expectedCanonical}" />`);
      expect(html).toContain(`<meta name="twitter:url" content="${expectedCanonical}" />`);
      expect(html).not.toContain('content="noindex, nofollow"');
      expect(extractInternalHrefs(html).length).toBeGreaterThanOrEqual(8);
    }

    const sheetMeta = buildRouteSeoMeta('/sheet/stained-glass-butterfly');
    expect(sheetMeta.title).toBe('Stained Glass Butterfly Coloring Page | Color Me Something');
    expect(humanizeSheetId('blank-page')).toBe('Blank Drawing Page');

    for (const privatePath of ['/drawing/art-123', '/saved', '/settings', '/dev']) {
      const html = rewriteSpaHtml(INDEX_HTML, privatePath, sheetPaths, sheetMap);
      expect(html).toContain('<meta name="robots" content="noindex, nofollow" />');
      expect(extractCanonicalHref(html)).toBe(`https://colormesomething.com${privatePath}`);
    }
  });

  it('forms a fully connected internal link graph across all sitemap URLs (0 orphans, 0 dead-ends)', () => {
    const locs = extractSitemapLocs(SITEMAP_XML);
    const sitemapPaths = locs.map((loc) => new URL(loc).pathname);
    const sitemapSet = new Set(sitemapPaths);

    const sheetPaths = extractSheetPathsFromSitemap(SITEMAP_XML);
    const sheetMap = new Map(sheetPaths.map((p, i) => [p, i]));

    const incomingCount = new Map<string, number>();
    const outgoingMap = new Map<string, string[]>();
    for (const p of sitemapPaths) {
      incomingCount.set(p, 0);
    }

    for (const p of sitemapPaths) {
      let hrefs: string[];
      if (p === '/privacy/') {
        hrefs = extractInternalHrefs(PRIVACY_HTML);
      } else if (p === '/support/') {
        hrefs = extractInternalHrefs(SUPPORT_HTML);
      } else {
        const html = rewriteSpaHtml(INDEX_HTML, p, sheetPaths, sheetMap);
        hrefs = extractInternalHrefs(html);
      }

      const uniqueValidTargets = Array.from(new Set(hrefs.filter((h) => h !== p && sitemapSet.has(h))));
      expect(uniqueValidTargets.length, `Page has no outgoing internal links: ${p}`).toBeGreaterThan(
        0,
      );
      expect(uniqueValidTargets.length, `Page has excessive outgoing links: ${p}`).toBeLessThanOrEqual(
        120,
      );
      outgoingMap.set(p, uniqueValidTargets);

      for (const target of uniqueValidTargets) {
        incomingCount.set(target, (incomingCount.get(target) ?? 0) + 1);
      }
    }

    const orphans = sitemapPaths.filter((p) => (incomingCount.get(p) ?? 0) === 0);
    expect(orphans, `Orphan pages found: ${orphans.slice(0, 10).join(', ')}`).toEqual([]);

    // Verify full reachability from `/` via BFS
    const visited = new Set<string>(['/']);
    const queue: string[] = ['/'];
    let head = 0;
    while (head < queue.length) {
      const curr = queue[head++];
      for (const next of outgoingMap.get(curr) ?? []) {
        if (!visited.has(next)) {
          visited.add(next);
          queue.push(next);
        }
      }
    }
    expect(visited.size).toBe(sitemapPaths.length);

    // Every sheet path receives multiple incoming links from neighboring sheets
    const sampleSheet = sheetPaths[Math.floor(sheetPaths.length / 2)];
    expect(incomingCount.get(sampleSheet)).toBeGreaterThanOrEqual(10);
    expect(selectRelatedSheetPaths(sampleSheet, sheetPaths, sheetMap)).toHaveLength(10);
  });

  it('handles redirects, HTML rewriting, cache headers, and asset passthrough in Worker fetch', async () => {
    const assetsMap = new Map<string, { body: string; contentType: string }>([
      ['/sitemap.xml', { body: SITEMAP_XML, contentType: 'application/xml' }],
      ['/privacy/', { body: PRIVACY_HTML, contentType: 'text/html; charset=utf-8' }],
      ['/assets/app.js', { body: 'console.log(1);', contentType: 'application/javascript' }],
    ]);

    const env = {
      ASSETS: {
        fetch: async (req: Request) => {
          const pathname = new URL(req.url).pathname;
          const entry = assetsMap.get(pathname);
          if (entry) {
            return new Response(entry.body, {
              status: 200,
              headers: { 'Content-Type': entry.contentType },
            });
          }
          return new Response(INDEX_HTML, {
            status: 200,
            headers: { 'Content-Type': 'text/html; charset=utf-8' },
          });
        },
      },
    };

    const redirectRes = await workerDefault.fetch(
      new Request('https://colormesomething.com/privacy'),
      env,
    );
    expect(redirectRes.status).toBe(301);
    expect(redirectRes.headers.get('location')).toBe('https://colormesomething.com/privacy/');

    const sheetRes = await workerDefault.fetch(
      new Request('https://colormesomething.com/sheet/blank-page'),
      env,
    );
    expect(sheetRes.status).toBe(200);
    expect(sheetRes.headers.get('cache-control')).toContain('s-maxage=3600');
    const sheetHtml = await sheetRes.text();
    expect(extractCanonicalHref(sheetHtml)).toBe('https://colormesomething.com/sheet/blank-page');
    expect(extractInternalHrefs(sheetHtml).length).toBeGreaterThan(8);

    const drawingRes = await workerDefault.fetch(
      new Request('https://colormesomething.com/drawing/local-123'),
      env,
    );
    expect(drawingRes.headers.get('cache-control')).toBe('private, no-store');
    expect(await drawingRes.text()).toContain('content="noindex, nofollow"');

    const assetRes = await workerDefault.fetch(
      new Request('https://colormesomething.com/assets/app.js'),
      env,
    );
    expect(await assetRes.text()).toBe('console.log(1);');
  });

  it('keeps client-side route canonicalization aligned with Worker rules', () => {
    const traceRoute = parseAppRoute('/sheet/squirrel', '?mode=trace');
    expect(resolveCanonicalPath(traceRoute)).toBe('/sheet/squirrel');
    expect(isNoIndexRoute(traceRoute)).toBe(false);

    expect(isNoIndexRoute(parseAppRoute('/drawing/abc'))).toBe(true);
    expect(isNoIndexRoute(parseAppRoute('/saved'))).toBe(true);
    expect(isNoIndexRoute(parseAppRoute('/settings'))).toBe(true);
    expect(isNoIndexRoute(parseAppRoute('/pages'))).toBe(false);
  });

  it('does not eagerly modulepreload heavy decoder chunks in dist/index.html', () => {
    const distIndexPath = path.join(REPO_ROOT, 'dist/index.html');
    if (!existsSync(distIndexPath)) return;
    const distHtml = readFileSync(distIndexPath, 'utf8');
    expect(distHtml).not.toMatch(/modulepreload[^>]*decoder-(pdf|heic|psd)/i);
  });
});
