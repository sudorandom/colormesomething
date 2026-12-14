const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * Formats a `Date` (or epoch ms) into a local-timezone calendar ISO date string (`YYYY-MM-DD`).
 */
export function getLocalDateIso(date: Date | number = new Date()): string {
  const d = typeof date === 'number' ? new Date(date) : date;
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/**
 * Validates that a value is a real calendar date formatted as `YYYY-MM-DD`.
 */
export function isValidIsoDate(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const match = ISO_DATE_RE.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const check = new Date(Date.UTC(year, month - 1, day));
  return (
    check.getUTCFullYear() === year &&
    check.getUTCMonth() === month - 1 &&
    check.getUTCDate() === day
  );
}

/**
 * Adds `deltaDays` calendar days to an ISO `YYYY-MM-DD` date string (UTC-safe, no DST drift).
 */
export function addDaysToIsoDate(isoDate: string, deltaDays: number): string {
  const match = ISO_DATE_RE.exec(isoDate);
  if (!match) return isoDate;
  const dt = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  dt.setUTCDate(dt.getUTCDate() + deltaDays);
  const year = dt.getUTCFullYear();
  const month = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const day = String(dt.getUTCDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/**
 * Returns true when a sheet is unlocked on `todayIso` (local calendar date).
 * Non-daily sheets (no `dailyDate`) are always available. Daily sheets stay hidden
 * before their scheduled calendar date.
 */
export function isSheetAvailableOnDate(
  sheet: { dailyDate?: string },
  todayIso: string = getLocalDateIso(),
): boolean {
  if (!sheet.dailyDate) return true;
  if (!isValidIsoDate(sheet.dailyDate)) return true;
  return sheet.dailyDate <= todayIso;
}

/**
 * Filters out scheduled future daily sheets whose `dailyDate` is after `todayIso`.
 */
export function filterAvailableSheets<T extends { dailyDate?: string }>(
  sheets: readonly T[],
  todayIso: string = getLocalDateIso(),
): T[] {
  return sheets.filter((sheet) => isSheetAvailableOnDate(sheet, todayIso));
}
