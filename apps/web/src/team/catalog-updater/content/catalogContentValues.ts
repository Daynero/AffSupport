import type { CatalogContentAction } from '@video-compressor/shared';
import { CATALOG_CONTENT_PRICE_MAX, CATALOG_CONTENT_TEXT_MAX } from '@video-compressor/shared';

/** What the «Price» tab's fields say (strings, as typed). */
export interface PriceFields {
  from: string;
  to: string;
  sale: 'keep' | 'none' | 'range';
  saleFrom: string;
  saleTo: string;
}
export const EMPTY_PRICE: PriceFields = {
  from: '',
  to: '',
  sale: 'keep',
  saleFrom: '',
  saleTo: ''
};

/** What the «Text» tab's fields say. */
export interface TextFields {
  field: 'title' | 'description' | 'both';
  op: 'find' | 'prefix' | 'suffix';
  find: string;
  replace: string;
  text: string;
}
export const EMPTY_TEXT: TextFields = {
  field: 'title',
  op: 'find',
  find: '',
  replace: '',
  text: ''
};

/** The action the fields make; `invalid` names the fields that cannot make one (no preview then). */
export interface ValuesResult {
  action: CatalogContentAction | null;
  invalid: ReadonlySet<'from' | 'to' | 'saleFrom' | 'saleTo' | 'find' | 'text'>;
}

const whole = (value: string) => (/^\d{1,9}$/u.test(value.trim()) ? Number(value.trim()) : null);

export function priceAction(fields: PriceFields): ValuesResult {
  const invalid = new Set<'from' | 'to' | 'saleFrom' | 'saleTo'>();
  const from = whole(fields.from);
  const to = whole(fields.to);
  if (fields.from.trim() && (from === null || from < 1 || from > CATALOG_CONTENT_PRICE_MAX))
    invalid.add('from');
  if (fields.to.trim() && (to === null || to < 1 || to > CATALOG_CONTENT_PRICE_MAX))
    invalid.add('to');
  if (from !== null && to !== null && from > to) invalid.add('to');
  let discount: 'keep' | 'none' | { from: number; to: number } | null = null;
  if (fields.sale === 'range') {
    const saleFrom = whole(fields.saleFrom);
    const saleTo = whole(fields.saleTo);
    if (fields.saleFrom.trim() && (saleFrom === null || saleFrom < 1 || saleFrom > 99))
      invalid.add('saleFrom');
    if (fields.saleTo.trim() && (saleTo === null || saleTo < 1 || saleTo > 99))
      invalid.add('saleTo');
    if (saleFrom !== null && saleTo !== null && saleFrom > saleTo) invalid.add('saleTo');
    if (saleFrom !== null && saleTo !== null) discount = { from: saleFrom, to: saleTo };
  } else discount = fields.sale;
  if (from === null || to === null || discount === null || invalid.size > 0)
    return { action: null, invalid };
  return { action: { kind: 'price', price: { from, to }, discount }, invalid };
}

export function textAction(fields: TextFields): ValuesResult {
  const invalid = new Set<'find' | 'text'>();
  const longest = Math.max(fields.find.length, fields.replace.length, fields.text.length);
  if (longest > CATALOG_CONTENT_TEXT_MAX) invalid.add(fields.op === 'find' ? 'find' : 'text');
  if (invalid.size > 0) return { action: null, invalid };
  if (fields.op === 'find')
    return fields.find
      ? {
          action: {
            kind: 'text',
            field: fields.field,
            op: 'find',
            find: fields.find,
            replace: fields.replace
          },
          invalid
        }
      : { action: null, invalid };
  return fields.text
    ? { action: { kind: 'text', field: fields.field, op: fields.op, text: fields.text }, invalid }
    : { action: null, invalid };
}

/** The value of an action as one quiet line for the history (never sent to telemetry). */
export function noteOfValues(action: CatalogContentAction): string {
  if (action.kind === 'price') {
    const range = (r: { from: number; to: number }, unit: string) =>
      r.from === r.to ? `${r.from}${unit}` : `${r.from}–${r.to}${unit}`;
    const sale =
      action.discount === 'keep'
        ? ''
        : action.discount === 'none'
          ? ' · 0%'
          : ` · −${range(action.discount, '%')}`;
    return `$${range(action.price, '')}${sale}`;
  }
  if (action.kind === 'text')
    return action.op === 'find'
      ? `${action.find} → ${action.replace}`
      : action.op === 'prefix'
        ? `${action.text}…`
        : `…${action.text}`;
  return '';
}
