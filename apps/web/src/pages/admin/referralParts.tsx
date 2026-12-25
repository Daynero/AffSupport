import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Check, CircleAlert, Copy } from 'lucide-react';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons';
import { Collapse, IconButton, User } from '../../components/ui/index';
import type { Language } from '../../i18n';
import { toCents } from '../../referral/format';

/** What the partner's screen and the request's screen share. */

const SAID_MS = 1600;
const LOCALE = { uk: 'uk-UA', en: 'en-US' } as const;

/** «43,40», as it stands in a money field. */
export const plainMoney = (language: Language, value: number): string =>
  new Intl.NumberFormat(LOCALE[language], {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
    useGrouping: false
  }).format(value / 100);

/** «17,5». */
export const plainNumber = (language: Language, value: number): string =>
  new Intl.NumberFormat(LOCALE[language], { maximumFractionDigits: 2 }).format(value);

/** Cents of what was typed, with a comma or a point; null when it is not a sum. */
export function typedCents(text: string): number | null {
  const plain = text.trim().replace(',', '.');
  return /^\d{1,5}(\.\d{1,2})?$/.test(plain) ? toCents(Number(plain)) : null;
}

/** True for a moment after `say()`: «Збережено», the tick of a copy. */
export function useSaid(): [boolean, () => void] {
  const [said, setSaid] = useState(false);
  const timer = useRef(0);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  return [
    said,
    () => {
      setSaid(true);
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setSaid(false), SAID_MS);
    }
  ];
}

/** Two faces of one control on one place: the second takes over while `turned`. */
export function TwoFaces({
  turned,
  first,
  second
}: {
  turned: boolean;
  first: ReactNode;
  second: ReactNode;
}) {
  return (
    <span className={turned ? 'admin-referral-faces is-turned' : 'admin-referral-faces'}>
      <span aria-hidden={turned || undefined}>{first}</span>
      <span aria-hidden={!turned || undefined}>{second}</span>
    </span>
  );
}

export function CopyIcon({ text, label }: { text: string; label: string }) {
  const [copied, say] = useSaid();
  return (
    <IconButton
      size="lg"
      label={label}
      onClick={() => {
        void navigator.clipboard?.writeText(text).then(say, () => undefined);
      }}
    >
      <TwoFaces
        turned={copied}
        first={<Copy size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />}
        second={<Check size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />}
      />
    </IconButton>
  );
}

export function Person({ name, email }: { name: string; email: string | null }) {
  return (
    <User
      size="md"
      className="admin-referral-person"
      avatar={<span aria-hidden="true">{name.trim().charAt(0).toUpperCase()}</span>}
      name={name}
      meta={email && email !== name ? email : undefined}
    />
  );
}

/** A field that says below itself what is wrong; the words fold in and out. */
export function WhyField({
  id,
  label,
  why,
  children
}: {
  /** The field's own id; what is wrong is `{id}-why`. */
  id: string;
  label: string;
  why: string | null;
  children: ReactNode;
}) {
  const said = useRef('');
  if (why) said.current = why;
  return (
    <div className="admin-referral-field">
      <label className="admin-referral-quiet" htmlFor={id}>
        {label}
      </label>
      {children}
      <Collapse open={why !== null}>
        <p className="admin-referral-why" id={`${id}-why`} role="alert">
          <CircleAlert size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
          {said.current}
        </p>
      </Collapse>
    </div>
  );
}
