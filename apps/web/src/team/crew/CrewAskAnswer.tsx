import { useState } from 'react';
import { analytics } from '../../analytics/service';
import { crewApi, type CrewAsk } from '../../api/team-inserts';
import { counted } from '../../billing/counted';
import { useToasts } from '../../components/toast';
import { Button, Select } from '../../components/ui/index';
import { useI18n } from '../../i18n';
import { teamErrorCodeOf, teamErrorMessageFor } from '../errors';
import { crewAsks, crewStore, refreshGivenInserts } from '../inserts/givenStore';
import { useEnterJoinedSpace } from '../lobby/enter-space';
import { useStorageWords } from '../storage/useSpaceStorage';
import { useOptionalSpaceAccess } from '../tariffs/useSpaceAccess';

const NEW = 'new';

/** An invitation into a team (101): what there will be, with which space, yes or no. */
export function CrewAskAnswer({
  ask,
  teamId,
  title: Title = 'strong',
  onAnswered
}: {
  ask: CrewAsk;
  /** The space being looked at: it is offered first. */
  teamId?: string | undefined;
  title?: 'strong' | 'h1';
  /** It no longer waits for an answer. */
  onAnswered?(joined: boolean): void;
}) {
  const { t, language } = useI18n();
  const { push } = useToasts();
  const { bytes } = useStorageWords();
  const enter = useEnterJoinedSpace();
  const access = useOptionalSpaceAccess()?.access;
  const [chosen, setChosen] = useState<string | null>(null);
  const [busy, setBusy] = useState<'join' | 'decline' | null>(null);
  const gb = (n: number) => bytes(n * 1e9);

  // The empty space every new person is given is nothing to choose: it is «a new one».
  const spaces = ask.spaces.filter(space => !space.empty);
  const blank = ask.spaces.find(space => space.empty);
  const picks = spaces.length + ask.busy.length > 1 || (ask.busy.length > 0 && !spaces.length);
  const space =
    chosen === NEW
      ? undefined
      : ([chosen, ask.wants, teamId]
          .map(id => spaces.find(one => one.id === id))
          .find(one => one !== undefined) ?? spaces[0]);
  const waits = space !== undefined && ask.wants === space.id;
  const tariff = access?.teams.find(team => team.teamId === space?.id)?.tariff;
  const days =
    ask.stands && tariff && !tariff.onTeam && tariff.current !== false ? (tariff.daysLeft ?? 0) : 0;

  const answer = async (join: boolean) => {
    setBusy(join ? 'join' : 'decline');
    try {
      const entry = join ? await crewApi.accept(ask.id, (space ?? blank)?.id ?? null) : null;
      if (!join) await crewApi.decline(ask.id);
      analytics.track('setting_changed', {
        setting_name: 'crew_invitation',
        setting_value: entry?.state ?? 'declined'
      });
      if (entry?.state !== 'waits') {
        push({
          tone: join ? 'success' : 'info',
          text: t(join ? 'teamToastInvitationAccepted' : 'teamToastInvitationDeclined')
        });
        onAnswered?.(join);
      }
      if (entry?.state === 'in') {
        if (entry.team !== teamId) await enter(entry.team);
        void Promise.all([crewStore.refresh(entry.team), refreshGivenInserts(entry.team)]);
      }
    } catch (cause) {
      analytics.track('blocked_action_attempted', {
        action_identifier: join ? 'crew_join' : 'crew_decline',
        outcome: 'failure',
        error_code: teamErrorCodeOf(cause) ?? 'UNKNOWN'
      });
      push({ tone: 'error', text: teamErrorMessageFor(cause, t) });
    }
    // Whatever came of it, the server says what still waits.
    await crewAsks.refresh('mine');
    setBusy(null);
  };

  return (
    <>
      <div className="team-invitation-identity">
        <Title>{t('crewAskInvites', { head: ask.head })}</Title>
        {waits ? (
          <span>{t('crewJoinWaits', { used: gb(space.usedGb) })}</span>
        ) : (
          <>
            {ask.gb !== null && <span>{t('crewAskGives', { gb: gb(ask.gb) })}</span>}
            {days > 0 && <span>{t('crewJoinOwn', { days: counted(language, 'day', days) })}</span>}
            <span>{t('crewLeadSees')}</span>
          </>
        )}
      </div>
      <div className="team-inline-actions">
        {picks && (
          <Select
            aria-label={t('crewJoinSpace')}
            options={[
              ...spaces.map(({ id, name }) => ({ value: id, label: name })),
              ...ask.busy.map(({ id, name }) => ({
                value: id,
                label: t('crewSpaceBusy', { name }),
                disabled: true
              })),
              { value: NEW, label: t('crewNewSpace') }
            ]}
            value={space?.id ?? NEW}
            disabled={busy !== null}
            onChange={setChosen}
          />
        )}
        {!waits && (
          <Button
            variant="primary"
            loading={busy === 'join'}
            disabled={busy !== null}
            onClick={() => void answer(true)}
          >
            {t('crewJoin')}
          </Button>
        )}
        <Button
          variant="ghost"
          loading={busy === 'decline'}
          disabled={busy !== null}
          onClick={() => void answer(false)}
        >
          {t('crewDecline')}
        </Button>
      </div>
    </>
  );
}
