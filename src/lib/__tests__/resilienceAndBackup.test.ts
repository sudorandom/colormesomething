import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import daJson from '../../locales/da.json';
import deJson from '../../locales/de.json';
import { SettingsView } from '../../components/SettingsView';
import { CUSTOM_TEMPLATES_BACKUP_FILENAME, extractBackupBundleFromZip } from '../backupImport';
import { getHarmoniesForColor } from '../color';
import { clearRecentAppErrors, getRecentAppErrors, reportAppError } from '../errorReporter';
import {
  I18nProvider,
  registerLocaleDict,
  setActiveLocaleSync,
  translate,
} from '../i18n';
import { embedArtworkInPng } from '../pngArtwork';
import { groupSheetCredits } from '../sheetCredits';
import { createNewArtwork } from '../storage';
import { createZipArchive, extractZipArchive } from '../zipArchive';
import type { ColoringSheet } from '../../types/sheets';

// Minimal valid 1x1 transparent PNG
const MINIMAL_PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
  0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41,
  0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
  0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00,
  0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
  0x42, 0x60, 0x82,
]);

describe('Corrupt-file resilience, ZIP custom-template backup, diagnostics, and i18n wiring', () => {
  afterEach(() => {
    clearRecentAppErrors();
    setActiveLocaleSync('en');
  });

  it('verifies CRC32 on extracted ZIP entries and skips corrupted payloads', async () => {
    const payload = new TextEncoder().encode('hello coloring studio');
    const zipBytes = createZipArchive([{ name: 'note.txt', data: payload }]);

    const clean = await extractZipArchive(zipBytes);
    expect(clean).toHaveLength(1);
    expect(new TextDecoder().decode(clean[0].data)).toBe('hello coloring studio');

    // Flip a byte inside the stored file payload (right after the 30-byte local header + filename)
    const corrupted = new Uint8Array(zipBytes);
    const dataOffset = 30 + 'note.txt'.length;
    corrupted[dataOffset] ^= 0xff;

    const extractedCorrupt = await extractZipArchive(corrupted);
    expect(extractedCorrupt).toHaveLength(0);
  });

  it('extracts both embedded PNG artworks and custom-templates.json from backup ZIPs while counting skipped entries', async () => {
    const artwork = createNewArtwork({
      sheetId: 'animals-test-jellyfish',
      sheetTitle: 'Happy Jellyfish',
      paletteColors: ['#E63946', '#2A9D8F'],
    });
    const embeddedPng = await embedArtworkInPng(MINIMAL_PNG, artwork);
    const customManifest = JSON.stringify({
      version: 1,
      categories: [
        {
          id: 'my-pages',
          label: 'My Pages',
          createdAtMs: 1000,
          updatedAtMs: 2000,
          sheets: [
            {
              id: 'my-pages:sheet-1',
              title: 'My Custom Cat',
              difficulty: 'easy',
              svgUrl: '',
              inlineSvg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><circle cx="5" cy="5" r="4"/></svg>',
            },
          ],
        },
      ],
    });

    const zipBytes = createZipArchive([
      { name: 'happy-jellyfish.png', data: embeddedPng },
      { name: 'broken.png', data: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01]) },
      {
        name: CUSTOM_TEMPLATES_BACKUP_FILENAME,
        data: new TextEncoder().encode(customManifest),
      },
    ]);

    const bundle = await extractBackupBundleFromZip(zipBytes);
    expect(bundle.artworks).toHaveLength(1);
    expect(bundle.artworks[0].artwork.sheetTitle).toBe('Happy Jellyfish');
    expect(bundle.customCategories).toHaveLength(1);
    expect(bundle.customCategories[0].sheets[0].title).toBe('My Custom Cat');
    expect(bundle.skippedCount).toBe(1);
  });

  it('tracks recent app errors in a bounded 20-entry diagnostics ring buffer', () => {
    clearRecentAppErrors();
    for (let i = 1; i <= 25; i++) {
      reportAppError('TestSource', new Error(`Failure #${i}`));
    }
    const recent = getRecentAppErrors();
    expect(recent).toHaveLength(20);
    expect(recent[0].summary).toContain('Failure #6');
    expect(recent[recent.length - 1].summary).toContain('Failure #25');

    clearRecentAppErrors();
    expect(getRecentAppErrors()).toHaveLength(0);
  });

  it('renders Storage Health & Diagnostics in SettingsView and enables template-only ZIP export', () => {
    const htmlEmpty = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        null,
        React.createElement(SettingsView, {
          savedCount: 0,
          customTemplateCount: 0,
          customCategoryCount: 0,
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
    expect(htmlEmpty).toContain('Storage Health &amp; Diagnostics');
    expect(htmlEmpty).toContain('Healthy');
    expect(htmlEmpty).toContain('Copy Report');
    expect(htmlEmpty).toMatch(/disabled=""[^>]*>.*Export \.zip/);

    const htmlTemplatesOnly = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        null,
        React.createElement(SettingsView, {
          savedCount: 0,
          customTemplateCount: 3,
          customCategoryCount: 1,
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
    expect(htmlTemplatesOnly).not.toMatch(/disabled=""[^>]*>.*Export \.zip/);
  });

  it('provides localized color harmony keys and translated sheet credits across locales', () => {
    registerLocaleDict('da', daJson);
    registerLocaleDict('de', deJson);

    const harmonies = getHarmoniesForColor('#E63946');
    expect(harmonies.length).toBeGreaterThan(0);
    for (const item of harmonies) {
      expect(item.relationKey).toBeTruthy();
      const daLabel = translate(`colorHarmony.${item.relationKey!}`, undefined, 'da');
      expect(daLabel.length).toBeGreaterThan(0);
    }

    setActiveLocaleSync('de');
    const sampleSheets: ColoringSheet[] = [
      {
        id: 'nasa-1',
        title: 'Mars Rover',
        category: 'space',
        difficulty: 'medium',
        svgUrl: '/sheets/nasa.svg',
        author: 'NASA',
        sourceName: 'NASA Public Domain',
        license: 'Public Domain',
        licenseUrl: '',
        sourceUrl: '',
        adapted: false,
      },
      {
        id: 'bnf-1',
        title: 'Vintage Cat',
        category: 'animals',
        difficulty: 'medium',
        svgUrl: '/sheets/bnf.svg',
        author: 'Public Domain',
        sourceName: 'BnF Gallica',
        license: 'Public Domain',
        licenseUrl: '',
        sourceUrl: '',
        adapted: false,
      },
    ];
    const credits = groupSheetCredits(sampleSheets);
    expect(credits.find((g) => g.id === 'nasa')?.license).toBe('Gemeinfrei');
    expect(credits.find((g) => g.id === 'bnf-gallica')?.name).toContain('BnF Gallica');
  });
});
