import '../../styles/team-inserts.lazy.css';
import { useId, useState } from 'react';
import { Mail, Network, Plus, X } from 'lucide-react';
import { useI18n } from '../../i18n';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons';
import { Button, IconButton, Input, Skeleton, Switch } from '../../components/ui/index';
import { SettingsSection } from '../workspace/SettingsSection';

export interface CrewSpaceRow {
  id: string;
  name: string;
  owner: string;
  /** The head's own space: it stays, and gives its inserts from the start. */
  own: boolean;
  people: readonly string[];
  /** Said by the page, in its own words: «12,4 із 30 ГБ». */
  storage: string;
  gives: boolean;
}

/** A space asked into the team that has not answered yet. */
export interface CrewAskRow {
  id: string;
  email: string;
}

/** The spaces of a team as its head sees them: whose, who works there, how full. No files. */
export function CrewView({
  spaces,
  asks = [],
  busy,
  onGives,
  onAsk,
  onTakeBack,
  onRemove
}: {
  spaces: readonly CrewSpaceRow[] | null;
  asks?: readonly CrewAskRow[];
  /** The space or the ask being changed right now. */
  busy: string | null;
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
  const send = async () => {
    setSending(true);
    const sent = await onAsk(email.trim());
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
            <li key={space.id} className="team-crew-space">
              <span className="team-inserts-copy">
                <strong title={space.name}>{space.name}</strong>
                <span>{space.owner}</span>
              </span>
              <span className="team-crew-people" title={space.people.join(', ')}>
                {t('crewPeople', { count: space.people.length })}
              </span>
              <span className="team-crew-storage">{space.storage}</span>
              <Switch
                size="sm"
                checked={space.gives}
                disabled={busy === space.id}
                label={t('crewGives')}
                onChange={on => onGives(space.id, on)}
              />
              {!space.own ? (
                <IconButton
                  size="sm"
                  label={t('insertsRemoveFolder', { name: space.name })}
                  onClick={() => onRemove(space.id)}
                >
                  <X size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
                </IconButton>
              ) : (
                <span />
              )}
            </li>
          ))}
          {asks.map(ask => (
            <li key={ask.id} className="team-crew-space is-asked">
              <span className="team-inserts-copy">
                <strong title={ask.email}>{ask.email}</strong>
                <span>{t('crewAsked')}</span>
              </span>
              <IconButton
                size="sm"
                disabled={busy === ask.id}
                label={t('crewTakeBack', { email: ask.email })}
                onClick={() => onTakeBack(ask.id)}
              >
                <X size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
              </IconButton>
            </li>
          ))}
        </ul>
      )}
      {asking ? (
        <form
          className="team-crew-ask"
          onSubmit={event => {
            event.preventDefault();
            void send();
          }}
        >
          <Input
            autoFocus
            required
            type="email"
            maxLength={320}
            leading={<Mail size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />}
            aria-label={t('crewOwnerEmail')}
            placeholder={t('crewOwnerEmail')}
            value={email}
            onChange={event => setEmail(event.target.value)}
          />
          <Button type="submit" disabled={sending || !email.trim()}>
            {t('crewAskSend')}
          </Button>
          <Button variant="ghost" color="neutral" onClick={() => setAsking(false)}>
            {t('cancel')}
          </Button>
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
    </SettingsSection>
  );
}

/** What the owner of a space sees of the team it is in, or is asked into: whose it is, and the way out. */
export function CrewMembership({
  head,
  asked,
  busy,
  onJoin,
  onLeave
}: {
  head: string;
  /** Asked and not answered yet. */
  asked: boolean;
  busy: boolean;
  onJoin(): void;
  /** Leaves the team, or declines the ask. */
  onLeave(): void;
}) {
  const { t } = useI18n();
  const titleId = useId();
  return (
    <SettingsSection icon={Network} titleId={titleId} title={t('crewTitle')} className="team-crew">
      <div className="team-crew-mine">
        <span className="team-inserts-copy">
          <strong title={head}>{head}</strong>
          <span>{t(asked ? 'crewAsksYou' : 'crewHead')}</span>
        </span>
        {asked && (
          <Button disabled={busy} onClick={onJoin}>
            {t('crewJoin')}
          </Button>
        )}
        <Button variant="ghost" color="neutral" disabled={busy} onClick={onLeave}>
          {t(asked ? 'crewDecline' : 'crewLeave')}
        </Button>
      </div>
    </SettingsSection>
  );
}
