export interface AppErrorReport {
  id: number;
  source: string;
  summary: string;
  detail: string;
  timestampMs: number;
}

type ErrorListener = (report: AppErrorReport) => void;

const MAX_SUMMARY_LENGTH = 140;
const DEDUPE_WINDOW_MS = 3000;
const MAX_BUFFERED_REPORTS = 5;
const MAX_HISTORY_REPORTS = 20;

const IGNORED_ERROR_PATTERNS = [
  /ResizeObserver loop completed with undelivered notifications/i,
  /ResizeObserver loop limit exceeded/i,
];

let nextReportId = 1;
let installedCleanup: (() => void) | null = null;
const listeners = new Set<ErrorListener>();
const bufferedReports: AppErrorReport[] = [];
const historyReports: AppErrorReport[] = [];
const recentByKey = new Map<string, number>();

export function getRecentAppErrors(): AppErrorReport[] {
  return [...historyReports];
}

export function clearRecentAppErrors(): void {
  historyReports.length = 0;
}

function truncate(text: string, maxLen: number): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, maxLen - 1)}…`;
}

function formatLocation(filename?: string, lineno?: number, colno?: number): string {
  if (!filename) return '';
  const shortFile = filename.split('/').pop()?.split('?')[0] || filename;
  if (lineno && colno) return ` (${shortFile}:${lineno}:${colno})`;
  if (lineno) return ` (${shortFile}:${lineno})`;
  return ` (${shortFile})`;
}

export function shouldIgnoreAppError(message: string): boolean {
  const trimmed = message.trim();
  if (!trimmed) return true;
  return IGNORED_ERROR_PATTERNS.some((re) => re.test(trimmed));
}

export function formatAppError(
  error: unknown,
  fallback = 'Unexpected error',
): { summary: string; detail: string } {
  let summary = fallback;
  let stack = '';

  if (typeof ErrorEvent !== 'undefined' && error instanceof ErrorEvent) {
    const inner = error.error;
    const loc = formatLocation(error.filename, error.lineno, error.colno);
    if (inner instanceof Error) {
      const prefix = inner.name && inner.name !== 'Error' ? `${inner.name}: ` : '';
      summary = `${prefix}${inner.message || error.message || fallback}${loc}`;
      stack = inner.stack || '';
    } else {
      summary = `${error.message || fallback}${loc}`;
    }
  } else if (error instanceof Error) {
    const prefix = error.name && error.name !== 'Error' ? `${error.name}: ` : '';
    summary = `${prefix}${error.message || fallback}`;
    stack = error.stack || '';
  } else if (typeof error === 'string') {
    summary = error.trim() || fallback;
  } else if (error && typeof error === 'object') {
    const rec = error as Record<string, unknown>;
    const name = typeof rec.name === 'string' && rec.name !== 'Error' ? `${rec.name}: ` : '';
    const msg =
      typeof rec.message === 'string' && rec.message.trim()
        ? rec.message
        : typeof rec.reason === 'string' && rec.reason.trim()
          ? rec.reason
          : '';
    if (msg) {
      summary = `${name}${msg}`;
    } else {
      try {
        summary = JSON.stringify(error) || fallback;
      } catch {
        summary = String(error) || fallback;
      }
    }
    if (typeof rec.stack === 'string') {
      stack = rec.stack;
    }
  } else if (error != null) {
    summary = String(error);
  }

  const concise = truncate(summary, MAX_SUMMARY_LENGTH);
  const metaLines: string[] = [summary];
  if (stack) {
    metaLines.push(stack);
  }
  if (typeof window !== 'undefined' && window.location?.href) {
    metaLines.push(`URL: ${window.location.href}`);
  }
  if (typeof navigator !== 'undefined' && navigator.userAgent) {
    metaLines.push(`UA: ${navigator.userAgent}`);
  }

  return {
    summary: concise,
    detail: metaLines.join('\n'),
  };
}

export function reportAppError(
  source: string,
  error: unknown,
  nowMs = Date.now(),
): AppErrorReport | null {
  const { summary, detail } = formatAppError(error);
  if (shouldIgnoreAppError(summary)) {
    return null;
  }

  const dedupeKey = `${source}::${summary}`;
  const prevMs = recentByKey.get(dedupeKey);
  if (prevMs !== undefined && nowMs - prevMs < DEDUPE_WINDOW_MS) {
    return null;
  }
  recentByKey.set(dedupeKey, nowMs);
  if (recentByKey.size > 32) {
    for (const [k, ts] of recentByKey) {
      if (nowMs - ts >= DEDUPE_WINDOW_MS) {
        recentByKey.delete(k);
      }
    }
  }

  const report: AppErrorReport = {
    id: nextReportId++,
    source,
    summary,
    detail: `[${source}] ${detail}`,
    timestampMs: nowMs,
  };

  console.error(`[Color Me Something:${source}]`, error);

  historyReports.push(report);
  if (historyReports.length > MAX_HISTORY_REPORTS) {
    historyReports.shift();
  }

  if (listeners.size === 0) {
    bufferedReports.push(report);
    if (bufferedReports.length > MAX_BUFFERED_REPORTS) {
      bufferedReports.shift();
    }
  } else {
    for (const listener of listeners) {
      try {
        listener(report);
      } catch {
        // Never throw from an error listener
      }
    }
  }

  return report;
}

export function subscribeAppErrors(
  listener: ErrorListener,
  options?: { replayBuffered?: boolean },
): () => void {
  listeners.add(listener);
  if (options?.replayBuffered !== false && bufferedReports.length > 0) {
    const queued = bufferedReports.splice(0, bufferedReports.length);
    for (const report of queued) {
      try {
        listener(report);
      } catch {
        // Ignore subscriber failure
      }
    }
  }
  return () => {
    listeners.delete(listener);
  };
}

export function installGlobalErrorHandlers(): () => void {
  if (installedCleanup) return installedCleanup;
  if (typeof window === 'undefined') return () => {};

  const onWindowError = (event: ErrorEvent) => {
    reportAppError('Error', event);
  };

  const onUnhandledRejection = (event: PromiseRejectionEvent) => {
    reportAppError('Unhandled Promise', event.reason ?? 'Promise rejected');
  };

  window.addEventListener('error', onWindowError);
  window.addEventListener('unhandledrejection', onUnhandledRejection);

  const cleanup = () => {
    window.removeEventListener('error', onWindowError);
    window.removeEventListener('unhandledrejection', onUnhandledRejection);
    if (installedCleanup === cleanup) {
      installedCleanup = null;
    }
  };
  installedCleanup = cleanup;
  return cleanup;
}

export function resetErrorReporterForTests(): void {
  if (installedCleanup) {
    installedCleanup();
    installedCleanup = null;
  }
  listeners.clear();
  bufferedReports.length = 0;
  recentByKey.clear();
  nextReportId = 1;
}
