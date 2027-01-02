/**
 * «Команда» in the settings of a space (100): the folders it gives to the Studio of its team,
 * and the team of spaces it is in. What the clips show is looked at by `insertsRun`, which goes on
 * when this window is closed.
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import { INSERTS_MAX_FOLDERS, INSERT_SHOWN_MIN_MS } from '@video-compressor/shared';
import {
  addInsertRoots,
  readGivenClips,
  readInsertsWork,
  setInsertRoot,
  SPACE_INSERTS_MAX_CLIPS,
  type InsertsReview
} from '../../api/team-inserts';
import { isPause } from '../../api/over-pause';
import { ErrorState } from '../../components/ui/index';
import { useCredits } from '../../credits/store';
import { useAiWithheld } from '../../credits/access';
import { useOptionalAgentStatus } from '../../AgentContext';
import { formatMoment } from '../../format';
import { useI18n } from '../../i18n';
import { FolderPicker, type FolderPickerClient } from '../catalog/FolderPicker';
import { teamErrorMessageFor } from '../errors';
import { SpaceCrew } from '../crew/SpaceCrew';
import { CrewRestitch, type CrewRestitchClient } from './CrewRestitch';
import { crewStore, insertsReview, useGivenInserts } from './givenStore';
import {
  clipsOf,
  insertBatches,
  priceOf,
  startInserts,
  stopInserts,
  useInsertsRun,
  withinCells,
  type InsertBatch
} from './insertsRun';
import { TeamInsertsView } from './TeamInsertsView';
import { hadItsTurn } from './useInsertsKeeper';

/** How often the page asks while somebody else is at work, and while frames are being made. */
const THEIR_RUN_MS = 10_000;
const FRAMES_MS = 20_000;

/** What one press can do now: the clips, and what it costs. */
interface Offer {
  today: number;
  waiting: number;
  price: number | null;
  missing: number;
  /** What was counted for the price; null for a press that pays nothing. */
  batches: InsertBatch[] | null;
}

/** Something to give the team that nobody has to look at. */
const givesWithoutLooking = ({ roots }: InsertsReview) =>
  roots.some(
    ({ leaving, changes }) =>
      leaving || changes.renamed.count > 0 || changes.moved.count > 0 || changes.removed.count > 0
  );

function useOffer(teamId: string, review: InsertsReview | null | undefined, idle: boolean): Offer {
  const { status } = useCredits();
  const withheld = useAiWithheld();
  const waiting = review?.waiting ?? 0;
  const left = review?.left ?? 0;
  const paid = idle && waiting > left;
  const [batches, setBatches] = useState<InsertBatch[] | null>(null);
  useEffect(() => {
    if (!paid) return;
    let active = true;
    readInsertsWork(teamId).then(
      work => active && setBatches(insertBatches(work, left)),
      () => active && setBatches(null)
    );
    return () => {
      active = false;
    };
  }, [teamId, paid, waiting, left]);
  return useMemo(() => {
    const free = { today: waiting, waiting, price: 0, missing: 0, batches: null };
    if (!review || !paid) return free;
    if (!batches) return { ...free, price: null };
    const available = withheld ? 0 : (status?.available ?? 0);
    const part = withinCells(batches, available);
    const total = clipsOf(batches);
    if (part.length)
      return { today: clipsOf(part), waiting: total, price: priceOf(part), missing: 0, batches };
    // No чарунки for a single batch: what was only renamed or taken away is given all the same.
    if (review.ready && givesWithoutLooking(review)) return free;
    const price = priceOf(batches);
    return { today: total, waiting: total, price, missing: price - available, batches };
  }, [review, paid, batches, waiting, withheld, status]);
}

/** Of what the space gives, how many clips are too short for a montage to take. */
function useShortClips(teamId: string, version: number | null): number {
  const given = useGivenInserts(teamId);
  const folders = (given?.sources ?? [])
    .filter(source => source.teamId === teamId)
    .flatMap(source => source.roots.flatMap(root => root.groups.map(group => group.id)))
    .join();
  const [short, setShort] = useState(0);
  useEffect(() => {
    if (version === null || !folders) return setShort(0);
    const reading = new AbortController();
    readGivenClips(teamId, teamId, folders.split(','), reading.signal).then(
      read => {
        if (reading.signal.aborted) return;
        const clips = new Map(
          read.flatMap(folder => folder.clips.map(clip => [clip.id, clip.durationMs] as const))
        );
        setShort([...clips.values()].filter(ms => ms !== null && ms < INSERT_SHOWN_MIN_MS).length);
      },
      () => undefined
    );
    return () => reading.abort();
  }, [teamId, version, folders]);
  return short;
}

function SpaceInserts({
  teamId,
  client,
  alone
}: {
  teamId: string;
  client: FolderPickerClient;
  /** In a team that does not take its inserts yet: they are read in this space only. */
  alone: boolean;
}) {
  const { t, language } = useI18n();
  const { value: review, error: unread } = insertsReview.use(teamId);
  const own = useInsertsRun(teamId);
  const { status } = useCredits();
  const [picking, setPicking] = useState(false);
  const [refused, setRefused] = useState<unknown>(null);
  const agent = useOptionalAgentStatus();
  const short = useShortClips(teamId, review?.ready?.version ?? null);
  // A run the connection cut may still be held for this very person for a minute: it is not another's.
  const cut = own.error?.job ?? null;
  const theirs =
    own.run || (cut !== null && review?.run?.job === cut) ? null : (review?.run ?? null);
  const offer = useOffer(teamId, review, !own.run && !theirs?.live);

  const every = theirs?.live ? THEIR_RUN_MS : review?.preparing ? FRAMES_MS : null;
  useEffect(() => {
    if (every === null || own.run) return;
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') void insertsReview.refresh(teamId);
    }, every);
    return () => clearInterval(timer);
  }, [teamId, every, own.run]);

  // What the space gives is counted among the spaces of the team too.
  const givenAt = review && (review.ready?.at ?? '');
  const counted = useRef(givenAt);
  useEffect(() => {
    if (typeof givenAt !== 'string' || counted.current === givenAt) return;
    const first = typeof counted.current !== 'string';
    counted.current = givenAt;
    if (!first) void crewStore.refresh(teamId);
  }, [teamId, givenAt]);

  const change = async (make: () => Promise<unknown>) => {
    setRefused(null);
    try {
      await make();
    } catch (caught) {
      setRefused(caught);
    }
    await insertsReview.refresh(teamId);
  };

  if (review === null) return null;
  if (!review && unread)
    return (
      <ErrorState
        message={teamErrorMessageFor(unread, t)}
        retryLabel={t('retry')}
        onRetry={() => void insertsReview.refresh(teamId)}
      />
    );
  const folders = review?.folders ?? 0;
  const clips = review?.clips ?? 0;
  // With nothing left to do there is nothing to go on with either.
  const failed = refused ?? (cut !== null && review && !review.changed ? null : own.error?.cause);
  return (
    <>
      <TeamInsertsView
        roots={review ? review.roots : null}
        ready={
          review?.ready
            ? {
                clips: review.ready.clips,
                when: formatMoment(Date.parse(review.ready.at), language)
              }
            : null
        }
        changed={review?.changed ?? false}
        waiting={offer.waiting}
        today={offer.today}
        price={offer.price}
        missing={offer.missing}
        preparing={review?.preparing ?? 0}
        // The frames a clip is looked at by are made by the app, on this computer.
        noAgent={
          agent !== null &&
          agent.connection !== 'connected' &&
          (offer.waiting > 0 || (review?.preparing ?? 0) > 0)
        }
        blocked={review ? !givesWithoutLooking(review) : true}
        short={short}
        alone={alone}
        limit={
          folders > INSERTS_MAX_FOLDERS
            ? t('teamInsertsTooMany', { count: folders, max: INSERTS_MAX_FOLDERS })
            : clips > SPACE_INSERTS_MAX_CLIPS
              ? t('teamInsertsTooManyClips', { count: clips, max: SPACE_INSERTS_MAX_CLIPS })
              : null
        }
        run={
          own.run
            ? { by: null, tomorrow: false, ...own.run }
            : theirs && (theirs.live || theirs.later)
              ? { ...theirs, tomorrow: !theirs.live }
              : null
        }
        error={
          failed
            ? !refused && own.error?.copy
              ? t(own.error.copy)
              : isPause(failed)
                ? t(refused ? 'teamInsertsOffline' : 'teamInsertsCut')
                : teamErrorMessageFor(failed, t)
            : null
        }
        cut={cut !== null}
        spaces={!alone && review && review.spaces > 1 ? review.spaces : null}
        onAdd={() => setPicking(true)}
        onLeaving={(id, leaving) => void change(() => setInsertRoot(teamId, id, { leaving }))}
        onDescribe={(id, description) =>
          void change(() => setInsertRoot(teamId, id, { description }))
        }
        onRefresh={() => {
          if (!review) return;
          setRefused(null);
          const { batches, price } = offer;
          if (batches && price && status) hadItsTurn(teamId, status.day);
          void startInserts(
            teamId,
            review,
            batches
              ? { cells: price ?? 0, of: new Set(batches.flatMap(({ contentIds }) => contentIds)) }
              : {}
          );
        }}
        onStop={() => void change(() => stopInserts(teamId))}
      />
      {picking && (
        <FolderPicker
          teamId={teamId}
          client={client}
          title={t('teamInsertsChoose')}
          nested
          allowRoot={false}
          selectionId="material"
          onClose={() => setPicking(false)}
          onSelect={folder => {
            setPicking(false);
            void change(() => addInsertRoots(teamId, [folder.id]));
          }}
        />
      )}
    </>
  );
}

export function TeamInsertsTab({
  teamId,
  client
}: {
  teamId: string;
  client: FolderPickerClient & CrewRestitchClient;
}) {
  const crew = crewStore.use(teamId).value;
  return (
    <>
      {crew && <SpaceCrew teamId={teamId} crew={crew} />}
      <SpaceInserts
        teamId={teamId}
        client={client}
        alone={
          crew?.role === 'joined'
            ? crew.gives !== 'on'
            : crew?.role === 'head' &&
              crew.spaces.length > 1 &&
              crew.spaces.some(space => space.own && space.gives !== 'on')
        }
      />
      {crew && crew.role !== 'joined' && <CrewRestitch home={teamId} client={client} />}
    </>
  );
}
