import { useId, useState, type ReactNode } from 'react';
import { Copy } from 'lucide-react';
import type { CrewAmount, CrewLead } from '../../api/crew-people';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons';
import { Button, Collapse, Input, InputNumber, Modal } from '../../components/ui/index';
import { ownEscape } from '../../lib/own-escape';
import { teamErrorMessageFor } from '../errors';
import { usePoolWords } from '../pool/usePoolWords';
import { GB_STEP, missingGb, mostGb } from './useCrewPeople';

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/u;
const MOST_MEMBERS = 1000;

function useEmail(first: string, ownEmail: string | null) {
  const [email, setEmail] = useState(first);
  const [wrong, setWrong] = useState<'crewEmailWrong' | 'crewEmailOwn' | null>(null);
  return {
    email,
    wrong,
    type: (value: string) => {
      setWrong(null);
      setEmail(value);
    },
    /** The address as it is sent; null for one that is not. */
    check: (): string | null => {
      const to = email.trim();
      const problem = !EMAIL.test(to)
        ? 'crewEmailWrong'
        : to.toLowerCase() === ownEmail?.trim().toLowerCase()
          ? 'crewEmailOwn'
          : null;
      setWrong(problem);
      return problem ? null : to;
    }
  };
}

function EmailField({ field }: { field: ReturnType<typeof useEmail> }) {
  const { t } = usePoolWords();
  const id = useId();
  return (
    <div className="crew-field">
      <label htmlFor={id}>{t('crewPlaceEmail')}</label>
      <Input
        id={id}
        autoFocus
        required
        type="email"
        maxLength={320}
        invalid={field.wrong !== null}
        aria-describedby={field.wrong ? `${id}-wrong` : undefined}
        value={field.email}
        onChange={event => field.type(event.target.value)}
      />
      {field.wrong && (
        <p id={`${id}-wrong`} className="crew-field-wrong" role="alert">
          {t(field.wrong)}
        </p>
      )}
    </div>
  );
}

/** A person is an address and the room they get; the link is what they are sent. */
export function AddPerson({
  people,
  ownEmail,
  offer,
  onAdd,
  onCopy,
  onCancel
}: {
  people: CrewLead;
  ownEmail: string | null;
  /** Leads to where a plan that has a price is made bigger; nothing where it is not sold. */
  offer(label: string, added: Partial<CrewAmount>): ReactNode;
  /** Adds to the plan what it lacks, writes the invitation down and copies its link. */
  onAdd(email: string, gb: number, lacking: Partial<CrewAmount> | null): Promise<void>;
  /** Copies the link of somebody who is invited already. */
  onCopy(id: string): Promise<void>;
  onCancel(): void;
}) {
  const { t, gb: gbText } = usePoolWords();
  const sizeId = useId();
  const field = useEmail('', ownEmail);
  const [gb, setGb] = useState(people.personGb);
  const [sending, setSending] = useState(false);
  const [refused, setRefused] = useState<unknown>(null);
  const { free } = people;
  const typed = field.email.trim().toLowerCase();
  // The same address is the same place: there is nothing to buy for it, only its link to send again.
  const asked = people.places.find(
    place => place.state === 'waits' && place.email.toLowerCase() === typed
  );
  const noSeat = !asked && free !== null && free.people < 1;
  const most = mostGb(people, 0, noSeat ? 1 : 0);
  const tooMuch = !asked && free !== null && gb > most;
  const missing = free && !asked && !noSeat ? missingGb(free.gb, gb) : 0;
  const lacking: Partial<CrewAmount> | null = noSeat
    ? { people: 1, gb: Math.max(people.personGb, missingGb(free.gb, gb)) }
    : missing > 0
      ? { gb: missing }
      : null;
  // A plan without a price gets it on the same press.
  const stuck = lacking !== null && !people.stays;
  const lacks = noSeat
    ? t('crewNoSeats')
    : t('crewFree', { gb: gbText(Math.max(0, free?.gb ?? 0)) });
  const said = asked
    ? t('crewAsked')
    : tooMuch
      ? t('crewMostGb', { gb: gbText(most) })
      : !lacking || stuck
        ? lacks
        : noSeat
          ? `${lacks} ${t('crewSeatAdds', { gb: gbText(lacking.gb ?? 0) })} ${t('crewNoCharge')}`
          : `${lacks}. ${t('crewNoCharge')}`;
  const send = async () => {
    const to = field.check();
    if (!to || stuck || tooMuch) return;
    setSending(true);
    setRefused(null);
    try {
      await (asked ? onCopy(asked.id) : onAdd(to, gb, lacking));
    } catch (error) {
      setRefused(error);
    }
    setSending(false);
  };
  return (
    <form
      className="crew-add"
      noValidate
      aria-label={t('crewAddPerson')}
      onKeyDown={ownEscape(true, onCancel)}
      onSubmit={event => {
        event.preventDefault();
        void send();
      }}
    >
      <EmailField field={field} />
      {free && (
        <div className="crew-field is-size">
          <span id={sizeId}>{t('crewStorage')}</span>
          <InputNumber
            steppers
            aria-labelledby={sizeId}
            suffix={t('poolUnit')}
            stepDownLabel={t('crewStorageLess', { name: t('crewAddPerson') })}
            stepUpLabel={t('crewStorageMore', { name: t('crewAddPerson') })}
            min={0}
            step={GB_STEP}
            exact
            invalid={tooMuch}
            disabled={asked !== undefined}
            value={asked?.gb ?? gb}
            onChange={value => setGb(Number.isFinite(value) ? value : 0)}
          />
        </div>
      )}
      <Collapse open={asked !== undefined || tooMuch || lacking !== null} className="crew-add-lack">
        <div className="crew-person-lack" role="status">
          <span>{said}</span>
          {stuck &&
            !tooMuch &&
            offer(
              noSeat ? t('crewBuySeat') : t('crewBuyStorage', { gb: gbText(missing) }),
              lacking
            )}
        </div>
      </Collapse>
      {refused !== null && (
        <p className="crew-field-wrong" role="alert">
          {teamErrorMessageFor(refused, t)}
        </p>
      )}
      <div className="crew-add-foot">
        <Button
          type="submit"
          loading={sending}
          disabled={stuck || tooMuch || !field.email.trim()}
          leading={<Copy size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />}
        >
          {!lacking || stuck
            ? t('crewCopyLink')
            : noSeat
              ? t('crewBuySeatCopy')
              : t('crewBuyStorageCopy', { gb: gbText(missing) })}
        </Button>
        <Button variant="ghost" color="neutral" onClick={onCancel}>
          {t('cancel')}
        </Button>
      </div>
    </form>
  );
}

function SmallDialog({
  title,
  busy,
  refused,
  onClose,
  onSave,
  children
}: {
  title: string;
  busy: boolean;
  refused: string | null;
  onClose(): void;
  onSave(): void;
  children: ReactNode;
}) {
  const { t } = usePoolWords();
  return (
    <Modal nested size="sm" title={title} busy={busy} onClose={onClose}>
      <form
        className="crew-add"
        noValidate
        onSubmit={event => {
          event.preventDefault();
          onSave();
        }}
      >
        {children}
        {refused && (
          <p className="crew-field-wrong" role="alert">
            {refused}
          </p>
        )}
        <div className="crew-add-foot">
          <Button type="submit" loading={busy}>
            {t('crewSave')}
          </Button>
          <Button variant="ghost" color="neutral" onClick={onClose}>
            {t('cancel')}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

/** Saves and closes; refused, it stays with what was typed and says why. */
function useSaving(problem: string | null, onClose: () => void) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  return {
    busy,
    refused: failed ? problem : null,
    save: async (make: () => Promise<boolean>) => {
      setBusy(true);
      const done = await make();
      setBusy(false);
      setFailed(!done);
      if (done) onClose();
    }
  };
}

/** How many may work in the space of one person. */
export function MembersDialog({
  name,
  members,
  least,
  most,
  problem,
  onSave,
  onClose
}: {
  name: string;
  members: number;
  least: number;
  /** Of the plan; null where only the product limits it. */
  most: number | null;
  /** What the server said no with. */
  problem: string | null;
  onSave(members: number): Promise<boolean>;
  onClose(): void;
}) {
  const { t } = usePoolWords();
  const titleId = useId();
  const [value, setValue] = useState(members);
  const { busy, refused, save } = useSaving(problem, onClose);
  return (
    <SmallDialog
      title={t('crewSpaceMembersTitle')}
      busy={busy}
      refused={refused}
      onClose={onClose}
      onSave={() => (value === members ? onClose() : void save(() => onSave(value)))}
    >
      <div className="crew-field is-size">
        <span id={titleId}>{name}</span>
        <InputNumber
          steppers
          aria-labelledby={titleId}
          min={least}
          max={Math.min(most ?? MOST_MEMBERS, MOST_MEMBERS)}
          step={1}
          value={value}
          onChange={next => setValue(Number.isFinite(next) ? next : members)}
        />
      </div>
    </SmallDialog>
  );
}

/** Another address for the same place: the link stays, and only that person can use it. */
export function EmailDialog({
  email,
  ownEmail,
  problem,
  onSave,
  onClose
}: {
  email: string;
  ownEmail: string | null;
  problem: string | null;
  onSave(email: string): Promise<boolean>;
  onClose(): void;
}) {
  const { t } = usePoolWords();
  const field = useEmail(email, ownEmail);
  const { busy, refused, save } = useSaving(problem, onClose);
  return (
    <SmallDialog
      title={t('crewChangeEmail')}
      busy={busy}
      refused={refused}
      onClose={onClose}
      onSave={() => {
        const to = field.check();
        if (!to) return;
        if (to.toLowerCase() === email.toLowerCase()) onClose();
        else void save(() => onSave(to));
      }}
    >
      <EmailField field={field} />
    </SmallDialog>
  );
}
