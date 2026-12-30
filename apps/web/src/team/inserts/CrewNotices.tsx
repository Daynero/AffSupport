/**
 * What a person is told of a team of spaces (100) outside the settings: an ask to join one, answered
 * where it is read, and — once — that Soty put their space into one.
 */

import { useId, useState } from 'react';
import { Network, X } from 'lucide-react';
import { crewApi, type CrewAsk } from '../../api/team-inserts';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons';
import { useToasts } from '../../components/toast';
import { Alert, Button, Collapse, IconButton, Select } from '../../components/ui/index';
import { useI18n } from '../../i18n';
import { crossfadePart } from '../../lib/auto-crossfade';
import { counted } from '../../billing/counted';
import { teamErrorMessageFor } from '../errors';
import { useOptionalSpaceAccess } from '../tariffs/useSpaceAccess';
import { crewAsks, crewStore, refreshGivenInserts } from './givenStore';
import { readersText } from './readers';

export function CrewAskList({
  teamId,
  className = 'tariff-page tariff-invitations',
  onAnswered
}: {
  /** The space being looked at. */
  teamId?: string;
  /** The card of the page it stands on. */
  className?: string;
  /** A space that joined may be open again: the screen reads its access anew. */
  onAnswered?(): void;
}) {
  const { t, language } = useI18n();
  const { push } = useToasts();
  const titleId = useId();
  const access = useOptionalSpaceAccess()?.access;
  const read = crewAsks.use('mine').value;
  const [answered, setAnswered] = useState<readonly string[]>([]);
  const [busy, setBusy] = useState<{ id: string; join: boolean } | null>(null);
  const [chosen, setChosen] = useState<Record<string, string>>({});
  const asks = (read ?? []).filter(ask => !answered.includes(ask.id));

  if (!asks.length) return null;

  const spaceFor = (ask: CrewAsk) =>
    (
      ask.spaces.find(space => space.id === chosen[ask.id]) ??
      ask.spaces.find(space => space.id === teamId) ??
      ask.spaces[0]
    )?.id;

  /** What joining does to the space: its own days are named only where it has them. */
  const after = (id: string | undefined) => {
    const tariff = access?.teams.find(team => team.teamId === id)?.tariff;
    const days = tariff && !tariff.onTeam && tariff.current !== false ? tariff.daysLeft : null;
    return days && days > 0
      ? t('crewJoinOwn', { days: counted(language, 'day', days) })
      : t('crewJoinPlain');
  };

  const answer = async (ask: CrewAsk, space: string | null, row: Element) => {
    setBusy({ id: ask.id, join: space !== null });
    try {
      await (space === null ? crewApi.decline(ask.id) : crewApi.join(ask.id, space));
      push({
        tone: space === null ? 'info' : 'success',
        text: t(space === null ? 'teamToastInvitationDeclined' : 'teamToastInvitationAccepted')
      });
      crossfadePart(row.closest<HTMLElement>('.page-container'), { brief: true });
      setAnswered(ids => [...ids, ask.id]);
      onAnswered?.();
      if (space !== null) void Promise.all([crewStore.refresh(space), refreshGivenInserts(space)]);
    } catch (cause) {
      push({ tone: 'error', text: teamErrorMessageFor(cause, t) });
    }
    // Whatever came of it, the server says what still waits.
    await crewAsks.refresh('mine');
    setBusy(null);
  };

  return (
    <div className={className}>
      <section className="team-invitation-inbox" aria-labelledby={titleId}>
        <h3 id={titleId}>{t('crewTitle')}</h3>
        <div className="team-invitation-rows">
          <ul>
            {asks.map(ask => (
              <li key={ask.id}>
                <div className="team-invitation-identity">
                  <strong>{ask.home}</strong>
                  <span>{t('crewAskInvites', { head: ask.head })}</span>
                  {ask.spaces.length > 0 && <span>{after(spaceFor(ask))}</span>}
                </div>
                <div className="team-inline-actions">
                  {ask.spaces.length > 1 && (
                    <Select
                      aria-label={t('crewJoinSpace')}
                      options={ask.spaces.map(space => ({ value: space.id, label: space.name }))}
                      value={spaceFor(ask) ?? ''}
                      disabled={busy !== null}
                      onChange={value => setChosen(now => ({ ...now, [ask.id]: value }))}
                    />
                  )}
                  {ask.spaces.length > 0 && (
                    <Button
                      variant="primary"
                      loading={busy?.id === ask.id && busy.join}
                      disabled={busy !== null}
                      onClick={event =>
                        void answer(ask, spaceFor(ask) ?? null, event.currentTarget)
                      }
                    >
                      {t('crewJoin')}
                    </Button>
                  )}
                  <Button
                    variant="ghost"
                    loading={busy?.id === ask.id && !busy.join}
                    disabled={busy !== null}
                    onClick={event => void answer(ask, null, event.currentTarget)}
                  >
                    {t('crewDecline')}
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        </div>
      </section>
    </div>
  );
}

/** The head asks for the inserts of this space: answered here, or in the settings. */
function CrewGivesAsk({ teamId }: { teamId: string }) {
  const { t, language } = useI18n();
  const { push } = useToasts();
  const titleId = useId();
  const crew = crewStore.use(teamId).value;
  const [busy, setBusy] = useState<boolean | null>(null);
  if (crew?.role !== 'joined' || crew.gives !== 'asked') return null;

  const answer = async (on: boolean, row: Element) => {
    setBusy(on);
    try {
      await crewApi.answerGives(teamId, on);
      crossfadePart(row.closest<HTMLElement>('.page-container'), { brief: true });
    } catch (cause) {
      push({ tone: 'error', text: teamErrorMessageFor(cause, t) });
    }
    await Promise.all([crewStore.refresh(teamId), refreshGivenInserts(teamId)]);
    setBusy(null);
  };

  return (
    <div className="tariff-page tariff-invitations">
      <section className="team-invitation-inbox" aria-labelledby={titleId}>
        <h3 id={titleId}>{t('crewWantsInserts')}</h3>
        <div className="team-invitation-rows">
          <ul>
            <li>
              <div className="team-invitation-identity">
                <strong>{crew.home || crew.head}</strong>
                <span>{readersText(language, crew.spaces, crew.clips)}</span>
              </div>
              <div className="team-inline-actions">
                <Button
                  variant="primary"
                  loading={busy === true}
                  disabled={busy !== null}
                  onClick={event => void answer(true, event.currentTarget)}
                >
                  {t('crewGive')}
                </Button>
                <Button
                  variant="ghost"
                  loading={busy === false}
                  disabled={busy !== null}
                  onClick={event => void answer(false, event.currentTarget)}
                >
                  {t('crewDecline')}
                </Button>
              </div>
            </li>
          </ul>
        </div>
      </section>
    </div>
  );
}

const ADDED_KEY = 'soty.crew-added.v1:';

function wasTold(key: string): boolean {
  try {
    return window.localStorage.getItem(key) !== null;
  } catch {
    return false;
  }
}

/** «Soty added your space to a team», to its owner, until it is closed — then never again. */
function CrewAddedNotice({ teamId }: { teamId: string }) {
  const { t } = useI18n();
  const crew = crewStore.use(teamId).value;
  const [closed, setClosed] = useState<string | null>(null);
  if (crew?.role !== 'joined' || !crew.bySoty) return null;
  const key = `${ADDED_KEY}${teamId}:${crew.since}`;
  if (wasTold(key) && closed !== key) return null;
  return (
    <Collapse open={closed !== key}>
      <Alert
        color="neutral"
        variant="subtle"
        live="status"
        icon={<Network size={ICON_SIZE} strokeWidth={ICON_STROKE} />}
        action={
          <IconButton
            label={t('teamClose')}
            size="sm"
            onClick={() => {
              try {
                window.localStorage.setItem(key, '1');
              } catch {
                // A private window: it comes back on the next visit.
              }
              setClosed(key);
            }}
          >
            <X size={ICON_SIZE} strokeWidth={ICON_STROKE} />
          </IconButton>
        }
      >
        {t('crewAddedBySoty', { head: crew.head || crew.home })}
      </Alert>
    </Collapse>
  );
}

/** Among the notices of a space, for its owner alone. */
export function CrewNotices({ teamId, onSoty }: { teamId: string; onSoty: boolean }) {
  return (
    <>
      {/* A space on Drive is in no team. */}
      {onSoty && <CrewAddedNotice key={teamId} teamId={teamId} />}
      <CrewAskList teamId={teamId} />
      {onSoty && <CrewGivesAsk key={`gives:${teamId}`} teamId={teamId} />}
    </>
  );
}
