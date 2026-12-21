import type { KeyboardEvent } from 'react';
import { FormField, Input, SegmentedControl } from '../../../components/ui/index';
import { useI18n } from '../../../i18n';
import type { ValuesResult, PriceFields, TextFields } from './catalogContentValues';

/** The fields of the «Price» and «Text» tabs (091, wave 5b); the window owns what they say. */

interface FormProps<T> {
  fields: T;
  onChange: (next: T) => void;
  result: ValuesResult;
  onEnter: (event: KeyboardEvent<HTMLInputElement>) => void;
}

const digits = (value: string) => value.replace(/[^\d]/gu, '').slice(0, 9);

export function CatalogContentPriceForm({
  fields,
  onChange,
  result,
  onEnter
}: FormProps<PriceFields>) {
  const { t } = useI18n();
  const number = (key: 'from' | 'to' | 'saleFrom' | 'saleTo', label: string) => (
    <FormField>
      <Input
        aria-label={label}
        inputMode="numeric"
        autoComplete="off"
        invalid={result.invalid.has(key)}
        value={fields[key]}
        onChange={event => onChange({ ...fields, [key]: digits(event.target.value) })}
        onKeyDown={onEnter}
      />
    </FormField>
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
  const set = <K extends keyof TextFields>(key: K, value: TextFields[K]) =>
    onChange({ ...fields, [key]: value });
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
        onChange={next => set('field', next as TextFields['field'])}
      />
      <SegmentedControl
        size="sm"
        label={t('catalogContentTextOp')}
        value={fields.op}
        options={[
          { value: 'find', label: t('catalogContentModeFind') },
          { value: 'prefix', label: t('catalogContentOpPrefix') },
          { value: 'suffix', label: t('catalogContentOpSuffix') }
        ]}
        onChange={next => set('op', next as TextFields['op'])}
      />
      {fields.op === 'find' ? (
        <div className="catalog-content-pair">
          <FormField>
            <Input
              aria-label={t('catalogContentFind')}
              autoComplete="off"
              spellCheck={false}
              invalid={result.invalid.has('find')}
              value={fields.find}
              onChange={event => set('find', event.target.value)}
              onKeyDown={onEnter}
            />
          </FormField>
          <FormField>
            <Input
              aria-label={t('catalogContentReplaceWith')}
              autoComplete="off"
              spellCheck={false}
              value={fields.replace}
              onChange={event => set('replace', event.target.value)}
              onKeyDown={onEnter}
            />
          </FormField>
        </div>
      ) : (
        <FormField>
          <Input
            aria-label={t('catalogContentTextValue')}
            autoComplete="off"
            spellCheck={false}
            invalid={result.invalid.has('text')}
            value={fields.text}
            onChange={event => set('text', event.target.value)}
            onKeyDown={onEnter}
          />
        </FormField>
      )}
    </>
  );
}
