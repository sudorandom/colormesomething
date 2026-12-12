import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import enJson from '../../locales/en.json';
import daJson from '../../locales/da.json';
import esJson from '../../locales/es.json';
import deJson from '../../locales/de.json';
import frJson from '../../locales/fr.json';
import {
  SUPPORTED_LOCALES,
  matchSupportedLocale,
  pseudoLocalize,
  registerLocaleDict,
  setActiveLocaleSync,
  translate,
  translatePlural,
  type SupportedLocale,
} from '../i18n';
import { AboutView } from '../../components/AboutView';
import { AppOverflowMenu } from '../../components/AppOverflowMenu';
import { GuideView } from '../../components/GuideView';
import { SheetModePopover } from '../../components/SheetModePopover';

const LOCALE_DICTS: Record<SupportedLocale, Record<string, unknown>> = {
  en: enJson,
  da: daJson,
  es: esJson,
  de: deJson,
  fr: frJson,
};

function flatten(obj: Record<string, unknown>, prefix = '', out: Record<string, string> = {}): Record<string, string> {
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (typeof v === 'string') {
      out[key] = v;
    } else if (v && typeof v === 'object' && !Array.isArray(v)) {
      flatten(v as Record<string, unknown>, key, out);
    }
  }
  return out;
}

function extractPlaceholders(str: string): string[] {
  const matches = str.match(/\{[a-zA-Z0-9_]+\}/g) ?? [];
  return [...new Set(matches)].sort();
}

describe('internationalization (i18n)', () => {
  afterEach(() => {
    setActiveLocaleSync('en');
  });

  it('maintains exact key parity, placeholder parity, brand name, and zero em-dashes across all locales', () => {
    const enFlat = flatten(LOCALE_DICTS.en);
    const enKeys = Object.keys(enFlat).sort();
    expect(enKeys.length).toBeGreaterThan(200);

    for (const locale of SUPPORTED_LOCALES) {
      const flat = flatten(LOCALE_DICTS[locale]);
      const keys = Object.keys(flat).sort();

      expect(keys, `key mismatch in ${locale}.json`).toEqual(enKeys);
      expect(flat['common.appName'], `brand name changed in ${locale}.json`).toBe('Color Me Something');

      for (const key of enKeys) {
        const value = flat[key];
        expect(value.trim().length, `empty string at ${locale}:${key}`).toBeGreaterThan(0);
        expect(value, `em-dash found at ${locale}:${key}`).not.toContain('—');
        expect(value, `html mdash found at ${locale}:${key}`).not.toContain('&mdash;');
        expect(
          extractPlaceholders(value),
          `placeholder mismatch at ${locale}:${key}`,
        ).toEqual(extractPlaceholders(enFlat[key]));
      }
    }
  });

  it('matches BCP-47 language tags to supported locales with clean English fallback', () => {
    expect(matchSupportedLocale(['da-DK', 'en-US'])).toBe('da');
    expect(matchSupportedLocale(['es-419'])).toBe('es');
    expect(matchSupportedLocale(['de-AT'])).toBe('de');
    expect(matchSupportedLocale(['fr_CA'])).toBe('fr');
    expect(matchSupportedLocale(['ja-JP', 'ko-KR'])).toBe('en');
    expect(matchSupportedLocale(['nb-NO', 'da-DK'])).toBe('da');
  });

  it('pseudoLocalize preserves placeholders verbatim and expands text inside brackets', () => {
    const out = pseudoLocalize('Step {step} of {total}: {label}');
    expect(out.startsWith('[')).toBe(true);
    expect(out.endsWith(']')).toBe(true);
    expect(out).toContain('{step}');
    expect(out).toContain('{total}');
    expect(out).toContain('{label}');
    expect(out.length).toBeGreaterThan('Step {step} of {total}: {label}'.length);
  });

  it('formats CLDR plurals accurately across locales', () => {
    registerLocaleDict('da', daJson);
    registerLocaleDict('de', deJson);
    registerLocaleDict('es', esJson);
    registerLocaleDict('fr', frJson);

    expect(translatePlural('gallery.drawingCount', 1, undefined, 'en')).toBe('1 drawing');
    expect(translatePlural('gallery.drawingCount', 4, undefined, 'en')).toBe('4 drawings');
    expect(translatePlural('gallery.drawingCount', 1, undefined, 'da')).toBe('1 tegning');
    expect(translatePlural('gallery.drawingCount', 4, undefined, 'da')).toBe('4 tegninger');
    expect(translatePlural('gallery.drawingCount', 1, undefined, 'de')).toBe('1 Zeichnung');
    expect(translatePlural('gallery.drawingCount', 4, undefined, 'de')).toBe('4 Zeichnungen');
    expect(translatePlural('gallery.drawingCount', 1, undefined, 'es')).toBe('1 dibujo');
    expect(translatePlural('gallery.drawingCount', 4, undefined, 'es')).toBe('4 dibujos');
    expect(translatePlural('gallery.drawingCount', 1, undefined, 'fr')).toBe('1 dessin');
    expect(translatePlural('gallery.drawingCount', 4, undefined, 'fr')).toBe('4 dessins');
    expect(translate('nav.pages', undefined, 'da')).toBe('Sider');
  });

  it('renders GuideView, AboutView, AppOverflowMenu, and SheetModePopover in Danish and German', () => {
    registerLocaleDict('da', daJson);
    registerLocaleDict('de', deJson);

    setActiveLocaleSync('da');
    const daAbout = renderToStaticMarkup(
      React.createElement(AboutView, {
        initialSection: 'credits',
        onOpenGuide: () => {},
        onClose: () => {},
      }),
    );
    expect(daAbout).toContain('>Om<');
    expect(daAbout).toContain('>Færdig<');
    expect(daAbout).toContain('Color Me Something');
    expect(daAbout).toContain('Hvorfor den findes');
    expect(daAbout).toContain('Nintendo, Creatures Inc. og GAME FREAK inc.');

    setActiveLocaleSync('de');
    const deGuide = renderToStaticMarkup(
      React.createElement(GuideView, {
        onOpenAbout: () => {},
        onClose: () => {},
      }),
    );
    expect(deGuide).toContain('>Anleitung<');
    expect(deGuide).toContain('So funktioniert alles');
    expect(deGuide).toContain('Seiten &amp; Buch');

    const deMenu = renderToStaticMarkup(
      React.createElement(AppOverflowMenu, {
        saveButtonBindProps: {},
        totalSteps: 3,
        isReplaying: false,
        savingTemplate: false,
        pencilOnly: false,
        soundEnabled: true,
        canDeletePage: false,
        onPrint: () => {},
        onImportImage: () => {},
        onNewBlankPage: () => {},
        onToggleReplay: () => {},
        onSaveAsTemplate: () => {},
        onTogglePencilOnly: () => {},
        onToggleSound: () => {},
        onOpenSettings: () => {},
        onOpenGuide: () => {},
        onOpenAbout: () => {},
        onClearPage: () => {},
        onDeletePage: () => {},
      }),
    );
    expect(deMenu).toContain('Leere Seite');
    expect(deMenu).toContain('Einstellungen');
    expect(deMenu).toContain('Anleitung');
    expect(deMenu).toContain('Über');

    const deSheetMode = renderToStaticMarkup(
      React.createElement(SheetModePopover, {
        traceMode: false,
        colorLineMode: 'under',
        guideVisible: true,
        guideOpacity: 0.5,
        guideStrokeDelta: 0,
        onSelectMode: () => {},
        onSelectColorLineMode: () => {},
        onToggleGuideVisible: () => {},
        onChangeGuideOpacity: () => {},
        onChangeGuideStrokeDelta: () => {},
        onClose: () => {},
      }),
    );
    expect(deSheetMode).toContain('Blattmodus');
    expect(deSheetMode).toContain('Ausmalen');
    expect(deSheetMode).toContain('Abpausen');
    expect(deSheetMode).toContain('Unter');
    expect(deSheetMode).toContain('Innen');
    expect(deSheetMode).toContain('Über');
  });

  it('keeps native iOS, Android, and Fastlane store metadata complete and within store character limits', () => {
    const repoRoot = path.resolve(__dirname, '../../..');

    for (const code of SUPPORTED_LOCALES) {
      const iosStringsPath = path.join(repoRoot, 'ios/App/App', `${code}.lproj`, 'InfoPlist.strings');
      expect(fs.existsSync(iosStringsPath), `missing ${iosStringsPath}`).toBe(true);
      const iosStrings = fs.readFileSync(iosStringsPath, 'utf8');
      expect(iosStrings).toContain('NSPhotoLibraryAddUsageDescription');
      expect(iosStrings).toContain('NSCameraUsageDescription');
      expect(iosStrings).toContain('Color Me Something');
      expect(iosStrings).not.toContain('—');
    }

    const localesConfig = fs.readFileSync(
      path.join(repoRoot, 'android/app/src/main/res/xml/locales_config.xml'),
      'utf8',
    );
    for (const code of SUPPORTED_LOCALES) {
      expect(localesConfig).toContain(`android:name="${code}"`);
      if (code !== 'en') {
        const androidStrings = fs.readFileSync(
          path.join(repoRoot, 'android/app/src/main/res', `values-${code}`, 'strings.xml'),
          'utf8',
        );
        expect(androidStrings).toContain('<string name="app_name">Color Me Something</string>');
      }
    }

    for (const iosLocale of ['en-US', 'da', 'es-ES', 'de-DE', 'fr-FR']) {
      const dir = path.join(repoRoot, 'fastlane/metadata/ios', iosLocale);
      const name = fs.readFileSync(path.join(dir, 'name.txt'), 'utf8').trim();
      const subtitle = fs.readFileSync(path.join(dir, 'subtitle.txt'), 'utf8').trim();
      const keywords = fs.readFileSync(path.join(dir, 'keywords.txt'), 'utf8').trim();
      const promo = fs.readFileSync(path.join(dir, 'promotional_text.txt'), 'utf8').trim();
      const desc = fs.readFileSync(path.join(dir, 'description.txt'), 'utf8').trim();

      expect(name).toBe('Color Me Something');
      expect(subtitle.length).toBeLessThanOrEqual(30);
      expect(keywords.length).toBeLessThanOrEqual(100);
      expect(promo.length).toBeLessThanOrEqual(170);
      expect(desc.length).toBeLessThanOrEqual(4000);
      expect(desc).not.toContain('—');
    }

    for (const androidLocale of ['en-US', 'da-DK', 'es-ES', 'de-DE', 'fr-FR']) {
      const dir = path.join(repoRoot, 'fastlane/metadata/android', androidLocale);
      const title = fs.readFileSync(path.join(dir, 'title.txt'), 'utf8').trim();
      const shortDesc = fs.readFileSync(path.join(dir, 'short_description.txt'), 'utf8').trim();
      const fullDesc = fs.readFileSync(path.join(dir, 'full_description.txt'), 'utf8').trim();

      expect(title).toBe('Color Me Something');
      expect(shortDesc.length).toBeLessThanOrEqual(80);
      expect(fullDesc.length).toBeLessThanOrEqual(4000);
      expect(fullDesc).not.toContain('—');
    }
  });
});
