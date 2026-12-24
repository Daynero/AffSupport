/** «31 грудня»: the day a deleted space goes, by the reader's own clock. */
export function dayAndMonth(value: string, language: string): string {
  const day = new Date(value);
  return Number.isFinite(day.getTime())
    ? day.toLocaleDateString(language, { day: 'numeric', month: 'long' })
    : '';
}
