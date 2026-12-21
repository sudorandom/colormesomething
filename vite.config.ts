import { execSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { loadExternalCatalogs } from './scripts/fetch-catalogs.mjs';
import { buildColoredCoverageReport } from './scripts/generate-sheet-thumbs.mjs';
import { generateProjectSitemapXml } from './scripts/sitemap.mjs';

function resolveEnvCommitSha(): string {
  const envSha =
    process.env.WORKERS_CI_COMMIT_SHA ||
    process.env.CF_PAGES_COMMIT_SHA ||
    process.env.GITHUB_SHA ||
    process.env.COMMIT_SHA;
  return envSha ? envSha.trim().slice(0, 7) : '';
}

function readPackageJson(): { version?: string; buildNumber?: number | string } {
  try {
    return JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as {
      version?: string;
      buildNumber?: number | string;
    };
  } catch {
    return {};
  }
}

function resolvePackageVersion(): string {
  const pkgVersion = readPackageJson().version;
  if (typeof pkgVersion === 'string' && pkgVersion.trim().length > 0) {
    return pkgVersion.trim();
  }
  return process.env.npm_package_version || '';
}

function resolveAppCommit(): string {
  try {
    const shortSha = execSync('git rev-parse --short HEAD', {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    if (shortSha) return shortSha;
  } catch {
    // Fallback for environments without git metadata
  }
  return resolveEnvCommitSha();
}

function resolveAppBuildNumber(isStoreBuild: boolean): string {
  if (!isStoreBuild) return '';
  const envBuild = process.env.APP_BUILD_NUMBER?.trim();
  if (envBuild && /^\d+$/.test(envBuild)) {
    return envBuild;
  }
  const pkgBuild = readPackageJson().buildNumber;
  if (pkgBuild !== undefined && /^\d+$/.test(String(pkgBuild).trim())) {
    return String(pkgBuild).trim();
  }
  return '';
}

function resolveAppVersion(): string {
  try {
    const described = execSync('git describe --tags --always --dirty', {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    if (described) return described;
  } catch {
    // Fallback for environments without git metadata
  }
  const envSha = resolveEnvCommitSha();
  if (envSha) return envSha;
  return resolvePackageVersion() || 'dev';
}

const VIRTUAL_CATALOGS_ID = 'virtual:external-catalogs';
const RESOLVED_VIRTUAL_CATALOGS_ID = `\0${VIRTUAL_CATALOGS_ID}`;

function externalCatalogsPlugin(includePokemon: boolean): Plugin {
  let cachedModuleCode: string | null = null;

  return {
    name: 'color-me-something-external-catalogs',
    resolveId(id) {
      if (id === VIRTUAL_CATALOGS_ID) {
        return RESOLVED_VIRTUAL_CATALOGS_ID;
      }
      return null;
    },
    async load(id) {
      if (id !== RESOLVED_VIRTUAL_CATALOGS_ID) return null;
      if (!cachedModuleCode) {
        const catalogs = await loadExternalCatalogs({ includePokemon });
        cachedModuleCode = [
          `export const openArchiveSheets = ${JSON.stringify(catalogs.openArchiveSheets)};`,
          `export const pastelkiSheets = ${JSON.stringify(catalogs.pastelkiSheets)};`,
          `export const pokemonSheets = ${JSON.stringify(includePokemon ? catalogs.pokemonSheets : [])};`,
          `export const legacyCardSheets = ${JSON.stringify(includePokemon ? catalogs.legacyCardSheets : [])};`,
        ].join('\n');
      }
      return cachedModuleCode;
    },
  };
}

function stripAnalyticsPlugin(strip: boolean): Plugin {
  return {
    name: 'color-me-something-strip-analytics',
    transformIndexHtml(html) {
      if (!strip) return html;
      return html.replace(
        /\s*<script[^>]*analytics\.ahrefs\.com[^>]*><\/script>\s*/g,
        '\n',
      );
    },
  };
}

function sitemapPlugin(includePokemon: boolean, isStoreBuild: boolean): Plugin {
  return {
    name: 'color-me-something-sitemap',
    apply: 'build',
    async generateBundle() {
      if (isStoreBuild) return;
      const xml = await generateProjectSitemapXml({ includePokemon });
      this.emitFile({
        type: 'asset',
        fileName: 'sitemap.xml',
        source: xml,
      });
    },
  };
}

const MOBILE_PRUNE_WEB_ONLY_PATHS = [
  'og-image.png',
  'og-image-square.png',
  'twitter-image.png',
  'icon-512.png',
  'beta-preview-light.webp',
  'beta-preview-dark.webp',
  'sitemap.xml',
  'robots.txt',
  '_headers',
  'privacy',
  'support',
];

function pruneWebOnlyAssetsPlugin(isStoreBuild: boolean, outDir: string): Plugin {
  return {
    name: 'color-me-something-prune-mobile-web-assets',
    apply: 'build',
    closeBundle() {
      if (!isStoreBuild) return;
      const resolvedOutDir = path.resolve(outDir);
      for (const rel of MOBILE_PRUNE_WEB_ONLY_PATHS) {
        rmSync(path.join(resolvedOutDir, rel), { recursive: true, force: true });
      }
    },
  };
}

function staticSubpagesPlugin(): Plugin {
  const rewrite = (req: { url?: string }, _res: unknown, next: () => void) => {
    if (req.url) {
      const [pathname, search = ''] = req.url.split('?');
      if (pathname === '/privacy' || pathname === '/privacy/') {
        req.url = `/privacy/index.html${search ? `?${search}` : ''}`;
      } else if (pathname === '/support' || pathname === '/support/') {
        req.url = `/support/index.html${search ? `?${search}` : ''}`;
      }
    }
    next();
  };

  return {
    name: 'color-me-something-static-subpages',
    configureServer(server) {
      server.middlewares.use(rewrite);
    },
    configurePreviewServer(server) {
      server.middlewares.use(rewrite);
    },
  };
}

function devLabTestdataPlugin(): Plugin {
  const contentTypeFor = (filePath: string): string => {
    const ext = path.extname(filePath).toLowerCase();
    if (ext === '.png') return 'image/png';
    if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
    if (ext === '.webp') return 'image/webp';
    if (ext === '.svg') return 'image/svg+xml; charset=utf-8';
    if (ext === '.json') return 'application/json; charset=utf-8';
    return 'application/octet-stream';
  };

  return {
    name: 'color-me-something-dev-lab-testdata',
    apply: 'serve',
    configureServer(server) {
      const testdataDir = path.resolve(server.config.root, 'testdata');
      const vecDir = path.join(testdataDir, 'vectorization');
      server.middlewares.use((req, res, next) => {
        if (!req.url || !req.url.startsWith('/__dev/')) {
          next();
          return;
        }
        const [pathname] = req.url.split('?');

        if (pathname === '/__dev/save-colored-example' && req.method === 'POST') {
          const chunks: Buffer[] = [];
          req.on('data', (chunk: Buffer) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
          req.on('end', () => {
            void (async () => {
              try {
                const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
                  sheetId?: string;
                  pngBase64?: string;
                  thumbWebpBase64?: string;
                };
                const sheetId = typeof body.sheetId === 'string' ? body.sheetId.trim() : '';
                const pngBase64 = typeof body.pngBase64 === 'string' ? body.pngBase64.trim() : '';
                const thumbWebpBase64 =
                  typeof body.thumbWebpBase64 === 'string' ? body.thumbWebpBase64.trim() : '';

                if (!sheetId || !pngBase64) {
                  res.statusCode = 400;
                  res.setHeader('Content-Type', 'application/json; charset=utf-8');
                  res.end(JSON.stringify({ error: 'Missing sheetId or pngBase64' }));
                  return;
                }

                const manifestPath = path.resolve(server.config.root, 'src', 'data', 'sheets.json');
                const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as Array<{
                  id?: string;
                  svgUrl?: string;
                }>;
                const sheet = manifest.find((s) => s.id === sheetId);
                const svgMatch = sheet?.svgUrl?.match(/\/sheets\/([^/?#]+)\.(?:svg|pb)$/i);
                if (!sheet || !svgMatch) {
                  res.statusCode = 404;
                  res.setHeader('Content-Type', 'application/json; charset=utf-8');
                  res.end(JSON.stringify({ error: `Bundled sheet not found: ${sheetId}` }));
                  return;
                }

                const stem = path.basename(svgMatch[1]);
                const safeSheetId = sheetId.replace(/[^a-zA-Z0-9_-]/g, '-');
                const overridesDir = path.resolve(server.config.root, 'assets', 'colored-sheets');
                const coloredThumbsDir = path.resolve(server.config.root, 'public', 'sheet-thumbs-colored');
                mkdirSync(overridesDir, { recursive: true });
                mkdirSync(coloredThumbsDir, { recursive: true });

                const pngFilename = `${safeSheetId}-colored.png`;
                const pngPath = path.join(overridesDir, pngFilename);
                writeFileSync(pngPath, Buffer.from(pngBase64, 'base64'));

                let thumbPath: string | null = null;
                if (thumbWebpBase64) {
                  thumbPath = path.join(coloredThumbsDir, `${stem}.webp`);
                  writeFileSync(thumbPath, Buffer.from(thumbWebpBase64, 'base64'));
                }

                const report = await buildColoredCoverageReport({
                  writeMarkdown: true,
                  includeExternal: true,
                });

                res.statusCode = 200;
                res.setHeader('Content-Type', 'application/json; charset=utf-8');
                res.setHeader('Cache-Control', 'no-store');
                res.end(
                  JSON.stringify({
                    ok: true,
                    sheetId,
                    pngFilename,
                    thumbUpdated: Boolean(thumbPath),
                    covered: report.covered,
                    total: report.total,
                    bundled: report.bundled,
                  }),
                );
              } catch (err) {
                res.statusCode = 500;
                res.setHeader('Content-Type', 'application/json; charset=utf-8');
                res.end(JSON.stringify({ error: String(err) }));
              }
            })();
          });
          return;
        }

        if (pathname.startsWith('/__dev/colored-override/')) {
          const rawName = decodeURIComponent(pathname.slice('/__dev/colored-override/'.length));
          const safeName = path.basename(rawName);
          const fullPath = path.resolve(server.config.root, 'assets', 'colored-sheets', safeName);
          if (!existsSync(fullPath) || !statSync(fullPath).isFile()) {
            res.statusCode = 404;
            res.end('Not found');
            return;
          }
          res.statusCode = 200;
          res.setHeader('Content-Type', contentTypeFor(fullPath));
          res.setHeader('Cache-Control', 'no-store');
          res.end(readFileSync(fullPath));
          return;
        }

        if (pathname.startsWith('/__dev/ai-raster/')) {
          const rawName = decodeURIComponent(pathname.slice('/__dev/ai-raster/'.length));
          const safeName = path.basename(rawName);
          const fullPath = path.resolve(
            server.config.root,
            'assets',
            'colored-sheets',
            'ai-rasters',
            safeName,
          );
          if (!existsSync(fullPath) || !statSync(fullPath).isFile()) {
            res.statusCode = 404;
            res.end('Not found');
            return;
          }
          res.statusCode = 200;
          res.setHeader('Content-Type', contentTypeFor(fullPath));
          res.setHeader('Cache-Control', 'no-store');
          res.end(readFileSync(fullPath));
          return;
        }

        if (pathname.startsWith('/__dev/region-plan/') && pathname.endsWith('.json')) {
          try {
            const rawId = decodeURIComponent(
              pathname.slice('/__dev/region-plan/'.length, -'.json'.length),
            );
            const plansPath = path.resolve(
              server.config.root,
              'assets',
              'colored-sheets',
              'region-plans.json',
            );
            let fills: Array<{ x: number; y: number; color: string }> = [];
            if (existsSync(plansPath)) {
              const allPlans = JSON.parse(readFileSync(plansPath, 'utf8')) as Record<
                string,
                Array<[number, number, string]>
              >;
              const tuples = allPlans[rawId];
              if (Array.isArray(tuples)) {
                fills = tuples
                  .filter((t) => Array.isArray(t) && t.length >= 3)
                  .map((t) => ({ x: Number(t[0]), y: Number(t[1]), color: String(t[2]) }));
              }
            }
            res.statusCode = 200;
            res.setHeader('Content-Type', 'application/json; charset=utf-8');
            res.setHeader('Cache-Control', 'no-store');
            res.end(JSON.stringify({ sheetId: rawId, fills }));
          } catch (err) {
            res.statusCode = 500;
            res.setHeader('Content-Type', 'application/json; charset=utf-8');
            res.end(JSON.stringify({ error: String(err) }));
          }
          return;
        }

        if (pathname === '/__dev/toggle-accepted-example' && req.method === 'POST') {
          const chunks: Buffer[] = [];
          req.on('data', (chunk: Buffer) =>
            chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)),
          );
          req.on('end', () => {
            void (async () => {
              try {
                const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
                  sheetId?: string;
                  accepted?: boolean;
                };
                const sheetId = typeof body.sheetId === 'string' ? body.sheetId.trim() : '';
                const accepted = Boolean(body.accepted);
                if (!sheetId) {
                  res.statusCode = 400;
                  res.setHeader('Content-Type', 'application/json; charset=utf-8');
                  res.end(JSON.stringify({ error: 'Missing sheetId' }));
                  return;
                }

                const overridesDir = path.resolve(server.config.root, 'assets', 'colored-sheets');
                mkdirSync(overridesDir, { recursive: true });
                const acceptedPath = path.join(overridesDir, 'accepted.json');
                const current = new Set<string>();
                if (existsSync(acceptedPath)) {
                  try {
                    const parsed = JSON.parse(readFileSync(acceptedPath, 'utf8')) as unknown;
                    if (Array.isArray(parsed)) {
                      for (const item of parsed) {
                        if (typeof item === 'string' && item.trim()) current.add(item.trim());
                      }
                    }
                  } catch {
                    // Rewrite clean list
                  }
                }
                if (accepted) current.add(sheetId);
                else current.delete(sheetId);

                const sorted = Array.from(current).sort((a, b) => a.localeCompare(b));
                writeFileSync(acceptedPath, JSON.stringify(sorted, null, 2) + '\n', 'utf8');

                const report = await buildColoredCoverageReport({
                  writeMarkdown: true,
                  includeExternal: true,
                });

                res.statusCode = 200;
                res.setHeader('Content-Type', 'application/json; charset=utf-8');
                res.setHeader('Cache-Control', 'no-store');
                res.end(
                  JSON.stringify({
                    ok: true,
                    sheetId,
                    accepted,
                    covered: report.covered,
                    acceptedCount: report.accepted,
                    total: report.total,
                    bundled: report.bundled,
                  }),
                );
              } catch (err) {
                res.statusCode = 500;
                res.setHeader('Content-Type', 'application/json; charset=utf-8');
                res.end(JSON.stringify({ error: String(err) }));
              }
            })();
          });
          return;
        }

        if (pathname === '/__dev/colored-coverage.json') {
          void buildColoredCoverageReport({ writeMarkdown: false, includeExternal: true })
            .then((report) => {
              res.statusCode = 200;
              res.setHeader('Content-Type', 'application/json; charset=utf-8');
              res.setHeader('Cache-Control', 'no-store');
              res.end(
                JSON.stringify({
                  total: report.total,
                  covered: report.covered,
                  manual: report.manual,
                  sourceColored: report.sourceColored,
                  accepted: report.accepted,
                  missing: report.missing,
                  pct: report.pct,
                  bundled: report.bundled,
                  unmatchedFiles: report.unmatchedFiles,
                  entries: report.entries,
                }),
              );
            })
            .catch((err) => {
              res.statusCode = 500;
              res.setHeader('Content-Type', 'application/json; charset=utf-8');
              res.end(JSON.stringify({ error: String(err) }));
            });
          return;
        }

        if (!pathname.startsWith('/__dev/testdata/')) {
          next();
          return;
        }

        if (pathname === '/__dev/testdata/index.json') {
          try {
            const entries = existsSync(testdataDir) ? readdirSync(testdataDir) : [];
            const fixtures = entries
              .filter((name) => name.endsWith('.png'))
              .sort((a, b) => a.localeCompare(b))
              .map((filename) => {
                const full = path.join(testdataDir, filename);
                const size = statSync(full).size;
                const kind = filename.startsWith('nonsensical-') ? 'nonsensical' : 'stress';
                return {
                  filename,
                  kind,
                  size,
                  url: `/__dev/testdata/file/${encodeURIComponent(filename)}`,
                };
              });

            const manifestPath = path.join(vecDir, 'manifest.json');
            let vectorization: unknown[] = [];
            if (existsSync(manifestPath)) {
              vectorization = JSON.parse(readFileSync(manifestPath, 'utf8')) as unknown[];
            }

            res.statusCode = 200;
            res.setHeader('Content-Type', 'application/json; charset=utf-8');
            res.setHeader('Cache-Control', 'no-store');
            res.end(JSON.stringify({ fixtures, vectorization }));
          } catch (err) {
            res.statusCode = 500;
            res.setHeader('Content-Type', 'application/json; charset=utf-8');
            res.end(JSON.stringify({ error: String(err) }));
          }
          return;
        }

        if (pathname.startsWith('/__dev/testdata/file/')) {
          const rawName = decodeURIComponent(pathname.slice('/__dev/testdata/file/'.length));
          const safeName = path.basename(rawName);
          const fullPath = path.join(testdataDir, safeName);
          if (!safeName.endsWith('.png') || !existsSync(fullPath)) {
            res.statusCode = 404;
            res.end('Not found');
            return;
          }
          res.statusCode = 200;
          res.setHeader('Content-Type', 'image/png');
          res.setHeader('Cache-Control', 'no-store');
          res.end(readFileSync(fullPath));
          return;
        }

        if (pathname.startsWith('/__dev/testdata/vectorization/')) {
          const rel = decodeURIComponent(pathname.slice('/__dev/testdata/vectorization/'.length));
          const resolved = path.resolve(vecDir, rel);
          if (!resolved.startsWith(vecDir + path.sep) || !existsSync(resolved)) {
            res.statusCode = 404;
            res.end('Not found');
            return;
          }
          res.statusCode = 200;
          res.setHeader('Content-Type', contentTypeFor(resolved));
          res.setHeader('Cache-Control', 'no-store');
          res.end(readFileSync(resolved));
          return;
        }

        next();
      });
    },
  };
}

export default defineConfig(({ mode }) => {
  const isStoreBuild =
    mode === 'mobile' ||
    process.env.VITE_MOBILE_BUILD === 'true' ||
    process.env.VITE_EXCLUDE_POKEMON === 'true';
  const includePokemon = !isStoreBuild;
  const outDir = process.env.VITE_OUT_DIR || (mode === 'mobile' ? 'dist-app' : 'dist');

  return {
    plugins: [
      react(),
      staticSubpagesPlugin(),
      devLabTestdataPlugin(),
      externalCatalogsPlugin(includePokemon),
      stripAnalyticsPlugin(isStoreBuild),
      sitemapPlugin(includePokemon, isStoreBuild),
      pruneWebOnlyAssetsPlugin(isStoreBuild, outDir),
    ],
    define: {
      __APP_VERSION__: JSON.stringify(resolveAppVersion()),
      __APP_COMMIT__: JSON.stringify(resolveAppCommit()),
      __APP_PACKAGE_VERSION__: JSON.stringify(resolvePackageVersion()),
      __APP_BUILD_NUMBER__: JSON.stringify(resolveAppBuildNumber(isStoreBuild)),
      __INCLUDE_POKEMON__: JSON.stringify(includePokemon),
      __ENABLE_WEB_ANALYTICS__: JSON.stringify(!isStoreBuild),
    },
    build: {
      outDir,
      chunkSizeWarningLimit: 900,
      rollupOptions: {
        output: {
          manualChunks(id) {
            if (id.includes('vite/preload-helper')) {
              return 'vendor';
            }
            if (id.includes('virtual:external-catalogs') || id.includes('/src/data/sheets.json')) {
              return 'catalog-data';
            }
            if (
              (id.includes('node_modules/pdfjs-dist') || id.includes('/pdfjs-dist/')) &&
              id.includes('pdf.worker') &&
              !id.includes('?url')
            ) {
              return 'decoder-pdf-worker';
            }
            if (
              (id.includes('node_modules/pdfjs-dist') || id.includes('/pdfjs-dist/')) &&
              !id.includes('?url')
            ) {
              return 'decoder-pdf';
            }
            if (id.includes('node_modules/ag-psd') || id.includes('/ag-psd/')) {
              return 'decoder-psd';
            }
            if (id.includes('node_modules/heic-to') || id.includes('/heic-to/')) {
              return 'decoder-heic';
            }
            if (id.includes('node_modules')) {
              return 'vendor';
            }
            return undefined;
          },
        },
      },
    },
    server: {
      host: true,
      port: 5173,
    },
  };
});
