import { Capacitor } from '@capacitor/core';
import { getSheetById, isBlankSheetId } from '../types/sheets';

export const ACTIVE_SHEET_MIN_OPS = 3;

export interface AhrefsAnalyticsClient {
  sendEvent: (eventName: string, options?: { props?: Record<string, string> }) => void;
}

declare global {
  interface Window {
    AhrefsAnalytics?: AhrefsAnalyticsClient;
  }
}

export const ENABLE_WEB_ANALYTICS: boolean =
  typeof __ENABLE_WEB_ANALYTICS__ === 'boolean' ? __ENABLE_WEB_ANALYTICS__ : true;

export interface ActiveSheetEventInput {
  artworkId: string;
  sheetId: string;
  hasCustomSheet: boolean;
  operationCount: number;
  traceMode: boolean;
}

const reportedArtworkIds = new Set<string>();

export function resetReportedActiveSheetsForTests(): void {
  reportedArtworkIds.clear();
}

/**
 * Sends a single anonymous web-only Ahrefs custom event (`sheet_active`) once a user actively
 * colors/draws on a built-in page (at least `ACTIVE_SHEET_MIN_OPS` operations).
 * Completely compiled out of mobile store builds (`__ENABLE_WEB_ANALYTICS__ === false`),
 * skipped on native Capacitor platforms, and never sent for custom/uploaded pages.
 */
export function trackActiveSheetUsage(
  input: ActiveSheetEventInput,
  overrides?: {
    enabled?: boolean;
    isNative?: boolean;
    client?: AhrefsAnalyticsClient | null;
  },
): boolean {
  const enabled = overrides?.enabled ?? ENABLE_WEB_ANALYTICS;
  if (!enabled) return false;

  const isNative = overrides?.isNative ?? Capacitor.isNativePlatform();
  if (isNative) return false;

  if (input.hasCustomSheet) return false;
  if (input.operationCount < ACTIVE_SHEET_MIN_OPS) return false;
  if (!input.artworkId || reportedArtworkIds.has(input.artworkId)) return false;

  const isBlank = isBlankSheetId(input.sheetId);
  const builtIn = isBlank ? null : getSheetById(input.sheetId);
  if (!isBlank && !builtIn) return false;

  const client =
    overrides?.client !== undefined
      ? overrides.client
      : typeof window !== 'undefined'
        ? window.AhrefsAnalytics
        : undefined;
  if (!client || typeof client.sendEvent !== 'function') return false;

  reportedArtworkIds.add(input.artworkId);
  try {
    client.sendEvent('sheet_active', {
      props: {
        sheet: isBlank ? 'blank-page' : builtIn!.id,
        category: isBlank ? 'blank' : String(builtIn!.category),
        mode: input.traceMode ? 'trace' : 'color',
      },
    });
    return true;
  } catch {
    return false;
  }
}
