import '../../styles/team-inserts.lazy.css';
import { useId, useState } from 'react';
import { ChevronDown, Mail, Network, Plus, X } from 'lucide-react';
import { useI18n } from '../../i18n';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons';
import {
  Button,
  Collapse,
  ConfirmDialog,
  IconButton,
  Input,
  Skeleton,
  Switch
} from '../../components/ui/index';
import { SettingsSection } from '../workspace/SettingsSection';
import { MemberRowMenu } from '../members/MemberList';
import { readersText } from './readers';

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/u;

/** `asked`: the head wants the inserts of a space, and its owner has not answered. */
export type CrewGives = 'on' | 'off' | 'asked';

export interface CrewSpaceRow {
  id: string;
  name: string;
  owner: string;
  /** The head's own space: it stays, and its inserts are the head's to give. */
  own: boolean;
  people: readonly string[];
  /** Said by the page, in its own words: «12,4 із 30 ГБ». */
  storage: string;
  /** Its tariff ended: nobody takes its inserts, and it takes nobody's. */
  lapsed: boolean;
  gives: CrewGives;
  /** The clips it gives; null while it gives none. */
  clips: number | null;
  /** Of how many, while they are still being looked at. */
  total: number | null;
}

/** A space asked into the team that has not answered yet. */
export interface CrewAskRow {
  id: string;
  email: string;
  /** The day it stops waiting, in the page's words. */
  until: string;
}

/** The spaces of a team as its head sees them: whose, who works there, how full. No files. */
export function CrewView({
  spaces,
  asks = [],
  ownEmail = null,
  busy,
  onGives,
  onAsk,
  onTakeBack,
  onRemove
}: {
  spaces: readonly CrewSpaceRow[] | null;
  asks?: readonly CrewAskRow[];
  /** The head's own: it is nobody to ask. */
  ownEmail?: string | null;
  /** The space or the ask being changed right now. */
  busy: string | null;
  /** Of another's space: on asks its owner, off takes the ask (or the inserts) back. */
  onGives(id: string, on: boolean): void;
  /** The owner of a space is asked by email; true once the ask is written down. */
  onAsk(email: string): Promise<boolean>;
  onTakeBack(id: string): void;
  onRemove(id: string): void;
}) {
  const { t } = useI18n();
  const titleId = useId();
  const [asking, setAsking] = useState(false);
  const [email, setEmail] = useState('');
  const [sending, setSending] = useState(false);
  const [leaving, setLeaving] = useState<CrewSpaceRow | null>(null);
  const [wrong, setWrong] = useState<'crewEmailWrong' | 'crewEmailOwn' | null>(null);
  const wrongId = useId();
  const send = async () => {
    const to = email.trim();
    const problem = !EMAIL.test(to)
      ? 'crewEmailWrong'
      : to.toLowerCase() === ownEmail?.trim().toLowerCase()
        ? 'crewEmailOwn'
        : null;
    setWrong(problem);
    if (problem) return;
    setSending(true);
    const sent = await onAsk(to);
    setSending(false);
    if (!sent) return;
    setEmail('');
    setAsking(false);
  };
  return (
    <SettingsSection
      icon={Network}
      titleId={titleId}
      title={t('crewTitle')}
      className="team-crew"
      aside={spaces && t('crewSpaces', { count: spaces.length })}
    >
      {spaces === null ? (
        <Skeleton shape="row" count={3} label={t('crewTitle')} />
      ) : (
        <ul className="team-crew-spaces">
          {spaces.map(space => (
            <Space
              key={space.id}
              space={space}
              busy={busy === space.id}
              onGives={on => onGives(space.id, on)}
              onRemove={() => setLeaving(space)}
            />
          ))}
          {asks.map(ask => (
            <li key={ask.id} className="team-crew-item">
              <div className="team-crew-space is-asked">
                <span className="team-inserts-copy">
                  <strong title={ask.email}>{ask.email}</strong>
                  <span>{t('crewAskedUntil', { date: ask.until })}</span>
                </span>
                <IconButton
                  size="sm"
                  disabled={busy === ask.id}
                  label={t('crewTakeBack', { email: ask.email })}
                  onClick={() => onTakeBack(ask.id)}
                >
                  <X size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
                </IconButton>
              </div>
            </li>
          ))}
        </ul>
      )}
      {asking ? (
        <form
          className="team-crew-ask"
          noValidate
          onSubmit={event => {
            event.preventDefault();
            void send();
          }}
        >
          <Input
            autoFocus
            required
            invalid={wrong !== null}
            aria-invalid={wrong !== null}
            aria-describedby={wrong ? wrongId : undefined}
            type="email"
            maxLength={320}
            leading={<Mail size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />}
            aria-label={t('crewOwnerEmail')}
            placeholder={t('crewOwnerEmail')}
            value={email}
            onChange={event => {
              setWrong(null);
              setEmail(event.target.value);
            }}
          />
          <Button type="submit" disabled={sending || !email.trim()}>
            {t('crewAskSend')}
          </Button>
          <Button
            variant="ghost"
            color="neutral"
            onClick={() => {
              setWrong(null);
              setAsking(false);
            }}
          >
            {t('cancel')}
          </Button>
          {wrong && (
            <p id={wrongId} className="team-inserts-error basis-full" role="alert">
              {t(wrong)}
            </p>
          )}
        </form>
      ) : (
        <div className="team-inserts-foot">
          <Button
            variant="ghost"
            color="neutral"
            leading={<Plus size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />}
            onClick={() => setAsking(true)}
          >
            {t('crewAdd')}
          </Button>
        </div>
      )}
      <ConfirmDialog
        open={leaving !== null}
        nested
        title={t('crewRemoveTitle', { name: leaving?.name ?? '' })}
        body={[t('crewRemoveBody'), t('crewRestitchEnds')].join(' ')}
        confirmLabel={t('crewRemove')}
        cancelLabel={t('cancel')}
        onCancel={() => setLeaving(null)}
        onConfirm={() => {
          if (leaving) onRemove(leaving.id);
          setLeaving(null);
        }}
      />
    </SettingsSection>
  );
}

function Space({
  space,
  busy,
  onGives,
  onRemove
}: {
  space: CrewSpaceRow;
  busy: boolean;
  onGives(on: boolean): void;
  onRemove(): void;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const namesId = useId();
  return (
    <li className="team-crew-item">
      <div className="team-crew-space">
        <span className="team-inserts-copy">
          <strong title={space.name}>{space.name}</strong>
          <span>{space.owner}</span>
        </span>
        <Button
          size="xs"
          variant="ghost"
          color="neutral"
          className="team-crew-people"
          aria-expanded={open}
          aria-controls={namesId}
          trailing={
            <ChevronDown
              size={14}
              strokeWidth={ICON_STROKE}
              aria-hidden="true"
              className={open ? 'team-inserts-turn is-open' : 'team-inserts-turn'}
            />
          }
          onClick={() => setOpen(now => !now)}
        >
          {t('crewPeople', { count: space.people.length })}
        </Button>
        <span className="team-crew-storage" data-lapsed={space.lapsed || undefined}>
          {space.lapsed ? t('crewLapsed') : space.storage}
        </span>
        {/* The head's word is enough for their own space; of another's, its owner is asked. */}
        <span className="team-crew-gives" data-state={space.gives}>
          {space.own || space.gives === 'on' ? (
            <>
              <Switch
                size="sm"
                checked={space.gives === 'on'}
                disabled={busy}
                label={t('crewGives')}
                onChange={onGives}
              />
              {space.gives === 'on' && space.clips !== null && (
                <span>
                  {space.total && space.total > space.clips
                    ? t('crewClipsOf', { count: space.clips, total: space.total })
                    : t('crewClips', { count: space.clips })}
                </span>
              )}
            </>
          ) : space.gives === 'asked' ? (
            <>
              <span>{t('crewInsertsWait')}</span>
              <IconButton
                size="xs"
                disabled={busy}
                label={t('crewInsertsTakeBack', { name: space.name })}
                onClick={() => onGives(false)}
              >
                <X size={16} strokeWidth={ICON_STROKE} aria-hidden="true" />
              </IconButton>
            </>
          ) : (
            !space.lapsed && (
              <Button
                size="xs"
                variant="soft"
                color="neutral"
                disabled={busy}
                onClick={() => onGives(true)}
              >
                {t('crewAskInserts')}
              </Button>
            )
          )}
        </span>
        {space.own ? (
          <span />
        ) : (
          <MemberRowMenu
            label={t('crewActions', { name: space.name })}
            items={[
              {
                id: 'remove',
                label: t('crewRemove'),
                destructive: true,
                icon: <X size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />,
                onSelect: onRemove
              }
            ]}
          />
        )}
      </div>
      <Collapse open={open}>
        <div id={namesId} className="team-crew-names">
          {space.people.join(', ')}
        </div>
      </Collapse>
    </li>
  );
}

/** What the owner of a space sees of the team it is in, or is asked into: whose it is, and the way out. */
export function CrewMembership({
  head,
  asked,
  gives,
  clips,
  spaces,
  afterLeaving,
  busy,
  onJoin,
  onDecline,
  onGives,
  onLeave
}: {
  head: string;
  /** Asked into the team and not answered yet. */
  asked: boolean;
  /** `asked`: the head wants the inserts of this space. */
  gives: CrewGives;
  /** The clips the space has ready to give, and the spaces of the team that will read them. */
  clips: number;
  spaces: number;
  /** What becomes of the tariff of the space, said before it leaves. */
  afterLeaving?: string | null;
  busy: boolean;
  onJoin(): void;
  onDecline(): void;
  /** The owner's answer about the inserts, and their word later. */
  onGives(on: boolean): void;
  onLeave(): void;
}) {
  const { t, language } = useI18n();
  const titleId = useId();
  const [leaving, setLeaving] = useState(false);
  return (
    <SettingsSection icon={Network} titleId={titleId} title={t('crewTitle')} className="team-crew">
      <div className="team-crew-mine">
        <span className="team-inserts-copy">
          <strong title={head}>{head}</strong>
          <span>{t(asked ? 'crewAsksYou' : 'crewHead')}</span>
        </span>
        {asked ? (
          <>
            <Button disabled={busy} onClick={onJoin}>
              {t('crewJoin')}
            </Button>
            <Button variant="ghost" color="neutral" disabled={busy} onClick={onDecline}>
              {t('crewDecline')}
            </Button>
          </>
        ) : (
          <Button variant="ghost" color="neutral" disabled={busy} onClick={() => setLeaving(true)}>
            {t('crewLeave')}
          </Button>
        )}
      </div>
      {/* Folds in when the head asks and out when nothing is given any more. */}
      <Collapse open={!asked && gives !== 'off'}>
        <div className="team-crew-mine is-second">
          <span className="team-inserts-copy">
            <strong>{t(gives === 'asked' ? 'crewWantsInserts' : 'crewGivesYours')}</strong>
            <span>{readersText(language, spaces, clips)}</span>
          </span>
          {gives === 'asked' ? (
            <>
              <Button disabled={busy} onClick={() => onGives(true)}>
                {t('crewGive')}
              </Button>
              <Button
                variant="ghost"
                color="neutral"
                disabled={busy}
                onClick={() => onGives(false)}
              >
                {t('crewDecline')}
              </Button>
            </>
          ) : (
            <Switch
              size="sm"
              checked
              disabled={busy}
              label={t('crewGives')}
              onChange={() => onGives(false)}
            />
          )}
        </div>
      </Collapse>
      <ConfirmDialog
        open={leaving}
        nested
        title={t('crewLeaveTitle')}
        body={[afterLeaving, t('crewRemoveBody'), t('crewRestitchEnds')].filter(Boolean).join(' ')}
        confirmLabel={t('crewLeave')}
        cancelLabel={t('cancel')}
        onCancel={() => setLeaving(false)}
        onConfirm={() => {
          setLeaving(false);
          onLeave();
        }}
      />
    </SettingsSection>
  );
}
