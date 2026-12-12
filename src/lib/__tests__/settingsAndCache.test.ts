import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SettingsView } from '../../components/SettingsView';
import { formatAppRouteUrl, parseAppRoute } from '../appRoutes';
import { I18nProvider } from '../i18n';
import {
  clearRenderCache,
  clearRenderCacheMemoryForTests,
  inspectRenderCacheStats,
  resetRenderCacheDb,
  writeCachedLineArt,
  writePaintSnapshot,
} from '../renderCache';

function createDualStoreFakeIndexedDb() {
  const stores: Record<string, Map<string, unknown>> = {
    paintSnapshots: new Map(),
    lineArtCache: new Map(),
  };

  const makeFakeDb = () => ({
    objectStoreNames: {
      contains: (name: string) => name in stores,
    },
    createObjectStore: (name: string) => {
      if (!stores[name]) stores[name] = new Map();
      return { createIndex: () => {} };
    },
    transaction: (_storeNames: string | string[]) => {
      let pendingOps = 0;
      const finishOp = () => {
        pendingOps--;
        if (pendingOps <= 0) {
          tx.oncomplete?.();
        }
      };
      const tx: {
        oncomplete: (() => void) | null;
        onerror: (() => void) | null;
        onabort: (() => void) | null;
        error: unknown;
        objectStore: (storeName: string) => unknown;
      } = {
        oncomplete: null,
        onerror: null,
        onabort: null,
        error: null,
        objectStore: (storeName: string) => {
          const map = stores[storeName] ?? (stores[storeName] = new Map());
          return {
            get: (key: string) => {
              pendingOps++;
              const req: { result: unknown; onsuccess: (() => void) | null } = {
                result: undefined,
                onsuccess: null,
              };
              queueMicrotask(() => {
                req.result = map.get(key);
                req.onsuccess?.();
                finishOp();
              });
              return req;
            },
            getAll: () => {
              pendingOps++;
              const req: { result: unknown; onsuccess: (() => void) | null } = {
                result: undefined,
                onsuccess: null,
              };
              queueMicrotask(() => {
                req.result = Array.from(map.values());
                req.onsuccess?.();
                finishOp();
              });
              return req;
            },
            put: (val: { artworkId?: string; cacheKey?: string }) => {
              pendingOps++;
              const key = val.artworkId ?? val.cacheKey ?? 'unknown';
              map.set(key, val);
              queueMicrotask(() => finishOp());
            },
            clear: () => {
              pendingOps++;
              map.clear();
              queueMicrotask(() => finishOp());
            },
            count: () => {
              pendingOps++;
              const req: { result: number; onsuccess: (() => void) | null } = {
                result: map.size,
                onsuccess: null,
              };
              queueMicrotask(() => {
                req.onsuccess?.();
                finishOp();
              });
              return req;
            },
            index: () => ({
              openCursor: () => {
                pendingOps++;
                const req: { result: null; onsuccess: (() => void) | null } = {
                  result: null,
                  onsuccess: null,
                };
                queueMicrotask(() => {
                  req.onsuccess?.();
                  finishOp();
                });
                return req;
              },
            }),
          };
        },
      };
      return tx;
    },
  });

  return {
    stores,
    indexedDB: {
      open: () => {
        const req: {
          result: unknown;
          onupgradeneeded: (() => void) | null;
          onsuccess: (() => void) | null;
          onerror: (() => void) | null;
        } = {
          result: makeFakeDb(),
          onupgradeneeded: null,
          onsuccess: null,
          onerror: null,
        };
        queueMicrotask(() => {
          req.onupgradeneeded?.();
          req.onsuccess?.();
        });
        return req;
      },
    } as unknown as IDBFactory,
  };
}

describe('Settings view, /settings route, and render cache management', () => {
  const prevIdb = globalThis.indexedDB;

  beforeEach(() => {
    clearRenderCacheMemoryForTests();
    resetRenderCacheDb();
  });

  afterEach(() => {
    globalThis.indexedDB = prevIdb;
    clearRenderCacheMemoryForTests();
    resetRenderCacheDb();
  });

  it('parses and formats the /settings app route cleanly', () => {
    expect(parseAppRoute('/settings')).toEqual({ view: 'settings' });
    expect(parseAppRoute('/settings/')).toEqual({ view: 'settings' });
    expect(formatAppRouteUrl({ view: 'settings' })).toBe('/settings');

    // Dev Lab routes parse in local dev/test mode and format cleanly
    expect(parseAppRoute('/dev')).toEqual({ view: 'dev', section: 'home' });
    expect(parseAppRoute('/dev/vectorization')).toEqual({ view: 'dev', section: 'vectorization' });
    expect(parseAppRoute('/dev/smudge')).toEqual({ view: 'dev', section: 'smudge' });
    expect(formatAppRouteUrl({ view: 'dev', section: 'home' })).toBe('/dev');
    expect(formatAppRouteUrl({ view: 'dev', section: 'vectorization' })).toBe('/dev/vectorization');
    expect(formatAppRouteUrl({ view: 'dev', section: 'smudge' })).toBe('/dev/smudge');
  });

  it('inspects and clears both paintSnapshots and lineArtCache accurately', async () => {
    const fake = createDualStoreFakeIndexedDb();
    globalThis.indexedDB = fake.indexedDB;

    const pngBlob = new Blob([new Uint8Array(2048)], { type: 'image/png' });
    const overBlob = new Blob([new Uint8Array(1024)], { type: 'image/png' });
    await writePaintSnapshot({
      artworkId: 'art-1',
      fingerprint: 'fp-1',
      width: 64,
      height: 64,
      cursor: 100,
      pngBlob,
      overPngBlob: overBlob,
      updatedAtMs: Date.now(),
    });

    const overlayBlob = new Blob([new Uint8Array(1536)], { type: 'image/png' });
    await writeCachedLineArt({
      cacheKey: 'sheet:test',
      sourceFingerprint: 'src-fp',
      width: 64,
      height: 64,
      overlayPngBlob: overlayBlob,
      boundaryMask: new Uint8Array(64 * 64),
      sourceSvg: '<svg></svg>',
    });

    const statsBefore = await inspectRenderCacheStats();
    expect(statsBefore.paintSnapshotCount).toBe(1);
    expect(statsBefore.paintSnapshotBytes).toBe(3072);
    expect(statsBefore.lineArtCount).toBe(1);
    expect(statsBefore.lineArtBytes).toBe(1536 + (64 * 64) / 8 + '<svg></svg>'.length);
    expect(statsBefore.totalBytes).toBe(statsBefore.paintSnapshotBytes + statsBefore.lineArtBytes);

    const cleared = await clearRenderCache();
    expect(cleared.paintSnapshotCount).toBe(1);
    expect(cleared.lineArtCount).toBe(1);
    expect(cleared.freedBytes).toBe(statsBefore.totalBytes);

    const statsAfter = await inspectRenderCacheStats();
    expect(statsAfter.paintSnapshotCount).toBe(0);
    expect(statsAfter.lineArtCount).toBe(0);
    expect(statsAfter.totalBytes).toBe(0);
  });

  it('renders SettingsView with library counts, export backup, render cache, and hidden Advanced danger zone', () => {
    const html = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        null,
        React.createElement(SettingsView, {
          savedCount: 14,
          customTemplateCount: 7,
          customCategoryCount: 2,
          themePreference: 'system',
          soundEnabled: true,
          pencilOnly: false,
          onChangeTheme: () => {},
          onToggleSound: () => {},
          onTogglePencilOnly: () => {},
          onExportArchive: () => {},
          onEraseEverything: async () => {},
          onClose: () => {},
        }),
      ),
    );

    expect(html).toContain('Settings');
    expect(html).toContain('Language');
    expect(html).toContain('Appearance');
    expect(html).toContain('Pages in My Book');
    expect(html).toContain('>14<');
    expect(html).toContain('Custom Templates');
    expect(html).toContain('>7<');
    expect(html).toContain('Export .zip');
    expect(html).toContain('Clear Cache');
    // Advanced danger section must be collapsed by default so Erase Everything is hidden initially
    expect(html).toContain('Advanced');
    expect(html).not.toContain('Erase Everything...');
  });
});
