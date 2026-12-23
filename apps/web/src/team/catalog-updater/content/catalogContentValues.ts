import {
  CATALOG_CONTENT_PLACES,
  CATALOG_CONTENT_PRICE_MAX,
  CATALOG_CONTENT_TEXT_MAX,
  catalogContentPriceOf,
  type CatalogContentAction,
  type CatalogContentPlace
} from '@video-compressor/shared';
import type { TranslationKey } from '../../../i18n';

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
  op: 'prefix' | 'suffix';
  text: string;
}
export const EMPTY_TEXT: TextFields = { field: 'title', op: 'prefix', text: '' };

/** What the «Find → replace» tab's fields say; `in` is the places it changes. */
export interface FindFields {
  find: string;
  replace: string;
  in: readonly CatalogContentPlace[];
}
export const EMPTY_FIND: FindFields = { find: '', replace: '', in: CATALOG_CONTENT_PLACES };

export type ValuesField = 'from' | 'to' | 'saleFrom' | 'saleTo' | 'find' | 'replace' | 'text';
/** Why a field cannot make an action, in the word that stands under it. */
export interface ValuesWord {
  key: TranslationKey;
  values?: Record<string, number>;
}
/** The action the fields make; `invalid` names the fields that cannot make one (no preview then). */
export interface ValuesResult {
  action: CatalogContentAction | null;
  invalid: ReadonlyMap<ValuesField, ValuesWord>;
}

const percent = (value: string): number | null => {
  const match = /^(\d{1,9})\s*%?$/u.exec(value.trim());
  return match ? Number(match[1]) : null;
};

export function priceAction(fields: PriceFields): ValuesResult {
  const invalid = new Map<ValuesField, ValuesWord>();
  // An empty field is not a mistake yet; anything else is a whole number in its bounds or a word.
  const read = (
    key: 'from' | 'to' | 'saleFrom' | 'saleTo',
    parse: (value: string) => number | null,
    max: number
  ): number | null => {
    if (!fields[key].trim()) return null;
    const value = parse(fields[key]);
    if (value === null) invalid.set(key, { key: 'catalogContentValueWhole' });
    else if (value < 1 || value > max)
      invalid.set(key, { key: 'catalogContentValueBounds', values: { from: 1, to: max } });
    return value;
  };
  const from = read('from', catalogContentPriceOf, CATALOG_CONTENT_PRICE_MAX);
  const to = read('to', catalogContentPriceOf, CATALOG_CONTENT_PRICE_MAX);
  if (invalid.size === 0 && from !== null && to !== null && from > to)
    invalid.set('to', { key: 'catalogContentValueOrder' });
  let discount: 'keep' | 'none' | { from: number; to: number } | null = null;
  if (fields.sale === 'range') {
    const saleFrom = read('saleFrom', percent, 99);
    const saleTo = read('saleTo', percent, 99);
    if (
      !invalid.has('saleFrom') &&
      !invalid.has('saleTo') &&
      saleFrom !== null &&
      saleTo !== null &&
      saleFrom > saleTo
    )
      invalid.set('saleTo', { key: 'catalogContentValueOrder' });
    if (saleFrom !== null && saleTo !== null) discount = { from: saleFrom, to: saleTo };
  } else discount = fields.sale;
  if (from === null || to === null || discount === null || invalid.size > 0)
    return { action: null, invalid };
  return { action: { kind: 'price', price: { from, to }, discount }, invalid };
}

const tooLong = (invalid: Map<ValuesField, ValuesWord>, field: ValuesField, value: string) => {
  if (value.length > CATALOG_CONTENT_TEXT_MAX)
    invalid.set(field, { key: 'catalogContentProblemTooLong' });
};

export function textAction(fields: TextFields): ValuesResult {
  const invalid = new Map<ValuesField, ValuesWord>();
  tooLong(invalid, 'text', fields.text);
  return {
    action:
      fields.text && invalid.size === 0
        ? { kind: 'text', field: fields.field, op: fields.op, text: fields.text }
        : null,
    invalid
  };
}

export function findAction(fields: FindFields): ValuesResult {
  const invalid = new Map<ValuesField, ValuesWord>();
  tooLong(invalid, 'find', fields.find);
  tooLong(invalid, 'replace', fields.replace);
  return {
    action:
      fields.find && invalid.size === 0
        ? { kind: 'find', find: fields.find, replace: fields.replace, in: [...fields.in] }
        : null,
    invalid
  };
}
