/** Times and lengths as the Studio writes them. */

/**
 * "1:05", "0:03.5" — minutes and whole seconds that have passed; tenths when asked, to the
 * nearest one, as the fields beside the strip write them, after the locale's mark.
 */
export function formatTimelineMs(ms: number, tenths = false, decimal = '.'): string {
  const safe = Math.max(0, Number.isFinite(ms) ? ms : 0);
  const totalTenths = tenths ? Math.round(safe / 100) : Math.floor(safe / 100);
  const minutes = Math.floor(totalTenths / 600);
  const seconds = Math.floor((totalTenths % 600) / 10);
  const base = `${minutes}:${String(seconds).padStart(2, '0')}`;
  return tenths ? `${base}${decimal}${totalTenths % 10}` : base;
}

/** The language's decimal mark, as Intl writes it: "," in Ukrainian. */
export const decimalMark = (language: string): string => (0.5).toLocaleString(language)[1] ?? '.';

/** A time, a length in seconds and a span, as the timeline writes them in a language. */
export function timelineWords(language: string) {
  const mark = decimalMark(language);
  const at = (ms: number) => formatTimelineMs(ms, true, mark);
  return {
    at,
    length: (p: { startMs: number; endMs: number }) =>
      ((p.endMs - p.startMs) / 1000).toLocaleString(language, {
        minimumFractionDigits: 1,
        maximumFractionDigits: 1
      }),
    span: (p: { startMs: number; endMs: number }) => `${at(p.startMs)}–${at(p.endMs)}`
  };
}
