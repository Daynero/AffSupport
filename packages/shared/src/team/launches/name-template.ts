export const CAMPAIGN_NAME_FIELDS = [
  'offer',
  'buyer',
  'social',
  'accountSuffix',
  'creative',
  'catalogMark',
  'catalogName',
  'budget',
  'gender',
  'age',
  'advantagePlus',
  'date',
  'ordinal',
  'adRange'
] as const;

export const CATALOG_NAME_FIELDS = [
  'creative',
  'creativeCount',
  'variant',
  'ordinal',
  'date',
  'offer',
  'buyer'
] as const;

export type CampaignNameField = (typeof CAMPAIGN_NAME_FIELDS)[number];
export type CatalogNameField = (typeof CATALOG_NAME_FIELDS)[number];

export type LaunchNameBlock<Field extends string> =
  | { kind: 'field'; field: Field; format?: 'DD/MM' | 'DD.MM.YYYY' | 'usd' }
  | { kind: 'text'; text: string }
  | { kind: 'separator'; text: string };

export function isLaunchNameTemplate<Field extends string>(
  input: unknown,
  fields: readonly Field[]
): input is LaunchNameBlock<Field>[] {
  if (!Array.isArray(input) || input.length === 0 || input.length > 100) return false;
  return input.every(block => {
    if (!block || typeof block !== 'object' || Array.isArray(block)) return false;
    if (block.kind === 'field') {
      if (!fields.includes(block.field)) return false;
      if (block.format === undefined) return true;
      if (block.field === 'date') return block.format === 'DD/MM' || block.format === 'DD.MM.YYYY';
      return block.field === 'budget' && block.format === 'usd';
    }
    return (
      (block.kind === 'text' || block.kind === 'separator') &&
      typeof block.text === 'string' &&
      block.text.length > 0 &&
      [...block.text].length <= 256
    );
  });
}

function formatLaunchNameValue(
  value: string,
  format: 'DD/MM' | 'DD.MM.YYYY' | 'usd' | undefined
): string {
  if (format === 'usd') return `$${value}`;
  if (format === 'DD/MM' || format === 'DD.MM.YYYY') {
    const date = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(value);
    if (date) {
      const [, year, month, day] = date;
      return format === 'DD/MM' ? `${day}/${month}` : `${day}.${month}.${year}`;
    }
  }
  return value;
}

/**
 * A catalog's name is a file's name, and no file in a space may have «/» in its name (Drive and
 * R2 alike, `[[:cntrl:]/]`). A catalog template with the date as DD/MM made every catalog fail
 * with INVALID_INPUT (beta, 2026-12-05); there the date reads DD.MM, and any other «/» a dot.
 */
export function catalogFileName(name: string): string {
  return name.replace(/\//gu, '.');
}

export function renderLaunchName<Field extends string>(
  blocks: readonly LaunchNameBlock<Field>[],
  values: Readonly<Partial<Record<Field, string>>>,
  maxLength: number,
  onPart?: (index: number, value: string) => void
): { name: string; truncated: boolean } {
  let name = '';
  let separator = '';
  const separatorSpans: { start: number; end: number }[] = [];
  const spans: { index: number; start: number; end: number }[] = [];
  let pendingIndex = -1;
  for (const [index, block] of blocks.entries()) {
    if (block.kind === 'separator') {
      if (name && !separator) {
        separator = block.text;
        pendingIndex = index;
      }
      continue;
    }
    const value = block.kind === 'field' ? values[block.field] : block.text;
    if (!value?.trim()) continue;
    if (separator) {
      if (onPart)
        spans.push({
          index: pendingIndex,
          start: name.length,
          end: name.length + separator.length
        });
      separatorSpans.push({ start: name.length, end: name.length + separator.length });
    }
    const start = name.length + separator.length;
    name +=
      separator + (block.kind === 'field' ? formatLaunchNameValue(value, block.format) : value);
    if (onPart) spans.push({ index, start, end: name.length });
    separator = '';
  }

  const leading = name.length - name.trimStart().length;
  const raw = name;
  const result = (value: string, truncated: boolean) => {
    if (onPart)
      for (const span of spans) {
        const text = raw.slice(
          Math.max(leading, span.start),
          Math.min(leading + value.length, span.end)
        );
        if (text) onPart(span.index, text);
      }
    return { name: value, truncated };
  };
  name = name.trim();
  const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
  for (const { index, segment } of segmenter.segment(name)) {
    if (index + segment.length > maxLength) {
      const rawIndex = index + leading;
      const clipped = separatorSpans.find(({ start, end }) => start <= rawIndex && rawIndex <= end);
      const cut = clipped ? clipped.start - leading : index;
      return result(name.slice(0, cut).trimEnd(), true);
    }
  }

  return result(name, false);
}

function catalogNameStem(fileName: string): string {
  return fileName.replace(/\.[^.]+$/u, '') || fileName;
}

export function catalogNameValues(input: {
  fileName: string;
  creativeCount: number;
  variant: number;
  ordinal?: number;
  date?: string;
  offer?: string;
  buyer?: string;
}): Partial<Record<CatalogNameField, string>> {
  return {
    creative: catalogNameStem(input.fileName),
    creativeCount: input.creativeCount > 1 ? `+${input.creativeCount - 1}` : undefined,
    variant: String(input.variant),
    ordinal: input.ordinal === undefined ? undefined : String(input.ordinal),
    date: input.date,
    offer: input.offer,
    buyer: input.buyer
  };
}

/**
 * `IN 40.mp4`, variation 2 → `IN 40_v2_catalog`: the one naming rule for a catalog sheet (024,
 * US15). The owner names the catalog on Meta the same way, so the sheet, the product and the ad
 * account all say which video and which variation it is.
 */
export function productCatalogName(videoName: string, variant: number, others = 0): string {
  /* 062: a catalog of several creatives is named for the first, `+N` for the rest. */
  const more = Number.isSafeInteger(others) && others > 0 ? `+${others}` : '';
  return `${catalogNameStem(videoName)}${more}_v${variant}_catalog`;
}
