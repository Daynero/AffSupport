import { useEffect, useId } from 'react';
import { FormField, Select } from '../../components/ui/index';
import { useHelperChoice } from './useHelperChoice';

/** What the invitation needs to know of the choice made in the field. */
export interface HelperPick {
  /** Whose helper is invited; null for a buyer's seat. */
  helperOf: string | null;
  /** The words of `HELPER_SEATS_FULL`. */
  full: string;
  /** A buyer's own helper is invited: a place for them is theirs to ask for. */
  place: boolean;
  /** Reads the pool anew. */
  reload: () => void;
}

/** «Чий помічник» in the invitation's form; nothing where there is nothing to choose. */
export function HelperField({
  disabled,
  onPick,
  ...of
}: Parameters<typeof useHelperChoice>[0] & {
  disabled: boolean;
  onPick: (pick: HelperPick | null) => void;
}) {
  const id = useId();
  const { choice, reload } = useHelperChoice(of);
  const { helperOf = null, full, place = false } = choice ?? {};
  useEffect(() => {
    if (full === undefined) return;
    onPick({ helperOf, full, place, reload });
    return () => onPick(null);
  }, [full, helperOf, onPick, place, reload]);
  if (!choice) return null;
  return (
    <FormField className="col-span-full" label={<span id={id}>{choice.label}</span>}>
      <Select
        aria-labelledby={id}
        value={choice.value}
        disabled={disabled}
        options={choice.options}
        onChange={choice.onChange}
      />
    </FormField>
  );
}
