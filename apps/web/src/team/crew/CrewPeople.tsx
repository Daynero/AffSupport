import '../../styles/crew-people.lazy.css';
import { useId, useRef, useState, type ReactNode } from 'react';
import { Copy, Mail, Minus, Plus, Puzzle, Users, X } from 'lucide-react';
import type { CrewLead, CrewPlace } from '../../api/crew-people';
import type { CrewGives } from '../../api/team-inserts';
import { billingRoute } from '../../billing/route';
import { Tween } from '../../billing/Tween';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons';
import { useOptionalToasts } from '../../components/toast';
import {
  Alert,
  Button,
  Collapse,
  ConfirmDialog,
  IconButton,
  Input,
  Progress,
  SearchField
} from '../../components/ui/index';
import { useBillingOpen } from '../../lib/billing-open';
import { navigateTo } from '../../lib/navigation';
import { ownEscape } from '../../lib/own-escape';
import { MemberRowMenu } from '../members/MemberList';
import { usePoolWords } from '../pool/usePoolWords';
import { useStorageWords } from '../storage/useSpaceStorage';
import { SettingsSection } from '../workspace/SettingsSection';
import { AddPerson, EmailDialog, MembersDialog } from './CrewPlaceForms';
import { copyWhenReady, crewPlaceLink } from './place-link';
import { missingGb, mostGb, stepDown, stepUp, type useCrewPeople } from './useCrewPeople';

/** From here a list is searched rather than looked through. */
const LONG_LIST = 10;
const ALMOST_FULL = 0.9;
const INSERTS = {
  off: 'crewAskInserts',
  asked: 'crewInsertsAsked',
  on: 'crewInsertsGiven'
} as const;

const icon = (Icon: typeof Plus) => (
  <Icon size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
);

/** What the page knows of a space besides its room. */
export interface CrewPlaceMore {
  /** Who works there. */
  names?: readonly string[];
  /** Whether it shares its inserts: `off` can be asked, also after a refusal. */
  inserts?: CrewGives | undefined;
}

type Hands = Pick<ReturnType<typeof useCrewPeople>, 'give' | 'change' | 'buy' | 'load'>;

const share = (place: CrewPlace) =>
  place.gb ? (place.usedGb ?? 0) / place.gb : (place.usedGb ?? 0) > 0 ? 1 : 0;
const short = (place: CrewPlace) =>
  place.state === 'waits' && place.gb !== null ? Math.max(0, (place.usedGb ?? 0) - place.gb) : 0;

/**
 * The lead first, then who came with more than their place has, then the fullest. It is settled once
 * for the people there are: a row does not leave from under the hand that gives it GB.
 */
function useOrder(places: readonly CrewPlace[]): CrewPlace[] {
  const known = useRef<{ key: string; ids: string[] }>({ key: '', ids: [] });
  const key = places
    .map(place => place.id)
    .sort()
    .join();
  if (known.current.key !== key) {
    const group = (place: CrewPlace) =>
      place.state === 'head' ? 0 : place.state === 'in' ? 2 : short(place) > 0 ? 1 : 3;
    known.current = {
      key,
      ids: [...places]
        .sort((a, b) => group(a) - group(b) || share(b) - share(a))
        .map(place => place.id)
    };
  }
  const { ids } = known.current;
  return [...places].sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id));
}

/** Everybody a «Team» plan is for, and the room each of them has (101): the lead's screen. */
export function CrewPeople({
  teamId,
  people,
  problem,
  hands,
  ownEmail = null,
  more = {},
  onAdd,
  onTakeBack,
  onRemove,
  onAskInserts
}: {
  teamId: string;
  people: CrewLead;
  problem: string | null;
  hands: Hands;
  /** The lead's own: it is nobody to add. */
  ownEmail?: string | null;
  more?: Readonly<Record<string, CrewPlaceMore>>;
  /** The id of the invitation. */
  onAdd(email: string, gb: number): Promise<string>;
  onTakeBack(id: string): void;
  onRemove(id: string): void;
  /** True once the ask is with the person. */
  onAskInserts(id: string): Promise<boolean>;
}) {
  const { t, gb, count, called } = usePoolWords();
  const { bytes } = useStorageWords();
  const toasts = useOptionalToasts();
  const titleId = useId();
  const paying = useBillingOpen();
  const [adding, setAdding] = useState(false);
  const [find, setFind] = useState('');
  /** The row that was asked for more than there is, and how much it was to have. */
  const [wants, setWants] = useState<{ id: string; gb: number } | null>(null);
  const [buying, setBuying] = useState(false);
  const [leaving, setLeaving] = useState<CrewPlace | null>(null);
  const [limiting, setLimiting] = useState<CrewPlace | null>(null);
  const [renaming, setRenaming] = useState<CrewPlace | null>(null);
  const [link, setLink] = useState<string | null>(null);
  const places = useOrder(people.places);
  const { pool, free, held } = people;
  const room = Math.max(0, free?.gb ?? 0);

  const nameOf = (place: CrewPlace) =>
    place.state === 'waits' ? place.email : called(place.person);
  /** What the space of the person will be: told before they are taken off, and decided by the server. */
  const back = leaving?.back;
  const afterRemoval =
    back?.kind === 'closes'
      ? t('crewCloses') + (back.exit ? ` ${t('crewRemoveCloses')}` : '')
      : back?.kind === 'plan'
        ? t('crewRemoveOwn')
        : back && t('crewLeavePlain', { gb: bytes(back.bytes) });
  const wanted = find.trim().toLowerCase();
  const shown = wanted
    ? places.filter(place =>
        [place.person, place.space, place.email].some(text => text.toLowerCase().includes(wanted))
      )
    : places;

  const copy = async (id: string | Promise<string>) => {
    const ready = Promise.resolve(id).then(crewPlaceLink);
    const copied = await copyWhenReady(ready);
    const text = await ready;
    setLink(copied ? null : text);
    if (copied) toasts?.push({ tone: 'success', text: t('crewLinkCopied') });
  };

  const askInserts = async (place: CrewPlace) => {
    if (await onAskInserts(place.id))
      toasts?.push({ tone: 'success', text: t('crewInsertsSent', { name: nameOf(place) }) });
  };

  const buy = async (...what: Parameters<Hands['buy']>) => {
    setBuying(true);
    const done = await hands.buy(...what);
    setBuying(false);
    return done;
  };
  /** More of the plan: taken here where it has no price, else bought where plans are. */
  const offer = (
    label: string,
    added: Parameters<Hands['buy']>[0],
    to?: Parameters<Hands['buy']>[1]
  ) =>
    people.stays ? (
      <Button
        size="sm"
        loading={buying}
        onClick={() => void buy(added, to).then(() => setWants(null))}
      >
        {label}
      </Button>
    ) : paying ? (
      <Button
        size="sm"
        onClick={() => navigateTo(billingRoute({ screen: 'plans', space: teamId }))}
      >
        {label}
      </Button>
    ) : null;

  const give = (place: CrewPlace, next: number) => {
    const had = place.gb ?? 0;
    const least = Math.min(had, place.state === 'waits' ? 0 : (place.usedGb ?? 0));
    const to = Math.max(next, least);
    if (to === had) return setWants(null);
    if (to > had + room) return setWants({ id: place.id, gb: to });
    setWants(null);
    void hands.give(place.id, to);
  };

  /** What stands under a row that lacks room: how much there is, and the one press that ends it. */
  const lack = (place: CrewPlace): ReactNode => {
    const had = place.gb ?? 0;
    const missing = short(place);
    const to = wants?.id === place.id ? wants.gb : missing ? had + missing : null;
    if (to === null || to <= had || !free) return null;
    const most = mostGb(people, had);
    if (to > most) return <span>{t('crewMostGb', { gb: gb(most) })}</span>;
    const more = missingGb(room, to - had);
    return (
      <>
        <span>
          {missing ? t('crewShort', { gb: gb(missing) }) : t('crewFree', { gb: gb(room) })}
          {more > 0 && people.stays && `. ${t('crewNoCharge')}`}
        </span>
        {more === 0 ? (
          <Button size="sm" onClick={() => give(place, to)}>
            {t('crewGiveMore', { gb: gb(to - had) })}
          </Button>
        ) : (
          offer(t('crewBuyStorage', { gb: gb(more) }), { gb: more }, { place: place.id, gb: to })
        )}
      </>
    );
  };

  return (
    <SettingsSection
      icon={Users}
      titleId={titleId}
      title={t('crewPeopleTitle')}
      className="crew-people"
      aside={
        !adding && (
          <Button size="sm" leading={icon(Plus)} onClick={() => setAdding(true)}>
            {t('crewAddPerson')}
          </Button>
        )
      }
    >
      {pool && free && (
        <p className="crew-people-sum">
          <span data-out={free.people < 0 || undefined}>
            {t('crewSeats', { used: count(pool.people - free.people), total: count(pool.people) })}
          </span>
          <span data-out={free.gb < 0 || undefined}>
            {t('crewRoom', { free: count(free.gb), total: gb(pool.gb) })}
          </span>
        </p>
      )}
      {!held && places.some(place => place.state !== 'head') && (
        <p className="crew-people-sum">{t('crewNotHeld')}</p>
      )}
      {adding && (
        <AddPerson
          people={people}
          ownEmail={ownEmail}
          offer={offer}
          onCancel={() => setAdding(false)}
          onCopy={async id => {
            await copy(id);
            setAdding(false);
          }}
          onAdd={async (email, size, lacking) => {
            let bought = true;
            const add = async () => {
              bought = !lacking || (await hands.buy(lacking));
              if (!bought) throw new Error('CREW_NOT_BOUGHT');
              return onAdd(email, size);
            };
            const id = add();
            // The words of a refusal are the form's to say; of a purchase, the list's.
            const copied = copy(id).catch(() => undefined);
            await id.catch((error: unknown) => {
              if (bought) throw error;
            });
            await copied;
            if (bought) setAdding(false);
          }}
        />
      )}
      {link && (
        <div className="crew-people-link">
          <span id={`${titleId}-link`}>{t('crewLinkShown')}</span>
          <Input
            readOnly
            aria-labelledby={`${titleId}-link`}
            value={link}
            onFocus={event => event.target.select()}
          />
        </div>
      )}
      {places.length > LONG_LIST && (
        <SearchField
          size="sm"
          aria-label={t('crewFindPerson')}
          placeholder={t('crewFindPerson')}
          clearLabel={t('teamSearchClear')}
          value={find}
          onChange={setFind}
        />
      )}
      <ul className="crew-people-list" aria-labelledby={titleId}>
        {shown.map(place => (
          <Place
            key={place.id}
            place={place}
            name={nameOf(place)}
            names={more[place.id]?.names}
            lack={lack(place)}
            onForget={wants?.id === place.id ? () => setWants(null) : null}
            onGive={held ? next => give(place, next) : null}
            action={
              place.state === 'waits' && (
                <Button
                  size="sm"
                  variant="soft"
                  color="neutral"
                  leading={icon(Copy)}
                  onClick={() => void copy(place.id)}
                >
                  {t('crewCopyLink')}
                </Button>
              )
            }
            menu={
              place.state === 'waits'
                ? [
                    ...(held
                      ? [
                          {
                            id: 'email',
                            label: t('crewChangeEmail'),
                            icon: icon(Mail),
                            onSelect: () => setRenaming(place)
                          }
                        ]
                      : []),
                    {
                      id: 'back',
                      label: t('crewTakeBack'),
                      icon: icon(X),
                      destructive: true,
                      onSelect: () => onTakeBack(place.id)
                    }
                  ]
                : [
                    ...(place.members === null || !held
                      ? []
                      : [
                          {
                            id: 'members',
                            label: t('crewSpaceMembers', { count: count(place.members) }),
                            icon: icon(Users),
                            onSelect: () => setLimiting(place)
                          }
                        ]),
                    ...(more[place.id]?.inserts
                      ? [
                          {
                            id: 'inserts',
                            label: t(INSERTS[more[place.id]?.inserts ?? 'off']),
                            icon: icon(Puzzle),
                            disabled: more[place.id]?.inserts !== 'off',
                            onSelect: () => void askInserts(place)
                          }
                        ]
                      : []),
                    ...(place.state === 'head'
                      ? []
                      : [
                          {
                            id: 'remove',
                            label: t('crewRemove'),
                            icon: icon(X),
                            destructive: true,
                            onSelect: () => setLeaving(place)
                          }
                        ])
                  ]
            }
          />
        ))}
      </ul>
      {shown.length === 0 && <p className="crew-people-none">{t('crewNobodyFound')}</p>}
      {problem && !limiting && !renaming && (
        <Alert color="error" live="alert">
          {problem}
        </Alert>
      )}
      <ConfirmDialog
        open={leaving !== null}
        nested
        title={t('crewRemoveTitle', { name: leaving ? nameOf(leaving) : '' })}
        body={[afterRemoval, t('crewRemoveBody'), t('crewRestitchEnds')].filter(Boolean).join(' ')}
        confirmLabel={t('crewRemove')}
        cancelLabel={t('cancel')}
        onCancel={() => setLeaving(null)}
        onConfirm={() => {
          if (leaving) onRemove(leaving.id);
          setLeaving(null);
        }}
      />
      {limiting && (
        <MembersDialog
          name={nameOf(limiting)}
          members={limiting.members ?? 1}
          least={Math.max(1, limiting.people)}
          most={limiting.mostMembers}
          problem={problem}
          onClose={() => setLimiting(null)}
          onSave={members => hands.change(limiting.id, { members })}
        />
      )}
      {renaming && (
        <EmailDialog
          email={renaming.email}
          ownEmail={ownEmail}
          problem={problem}
          onClose={() => setRenaming(null)}
          onSave={email => hands.change(renaming.id, { email })}
        />
      )}
    </SettingsSection>
  );
}

function Place({
  place,
  name,
  names = [],
  lack,
  onForget,
  action,
  menu,
  onGive
}: {
  place: CrewPlace;
  name: string;
  names?: readonly string[] | undefined;
  lack: ReactNode;
  /** Takes back the GB asked for and not there; none while nothing was asked. */
  onForget: (() => void) | null;
  action: ReactNode;
  menu: Parameters<typeof MemberRowMenu>[0]['items'];
  /** None while the plan shares no storage. */
  onGive: ((gb: number) => void) | null;
}) {
  const { t, count } = usePoolWords();
  const [open, setOpen] = useState(false);
  const namesId = useId();
  const waits = place.state === 'waits';
  const full = !waits && place.gb !== null && share(place) >= ALMOST_FULL;
  // What was under the row stays in it while it folds away.
  const last = useRef<ReactNode>(null);
  if (lack) last.current = lack;
  return (
    <li
      className="crew-person"
      data-state={place.state}
      aria-label={name}
      onKeyDown={ownEscape(onForget !== null, () => onForget?.())}
    >
      <div className="crew-person-row">
        <span className="crew-person-who">
          <strong title={name}>
            {name}
            {place.state === 'head' && <small>{t('poolYou')}</small>}
          </strong>
          <span title={waits ? undefined : place.space}>
            {waits ? t('crewWaits') : place.space}
          </span>
        </span>
        {place.gb !== null ? (
          <Room place={place} name={name} gb={place.gb} full={full} onGive={onGive} />
        ) : (
          <span />
        )}
        <span className="crew-person-more">
          {action}
          {!waits &&
            (names.length > 1 ? (
              <Button
                size="xs"
                variant="ghost"
                color="neutral"
                aria-expanded={open}
                aria-controls={namesId}
                aria-label={t('crewInSpaceNames', {
                  name: place.space,
                  count: count(place.people)
                })}
                onClick={() => setOpen(now => !now)}
              >
                {t('crewInSpace', { count: count(place.people) })}
              </Button>
            ) : (
              <span className="crew-person-count">
                {t('crewInSpace', { count: count(place.people) })}
              </span>
            ))}
        </span>
        {menu.length > 0 ? (
          <MemberRowMenu label={t('crewActions', { name })} items={menu} />
        ) : (
          <span />
        )}
      </div>
      <Collapse open={open}>
        <div id={namesId} className="crew-person-names">
          {names.join(', ')}
        </div>
      </Collapse>
      <Collapse open={lack !== null}>
        <div className="crew-person-lack" role="status">
          {lack ?? last.current}
        </div>
      </Collapse>
    </li>
  );
}

/** «27 of 30 GB» and the bar; a press on the number takes an exact one. */
function Room({
  place,
  name,
  gb,
  full,
  onGive
}: {
  place: CrewPlace;
  name: string;
  gb: number;
  full: boolean;
  /** None while the plan shares no storage. */
  onGive: ((gb: number) => void) | null;
}) {
  const { t, gb: gbText, count } = usePoolWords();
  const [typed, setTyped] = useState<string | null>(null);
  const waits = place.state === 'waits';
  const used = place.usedGb ?? 0;
  const least = waits ? 0 : Math.min(gb, used);
  const done = () => {
    if (typed === null) return;
    setTyped(null);
    if (/^\d{1,15}$/u.test(typed.trim())) onGive?.(Number(typed));
  };
  return (
    <div className="crew-person-room">
      <div className="crew-person-gb">
        {!onGive ? (
          <span>
            {waits ? gbText(gb) : t('crewUsedOf', { used: count(used), total: count(gb) })}
          </span>
        ) : typed === null ? (
          <Button
            size="xs"
            variant="ghost"
            color="neutral"
            aria-label={`${t('crewStorageOf', { name })}: ${
              waits ? gbText(gb) : t('crewUsedOf', { used: count(used), total: count(gb) })
            }`}
            onClick={() => setTyped(String(gb))}
          >
            {waits ? (
              gbText(gb)
            ) : (
              <span>
                {count(used)} {t('poolOf')} <Tween value={gb} format={gbText} />
              </span>
            )}
          </Button>
        ) : (
          <Input
            autoFocus
            size="sm"
            inputMode="numeric"
            aria-label={t('crewStorageOf', { name })}
            value={typed}
            onFocus={event => event.target.select()}
            onChange={event => setTyped(event.target.value)}
            onBlur={done}
            onKeyDown={event => {
              if (event.key === 'Enter') {
                event.preventDefault();
                done();
              } else if (event.key === 'Escape') {
                event.stopPropagation();
                setTyped(null);
              }
            }}
          />
        )}
        {full && <span className="crew-person-full">{t('crewAlmostFull')}</span>}
      </div>
      {!waits && (
        <Progress
          decorative
          size="sm"
          className="crew-person-bar"
          color={full ? 'warning' : 'primary'}
          value={share(place) * 100}
        />
      )}
      {onGive && (
        <span className="crew-person-step">
          <IconButton
            size="sm"
            variant="ghost"
            label={t('crewStorageLess', { name })}
            disabled={gb <= least}
            onClick={() => onGive(Math.max(least, stepDown(gb)))}
          >
            {icon(Minus)}
          </IconButton>
          <IconButton
            size="sm"
            variant="ghost"
            label={t('crewStorageMore', { name })}
            onClick={() => onGive(stepUp(gb))}
          >
            {icon(Plus)}
          </IconButton>
        </span>
      )}
    </div>
  );
}
