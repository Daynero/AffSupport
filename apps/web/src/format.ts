// Ukrainian readers see "94,1 КБ", not "94.1 KB": the unit follows the language like the comma does.
const SIZE_UNITS_EN = ['B', 'KB', 'MB', 'GB', 'TB'];
const SIZE_UNITS_UK = ['Б', 'КБ', 'МБ', 'ГБ', 'ТБ'];

export const sizeUnits = (locale: string) =>
  locale.startsWith('uk') ? SIZE_UNITS_UK : SIZE_UNITS_EN;

export function formatSize(bytes: number | null | undefined, locale = 'en'): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes)) return '—';
  const units = sizeUnits(locale);
  let value = Math.max(0, bytes);
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  const digits = value >= 100 || unit === 0 ? 0 : value >= 10 ? 1 : 2;
  return `${new Intl.NumberFormat(locale, { maximumFractionDigits: digits }).format(value)} ${units[unit]}`;
}

/**
 * What a space holds, in the gigabytes a plan is sold in (1 GB = 10⁹): 20 GB bought read «20 ГБ»,
 * not «18,6 ГБ». Every storage screen writes sizes with this one; a file elsewhere, with formatSize.
 */
export function formatStorage(bytes: number, locale = 'en'): string {
  const units = sizeUnits(locale);
  let value = Math.max(0, bytes);
  let unit = 0;
  while (value >= 1000 && unit < units.length - 1) {
    value /= 1000;
    unit++;
  }
  const digits = value >= 100 || unit === 0 ? 0 : value >= 10 ? 1 : 2;
  return `${new Intl.NumberFormat(locale, { maximumFractionDigits: digits }).format(value)} ${units[unit]}`;
}

export function formatDuration(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds)) return '—';
  const total = Math.max(0, Math.floor(seconds));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const remaining = total % 60;
  return [hours, minutes, remaining].map(value => String(value).padStart(2, '0')).join(':');
}

export function formatDurationWords(
  seconds: number | null | undefined,
  locale: 'en' | 'uk' = 'en'
) {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds)) return '—';
  const total = Math.max(0, Math.round(seconds));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const remaining = total % 60;
  const parts: string[] = [];
  if (hours) parts.push(`${hours} ${locale === 'uk' ? 'год' : 'hr'}`);
  if (minutes || hours) parts.push(`${minutes} ${locale === 'uk' ? 'хв' : 'min'}`);
  if (remaining || !parts.length) parts.push(`${remaining} ${locale === 'uk' ? 'с' : 'sec'}`);
  return parts.join(' ');
}

export function formatElapsed(milliseconds: number | null | undefined): string {
  if (milliseconds === null || milliseconds === undefined) return '00:00:00';
  return formatDuration(milliseconds / 1000);
}

export function formatFps(value: number | null | undefined, locale = 'en'): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  return new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(value);
}

export function formatBitrate(bitsPerSecond: number | null | undefined, locale = 'en'): string {
  if (bitsPerSecond === null || bitsPerSecond === undefined || !Number.isFinite(bitsPerSecond)) {
    return '—';
  }
  if (bitsPerSecond >= 1_000_000) {
    return `${new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(bitsPerSecond / 1_000_000)} Mbps`;
  }
  return `${new Intl.NumberFormat(locale, { maximumFractionDigits: 0 }).format(bitsPerSecond / 1000)} kbps`;
}

export function formatCodec(value: string | null | undefined): string {
  if (!value) return '—';
  const codecs: Record<string, string> = {
    h264: 'H.264',
    hevc: 'HEVC',
    h265: 'H.265',
    av1: 'AV1',
    vp9: 'VP9',
    mpeg4: 'MPEG-4'
  };
  return codecs[value.toLowerCase()] ?? value.toUpperCase();
}

export function compactPath(value: string): string {
  const normalized = value.replace(/\\/g, '/');
  const segments = normalized.split('/').filter(Boolean);
  if (segments.length <= 3) return value;
  return `…/${segments.slice(-3).join('/')}`;
}

/**
 * A file's modified date, the way a drive listing shows it: day and month, and
 * the year only when it is not the current one. Empty for a missing date.
 */
export function formatDate(value: string | null | undefined, locale = 'en'): string {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const sameYear = date.getFullYear() === new Date().getFullYear();
  return new Intl.DateTimeFormat(locale, {
    day: 'numeric',
    month: 'short',
    ...(sameYear ? {} : { year: 'numeric' })
  }).format(date);
}

/** When something was done, the way a drive listing says it: the time for today, else the date. */
export function formatMoment(at: number, locale = 'en'): string {
  const date = new Date(at);
  return date.toDateString() === new Date().toDateString()
    ? new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit' }).format(date)
    : formatDate(date.toISOString(), locale);
}

/**
 * A calendar day (`YYYY-MM-DD`, no time zone) as a list shows it: "12 лист.",
 * with the year only when it is not the current one. Read at local noon so no
 * offset can move it to the neighbouring day.
 */
export function formatDayValue(value: string, locale = 'en'): string {
  const date = new Date(`${value}T12:00:00`);
  if (Number.isNaN(date.getTime())) return value;
  const sameYear = date.getFullYear() === new Date().getFullYear();
  return new Intl.DateTimeFormat(locale, {
    day: 'numeric',
    month: 'short',
    ...(sameYear ? {} : { year: 'numeric' })
  }).format(date);
}

/**
 * A Google-native file (a sheet, a doc) has no bytes of its own: Drive reports 0 or 1, and
 * "1 B" beside a hundred-row catalog says something untrue (024, US23).
 */
export function displayedSize(
  sizeBytes: number | null,
  mimeType: string | null,
  locale = 'en'
): string | null {
  if (sizeBytes === null || mimeType?.startsWith('application/vnd.google-apps')) return null;
  return formatStorage(sizeBytes, locale);
}
