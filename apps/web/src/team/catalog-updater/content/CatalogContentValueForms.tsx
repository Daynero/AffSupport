import { useId, type KeyboardEvent } from 'react';
import { CATALOG_CONTENT_PLACES, type CatalogContentFound } from '@video-compressor/shared';
import { Checkbox, FormField, Input, SegmentedControl } from '../../../components/ui/index';
import { useI18n } from '../../../i18n';
import type {
  FindFields,
  PriceFields,
  TextFields,
  ValuesField,
  ValuesResult
} from './catalogContentValues';
import { CATALOG_CONTENT_FIELD_WORDS } from './catalogContentWords';

/** The fields of the «Price», «Text» and «Find → replace» tabs (091, wave 5b); the window owns what they say. */

type OnEnter = (event: KeyboardEvent<HTMLInputElement>) => void;
interface FormProps<T> {
  fields: T;
  onChange: (next: T) => void;
  result: ValuesResult;
  onEnter: OnEnter;
}

/** One field: its name above it, the word of what is wrong under it. */
function ValueField({
  name,
  label,
  value,
  number = false,
  result,
  onChange,
  onEnter
}: {
  name: ValuesField;
  label: string;
  value: string;
  number?: boolean;
  result: ValuesResult;
  onChange: (value: string) => void;
  onEnter: OnEnter;
}) {
  const { t } = useI18n();
  const id = useId();
  const word = result.invalid.get(name);
  return (
    <FormField label={label} htmlFor={id} error={word ? t(word.key, word.values) : undefined}>
      <Input
        id={id}
        inputMode={number ? 'numeric' : undefined}
        autoComplete="off"
        spellCheck={false}
        invalid={Boolean(word)}
        value={value}
        onChange={event => onChange(event.target.value)}
        onKeyDown={onEnter}
      />
    </FormField>
  );
}

export function CatalogContentPriceForm({
  fields,
  onChange,
  result,
  onEnter
}: FormProps<PriceFields>) {
  const { t } = useI18n();
  // As typed: a comma that was dropped in silence made «12,5» a price of 125.
  const number = (name: 'from' | 'to' | 'saleFrom' | 'saleTo', label: string) => (
    <ValueField
      number
      name={name}
      label={label}
      value={fields[name]}
      result={result}
      onChange={value => onChange({ ...fields, [name]: value })}
      onEnter={onEnter}
    />
  );
  return (
    <>
      <div className="catalog-content-pair">
        {number('from', t('catalogContentPriceFrom'))}
        {number('to', t('catalogContentPriceTo'))}
      </div>
      <SegmentedControl
        size="sm"
        label={t('catalogContentDiscount')}
        value={fields.sale}
        options={[
          { value: 'keep', label: t('catalogContentDiscountKeep') },
          { value: 'none', label: t('catalogContentDiscountNone') },
          { value: 'range', label: t('catalogContentDiscountRange') }
        ]}
        onChange={next => onChange({ ...fields, sale: next as PriceFields['sale'] })}
      />
      {fields.sale === 'range' && (
        <div className="catalog-content-pair">
          {number('saleFrom', t('catalogContentDiscountFrom'))}
          {number('saleTo', t('catalogContentDiscountTo'))}
        </div>
      )}
    </>
  );
}

export function CatalogContentTextForm({
  fields,
  onChange,
  result,
  onEnter
}: FormProps<TextFields>) {
  const { t } = useI18n();
  return (
    <>
      <SegmentedControl
        size="sm"
        label={t('catalogContentTextField')}
        value={fields.field}
        options={[
          { value: 'title', label: t('catalogContentFieldTitle') },
          { value: 'description', label: t('catalogContentFieldDescription') },
          { value: 'both', label: t('catalogContentFieldBoth') }
        ]}
        onChange={next => onChange({ ...fields, field: next as TextFields['field'] })}
      />
      <SegmentedControl
        size="sm"
        label={t('catalogContentTextOp')}
        value={fields.op}
        options={[
          { value: 'prefix', label: t('catalogContentOpPrefix') },
          { value: 'suffix', label: t('catalogContentOpSuffix') }
        ]}
        onChange={next => onChange({ ...fields, op: next as TextFields['op'] })}
      />
      <ValueField
        name="text"
        label={t('catalogContentTextValue')}
        value={fields.text}
        result={result}
        onChange={text => onChange({ ...fields, text })}
        onEnter={onEnter}
      />
    </>
  );
}

/**
 * What to look for, what to put instead, and where: every place is searched and says how many rows
 * hold it, a place switched off keeps its count and is not changed.
 */
export function CatalogContentFindForm({
  fields,
  onChange,
  result,
  onEnter,
  found
}: FormProps<FindFields> & { found: CatalogContentFound | null }) {
  const { t } = useI18n();
  return (
    <>
      <div className="catalog-content-pair">
        <ValueField
          name="find"
          label={t('catalogContentFind')}
          value={fields.find}
          result={result}
          onChange={find => onChange({ ...fields, find })}
          onEnter={onEnter}
        />
        <ValueField
          name="replace"
          label={t('catalogContentReplaceWith')}
          value={fields.replace}
          result={result}
          onChange={replace => onChange({ ...fields, replace })}
          onEnter={onEnter}
        />
      </div>
      <ul className="catalog-content-list" aria-label={t('catalogContentTextField')}>
        {CATALOG_CONTENT_PLACES.map(place => (
          <li key={place}>
            <Checkbox
              size="sm"
              label={t(CATALOG_CONTENT_FIELD_WORDS[place])}
              checked={fields.in.includes(place)}
              onChange={checked =>
                onChange({
                  ...fields,
                  in: CATALOG_CONTENT_PLACES.filter(other =>
                    other === place ? checked : fields.in.includes(other)
                  )
                })
              }
            />
            <span className="catalog-content-count">{found ? found[place] : '—'}</span>
          </li>
        ))}
      </ul>
    </>
  );
}
