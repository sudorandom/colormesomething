import { execSync } from 'node:child_process';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { loadExternalCatalogs } from './scripts/fetch-catalogs.mjs';
import { generateProjectSitemapXml } from './scripts/sitemap.mjs';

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
  const envSha =
    process.env.WORKERS_CI_COMMIT_SHA ||
    process.env.CF_PAGES_COMMIT_SHA ||
    process.env.GITHUB_SHA ||
    process.env.COMMIT_SHA;
  if (envSha) return envSha.slice(0, 7);
  return process.env.npm_package_version || 'dev';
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
      externalCatalogsPlugin(includePokemon),
      stripAnalyticsPlugin(isStoreBuild),
      sitemapPlugin(includePokemon, isStoreBuild),
    ],
    define: {
      __APP_VERSION__: JSON.stringify(resolveAppVersion()),
      __INCLUDE_POKEMON__: JSON.stringify(includePokemon),
      __ENABLE_WEB_ANALYTICS__: JSON.stringify(!isStoreBuild),
    },
    build: {
      outDir,
      chunkSizeWarningLimit: 900,
      rollupOptions: {
        output: {
          manualChunks(id) {
            if (id.includes('virtual:external-catalogs') || id.includes('/src/data/sheets.json')) {
              return 'catalog-data';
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
