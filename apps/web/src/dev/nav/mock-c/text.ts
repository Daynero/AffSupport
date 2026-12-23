export function gb(value: number): string {
  return value.toLocaleString('uk-UA', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
}

export function count(value: number, one: string, few: string, many: string): string {
  const tens = value % 100;
  const units = value % 10;
  const word =
    tens > 10 && tens < 20 ? many : units === 1 ? one : units > 1 && units < 5 ? few : many;
  return `${value.toLocaleString('uk-UA')} ${word}`;
}
