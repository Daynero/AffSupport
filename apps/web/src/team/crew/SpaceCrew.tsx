import { useEffect, useState } from 'react';
import { crewPeopleApi, type CrewPeopleClient } from '../../api/crew-people';
import { crewApi, type Crew } from '../../api/team-inserts';
import { useOptionalAuth } from '../../auth/AuthContext';
import { counted } from '../../billing/counted';
import { ErrorState, Skeleton } from '../../components/ui/index';
import { useI18n } from '../../i18n';
import { teamErrorMessageFor } from '../errors';
import { crewStore, refreshGivenInserts } from '../inserts/givenStore';
import { useStorageWords } from '../storage/useSpaceStorage';
import { useOptionalSpaceAccess } from '../tariffs/useSpaceAccess';
import { CrewGives } from './CrewGives';
import { CrewMembership } from './CrewMembership';
import { CrewPeople, type CrewPlaceMore } from './CrewPeople';
import { useCrewPeople } from './useCrewPeople';

/** The team in the settings of a space: its lead's people, or whose team a person is in (101). */
export function SpaceCrew({
  teamId,
  crew,
  client = crewPeopleApi
}: {
  teamId: string;
  crew: Crew;
  client?: CrewPeopleClient;
}) {
  const { t, language } = useI18n();
  const { bytes } = useStorageWords();
  const email = useOptionalAuth()?.user?.email ?? null;
  const recheck = useOptionalSpaceAccess()?.recheck;
  const joined = crew.role === 'joined';
  // The plan of the space is the team's from the day it joined: the reply read before says another.
  useEffect(() => {
    if (joined) void recheck?.();
  }, [joined, recheck]);
  const { people, problem, ...hands } = useCrewPeople(teamId, {
    client,
    crew: crew.role === 'head' ? crew.spaces.map(({ id }) => id).join() : crew.role,
    onChanged: () => void crewStore.refresh(teamId)
  });
  const [busy, setBusy] = useState<string | null>(null);
  const [refused, setRefused] = useState<unknown>(null);
  /** What the team takes may be another thing after it. True once it is done. */
  const act = async (what: string, make: () => Promise<unknown>) => {
    setBusy(what);
    setRefused(null);
    const done = await make().then(
      () => true,
      (error: unknown) => {
        setRefused(error);
        return false;
      }
    );
    await Promise.all([crewStore.refresh(teamId), refreshGivenInserts(teamId), hands.load()]);
    setBusy(null);
    return done;
  };

  const wrong = refused !== null && (
    <p className="team-inserts-error" role="alert">
      {teamErrorMessageFor(refused, t)}
    </p>
  );

  if (crew.role === 'joined') {
    const mine = people?.role === 'joined' ? people : null;
    return (
      <>
        <CrewMembership
          head={mine?.person || crew.head}
          given={mine && mine.held && mine.gb !== null ? bytes(mine.gb * 1e9) : null}
          gives={crew.gives}
          clips={crew.clips}
          spaces={crew.spaces}
          afterLeaving={
            !mine
              ? null
              : mine.back.kind === 'closes'
                ? t('crewCloses') + (mine.back.exit ? ` ${t('crewLeaveCloses')}` : '')
                : mine.back.kind === 'plan'
                  ? t('crewLeaveOwn', { days: counted(language, 'day', mine.back.days ?? 0) })
                  : t('crewLeavePlain', { gb: bytes(mine.back.bytes) })
          }
          busy={busy !== null}
          onGives={on => void act(teamId, () => crewApi.answerGives(teamId, on))}
          onLeave={() => void act(teamId, () => crewApi.leave(teamId))}
        />
        {wrong}
      </>
    );
  }

  const spaces = crew.role === 'head' ? crew.spaces : [];
  const more: Record<string, CrewPlaceMore> = Object.fromEntries(
    spaces.map(space => [
      space.id,
      {
        names: space.people,
        inserts: space.own || (space.lapsed && space.gives === 'off') ? undefined : space.gives
      }
    ])
  );
  return (
    <>
      {people?.role === 'head' ? (
        <CrewPeople
          teamId={teamId}
          people={people}
          problem={problem}
          hands={hands}
          ownEmail={email}
          more={more}
          onAdd={async (address, gb) => {
            const id = await client.add(teamId, address, gb);
            await Promise.all([hands.load(), crewStore.refresh(teamId)]);
            return id;
          }}
          onTakeBack={id => void act(id, () => crewApi.takeBack(id))}
          onRemove={id => void act(id, () => crewApi.remove(teamId, id))}
          onAskInserts={id => act(id, () => crewApi.setGives(teamId, id, true))}
        />
      ) : problem && crew.role === 'head' ? (
        <ErrorState message={problem} retryLabel={t('retry')} onRetry={() => void hands.load()} />
      ) : (
        people === undefined &&
        crew.role === 'head' && <Skeleton shape="row" count={3} label={t('crewPeopleTitle')} />
      )}
      {wrong}
      <CrewGives
        spaces={spaces.map(({ id, owner, name, own, gives, clips, total }) => ({
          id,
          person: owner,
          space: name,
          own,
          gives,
          clips,
          total
        }))}
        busy={busy}
        onGives={(id, on) => void act(id, () => crewApi.setGives(teamId, id, on))}
      />
    </>
  );
}
