/**
 * «Replace inserts» in the catalog manager (088): the videos of the chosen catalogs get new
 * versions with other inserts, one at a time, and the person decides on each.
 *
 * The unit is the video, not the catalog: two catalogs with one video are one line, and the
 * server replaces it in both. The window only shows the space's queue (reinsertQueue.ts) and
 * sends the person's choices to it; closing it stops nothing.
 *
 * The left column is the preparation (the folders of clips and the one paid button) and the
 * queue; the right one is the chosen video: «Before» and «After» with one control, and under
 * them what can be done now. Only names, states and actions — nothing to read.
 *
 * Opened with targets that name a `replacement`, it is the other window, «Swap video»
 * (VideoSwapWindow.tsx): a catalog is shown another finished file, and nothing is made.
 */

import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Folder, Plus, X } from 'lucide-react';
import {
  Alert,
  Badge,
  Button,
  IconButton,
  Modal,
  Spinner,
  StageProgress,
  type ProgressStage
} from '../../../components/ui/index';
import { ICON_SIZE, ICON_STROKE } from '../../../components/icons';
import { useI18n, type TranslationKey } from '../../../i18n';
import {
  spaceStorageApi,
  type CatalogReinsertBlocker,
  type CatalogReinsertVideo,
  type SpaceClipFacts
} from '../../../api/space-storage';
import { teamErrorCodeOf, teamErrorMessageFor } from '../../errors';
import { useTeam } from '../../TeamContext';
import { privateCacheActor } from '../../private-cache-scope';
import { Pickers, type Picking } from '../../../inserts/Pickers';
import { loadSetup, type InsertsSetup } from '../../../inserts/job';
import { recipeScopeOf, REINSERT_TOOL } from '../../../inserts/project';
import { useRecipe } from '../../../inserts/useRecipe';
import {
  ReinsertVersionError,
  reinsertVersionFailure,
  reinsertVersionPrice,
  type ReinsertVersionStage
} from '../../../inserts/reinsertVersion';
import { forgetFound, useFoundKnown } from '../../../inserts/reinsert/foundMemory';
import { PaidButton } from '../../../studio/ai/PaidButton';
import { useMissingCredits } from '../../../studio/ai/usePaidStep';
import {
  REINSERT_WATCH_MS,
  reinsertQueueOf,
  useReinsertSnapshot,
  type ReinsertAsk,
  type ReinsertDecision,
  type ReinsertJob
} from './reinsertQueue';
import {
  REINSERT_BLOCKER_WORDS,
  reinsertStateOf,
  type ReinsertVideoState
} from './useCatalogReinsert';
import { footLeaves } from './footMotion';
import { CatalogName, VideoName } from './CatalogName';
import { ReinsertCompare } from './ReinsertCompare';
import { useMediaAddress } from './useMediaAddress';
import { VideoSwapWindow, type VideoSwapTarget } from './VideoSwapWindow';
import './catalog-reinsert.css';

/** A lost answer about the lengths of the videos is asked for again after this. */
const FACTS_RETRY_MS = 5_000;

/** One video asked of the window, with the catalog it was asked from. */
export interface CatalogReinsertTarget {
  videoId: string;
  videoName: string;
  catalogId: string;
  /**
   * The other mode of the window, «Swap video» (specs/088-reinsert/video-swap.md): this catalog
   * is to show this finished file of the space instead of `videoId`. The unit is then the
   * catalog, and nothing is made or paid for.
   */
  replacement?: { materialId: string; name: string };
}

export interface CatalogReinsertWindowProps {
  teamId: string;
  /**
   * The videos asked, in the list's order. One opening is one mode — the first target's: a
   * target of the other mode is left out.
   */
  targets: readonly CatalogReinsertTarget[];
  /** The video shown first (in «Swap video», the catalog); the first one when absent. */
  focus?: string | null;
  /** A catalog's name, for the line under the video. */
  catalogName(catalogId: string): string | undefined;
  onClose(): void;
  /**
   * «Swap video» only: the server took a catalog's swap (`replacing` — the catalog's video is
   * already the new one), the table shows it (`replaced`), or it was taken back (`returned`).
   */
  onChanged?(event: { catalogId: string; state: 'replacing' | 'replaced' | 'returned' }): void;
}

/** A file name without its extension: «TR 7.mp4» → «TR 7». */
const baseName = (name: string) => name.replace(/\.[^./\\]{1,8}$/u, '') || name;

/** What the search of a video costs; null when it cannot be told (no length, or a bad one). */
function priceOf(durationMs: number | null | undefined): number | null {
  if (durationMs === null || durationMs === undefined) return null;
  try {
    return reinsertVersionPrice(durationMs);
  } catch {
    return null;
  }
}

/** The price the app measured when it refused the one on the button, if that is why it failed. */
function measuredPrice(job: ReinsertJob | undefined): number | null {
  const error = job?.phase === 'failed' ? job.error : null;
  return error instanceof ReinsertVersionError && error.failure === 'price_changed'
    ? error.price
    : null;
}

/** What holds a video from being replaced: its own reason, or any of its catalogs'. */
function blockerOf(video: CatalogReinsertVideo | undefined): CatalogReinsertBlocker | null {
  if (!video) return null;
  return video.blocker ?? video.catalogs.find(catalog => catalog.blocker)?.blocker ?? null;
}

const STEPS: readonly { id: ReinsertVersionStage['step']; label: TranslationKey }[] = [
  { id: 'finding', label: 'catalogReinsertStepFinding' },
  { id: 'clips', label: 'catalogReinsertStepClips' },
  { id: 'rendering', label: 'catalogReinsertStepRendering' },
  { id: 'saving', label: 'catalogReinsertStepSaving' }
];

/**
 * A video the server says is being made, with no work of this page behind it (the page was opened
 * again mid-way): a candidate is registered as its run opens, so the search and the clips are done.
 */
const RUN_OPEN: ReinsertVersionStage = { step: 'rendering', progress: null };

/** The four steps of one video as one bar: done, under way (with its share when known), next. */
function stagesOf(
  stage: ReinsertVersionStage | null,
  t: (key: TranslationKey) => string
): ProgressStage[] {
  const at = stage ? STEPS.findIndex(step => step.id === stage.step) : 0;
  const fraction =
    stage?.step === 'clips'
      ? stage.total > 0
        ? stage.done / stage.total
        : undefined
      : stage && 'progress' in stage && stage.progress !== null
        ? stage.progress
        : undefined;
  return STEPS.map((step, index) => ({
    id: step.id,
    label: t(step.label),
    state: index < at ? 'complete' : index === at ? 'active' : 'pending',
    ...(index === at && fraction !== undefined ? { fraction } : {})
  }));
}

/** The words of the window's state of a video. */
const STATE_WORDS: Record<Exclude<ReinsertVideoState, null>, TranslationKey> = {
  making: 'catalogReinsertMaking',
  review: 'catalogReinsertReview',
  replacing: 'catalogReinsertReplacing'
};

const swaps = (target: CatalogReinsertTarget): target is VideoSwapTarget =>
  Boolean(target.replacement);

export function CatalogReinsertWindow(props: CatalogReinsertWindowProps) {
  const swapping = props.targets[0] ? swaps(props.targets[0]) : false;
  const asked = useMemo(
    () => ({
      inserts: props.targets.filter(target => !swaps(target)),
      swaps: props.targets.filter(swaps)
    }),
    [props.targets]
  );
  return swapping ? (
    <VideoSwapWindow {...props} targets={asked.swaps} />
  ) : (
    <InsertsWindow {...props} targets={asked.inserts} />
  );
}

function InsertsWindow({
  teamId,
  targets,
  focus = null,
  catalogName,
  onClose
}: CatalogReinsertWindowProps) {
  const { t } = useI18n();
  const { revision } = useTeam();
  const queue = reinsertQueueOf(teamId);
  const snapshot = useReinsertSnapshot(teamId);

  // The list: what was asked, then what the space's queue is still working on.
  const items = useMemo(() => {
    const seen = new Set<string>();
    const list: CatalogReinsertTarget[] = [];
    for (const target of [...targets, ...snapshot.jobs.values()])
      if (!seen.has(target.videoId) && seen.add(target.videoId))
        list.push({
          videoId: target.videoId,
          videoName: target.videoName,
          catalogId: target.catalogId
        });
    return list;
  }, [targets, snapshot.jobs]);
  const [chosen, setChosen] = useState<string | null>(focus ?? targets[0]?.videoId ?? null);
  const current = items.find(item => item.videoId === chosen) ?? items[0] ?? null;

  // What the server says of the asked videos, read as the window opens.
  const asked = targets.map(target => target.videoId).join(',');
  useEffect(() => {
    if (asked) void queue.refresh(asked.split(','));
  }, [queue, asked]);

  // The folders of clips, as the Studio's «Replace inserts» keeps them for this space.
  const scope = recipeScopeOf(JSON.stringify([privateCacheActor(), teamId]), REINSERT_TOOL);
  const [setup, setSetup] = useState<InsertsSetup>(() => ({ ...loadSetup(scope), voice: null }));
  const recipe = useRecipe({
    teamId,
    scope,
    setup,
    apply: make => setSetup(make),
    revision
  });
  const [picking, setPicking] = useState<Exclude<Picking, 'video'> | null>(null);
  const openVideo = useRef<(() => void) | null>(null);
  const folders = setup.folders;
  const searching = folders.some(root => root.groups === null);

  // The length of each video, for the price, and its content, for what was paid already; null
  // until the space has answered.
  const [facts, setFacts] = useState<ReadonlyMap<
    string,
    Pick<SpaceClipFacts, 'durationMs' | 'contentId'>
  > | null>(null);
  /** The videos that changed their content here: their facts are asked for again. */
  const [traded, setTraded] = useState(0);
  const ids = items.map(item => item.videoId).join(',');
  useEffect(() => {
    if (!ids) return;
    const controller = new AbortController();
    let later: ReturnType<typeof setTimeout> | undefined;
    const ask = () =>
      void spaceStorageApi.clipFacts(teamId, ids.split(','), controller.signal).then(
        answer => {
          if (controller.signal.aborted || !answer) return;
          setFacts(new Map(answer.map(fact => [fact.id, fact])));
        },
        () => {
          // Without the lengths there is no button: a lost answer is asked for again.
          if (!controller.signal.aborted) later = setTimeout(ask, FACTS_RETRY_MS);
        }
      );
    ask();
    return () => {
      controller.abort();
      clearTimeout(later);
    };
  }, [teamId, ids, traded]);
  /** The video has another content from now on: its kept search and its length are of the old one. */
  const contentTraded = (videoId: string) => {
    forgetFound(teamId, videoId);
    setFacts(known => known && new Map([...known].filter(([id]) => id !== videoId)));
    setTraded(times => times + 1);
  };

  /*
   * Videos replaced while this window is open. Paid for and replaced a moment ago, a video next
   * to a yellow button with a price reads as a request to pay again: it is not offered here until
   * the window is opened anew from the catalog's row. A video seen replacing counts; one that is
   * already replaced counts only if this window saw its candidate before.
   */
  const watched = useRef(new Set<string>());
  const [replacedHere, setReplacedHere] = useState<ReadonlySet<string>>(() => new Set());
  useEffect(() => {
    const fresh: string[] = [];
    const undone: string[] = [];
    for (const item of items) {
      const candidate = snapshot.videos.get(item.videoId)?.candidate;
      // One taken back, here or in another tab, is offered again: the video is as it was before.
      if (candidate?.undone && replacedHere.has(item.videoId)) undone.push(item.videoId);
      if (!candidate || candidate.undone) continue;
      const replaced =
        candidate.state === 'accepted' ||
        (candidate.state === 'applied' && watched.current.has(candidate.id));
      if (candidate.state !== 'applied') watched.current.add(candidate.id);
      if (replaced && !replacedHere.has(item.videoId)) fresh.push(item.videoId);
    }
    if (fresh.length || undone.length)
      setReplacedHere(known => new Set([...known, ...fresh].filter(id => !undone.includes(id))));
  }, [items, snapshot.videos, replacedHere]);

  /**
   * The price on the button for this video: the app's own measure once it gave one; nothing
   * for a video whose search is kept on this device (it is not searched again).
   */
  const kept = useFoundKnown();
  const priceFor = (videoId: string) =>
    measuredPrice(snapshot.jobs.get(videoId)) ??
    (kept(teamId, videoId, facts?.get(videoId)?.contentId ?? null)
      ? 0
      : priceOf(facts?.get(videoId)?.durationMs));
  const askOf = (item: CatalogReinsertTarget): ReinsertAsk => {
    const expectedPrice = priceFor(item.videoId);
    return {
      ...item,
      outputName: t('catalogReinsertOutputName', { name: baseName(item.videoName) }),
      ...(expectedPrice !== null ? { expectedPrice } : {})
    };
  };
  /**
   * Videos with nothing made, being made or waiting for a decision. Only those the server has
   * answered about: before its answer a ready candidate looks like nothing, and would be paid
   * for twice. A video replaced in this window is not among them.
   */
  const toMake = items.filter(item => {
    if (replacedHere.has(item.videoId)) return false;
    // A video a catalog holds could be paid for and made, and then not be replaced.
    if (blockerOf(snapshot.videos.get(item.videoId))) return false;
    const job = snapshot.jobs.get(item.videoId);
    const known = snapshot.videos.get(item.videoId);
    const candidate = known?.candidate;
    return (
      (job?.phase === 'failed' || (!job && known !== undefined)) &&
      (!candidate || candidate.state === 'applied')
    );
  });
  /*
   * Money: the button is there only with every price known. Until the space has said the
   * lengths there is none; a video whose length it cannot tell is not offered, for its price
   * could not be shown.
   */
  const lengthsKnown = facts !== null && toMake.every(item => facts.has(item.videoId));
  const priced = lengthsKnown ? toMake.filter(item => priceFor(item.videoId) !== null) : [];
  const price = priced.reduce((sum, item) => sum + (priceFor(item.videoId) ?? 0), 0);
  const missing = useMissingCredits(price);
  /** With no folder yet it is the one thing to do here — if a video has no version at all. */
  const folderFirst =
    folders.length === 0 && toMake.some(item => !snapshot.videos.get(item.videoId)?.candidate);

  return (
    <Modal
      nested
      size="xl"
      title={t('catalogReinsertAction')}
      // Its own close, as the manager under it has: the manager's cross is not this window's.
      headerAction={
        <IconButton variant="ghost" title="" label={t('catalogUpdaterClose')} onClick={onClose}>
          <X size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
        </IconButton>
      }
      className="catalog-reinsert-window"
      knowledgePlace="studio-reinsert"
      onClose={onClose}
    >
      <div className="catalog-reinsert-body">
        <aside className="catalog-reinsert-side">
          <section className="catalog-reinsert-folders" aria-label={t('insertsFolders')}>
            <h3>{t('insertsFolders')}</h3>
            {folders.length > 0 && (
              <ul>
                {folders.map(root => (
                  <li key={root.id}>
                    {root.groups === null ? (
                      <Spinner />
                    ) : (
                      <Folder size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
                    )}
                    <span className="catalog-reinsert-name" title={root.name}>
                      {root.name}
                    </span>
                    <span className="catalog-reinsert-muted">
                      {root.groups === null
                        ? (recipe.found[root.id]?.clips ?? '')
                        : root.groups
                            .filter(group => !group.off)
                            .reduce((sum, group) => sum + group.clips, 0)}
                    </span>
                    <IconButton
                      size="xs"
                      title=""
                      label={t('insertsRemoveFolder', { name: root.name })}
                      onClick={() => recipe.removeFolder(root.id)}
                    >
                      <X size={16} strokeWidth={ICON_STROKE} aria-hidden="true" />
                    </IconButton>
                  </li>
                ))}
              </ul>
            )}
            <Button
              size="sm"
              variant={folderFirst ? 'solid' : 'ghost'}
              color={folderFirst ? 'primary' : undefined}
              leading={<Plus size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />}
              onClick={() => setPicking('folder')}
            >
              {t('insertsAddFolder')}
            </Button>
            {recipe.error && <p className="catalog-reinsert-error">{recipe.error}</p>}
            {folders.length > 0 && !searching && priced.length > 0 && (
              <PaidButton
                label="catalogReinsertMake"
                free="catalogReinsertMakeFree"
                price={price}
                missing={missing}
                onPress={() => queue.enqueue(priced.map(askOf), folders)}
              />
            )}
          </section>
          {/* One video is no queue: its name and its state are beside it already. */}
          {items.length > 1 && (
            <section className="catalog-reinsert-queue" aria-label={t('catalogReinsertQueue')}>
              <ul>
                {items.map(item => {
                  const state = reinsertStateOf(snapshot, item.videoId);
                  const job = snapshot.jobs.get(item.videoId);
                  const applied =
                    snapshot.videos.get(item.videoId)?.candidate?.state === 'applied' && !job;
                  const failed =
                    job?.phase === 'failed' ||
                    snapshot.videos.get(item.videoId)?.candidate?.state === 'failed';
                  const held = blockerOf(snapshot.videos.get(item.videoId));
                  return (
                    <li key={item.videoId}>
                      <Button
                        size="sm"
                        variant={item.videoId === current?.videoId ? 'soft' : 'ghost'}
                        color="neutral"
                        block
                        aria-current={item.videoId === current?.videoId ? 'true' : undefined}
                        className="catalog-reinsert-queue-item"
                        onClick={() => setChosen(item.videoId)}
                      >
                        {/* No hint: it opened over the next line, and the chosen video's whole
                          name is the right column's heading. */}
                        <VideoName name={item.videoName} hint={false} />
                        {job?.phase === 'waiting' ? (
                          <Badge color="neutral">{t('catalogReinsertWaiting')}</Badge>
                        ) : failed ? (
                          <Badge color="error">{t('catalogReinsertFailed')}</Badge>
                        ) : applied ? (
                          <Badge color="success">
                            {t(
                              snapshot.videos.get(item.videoId)?.candidate?.undone
                                ? 'catalogContentReverted'
                                : 'catalogReinsertReplaced'
                            )}
                          </Badge>
                        ) : state ? (
                          <Badge color={state === 'review' ? 'secondary' : 'info'}>
                            {t(STATE_WORDS[state])}
                          </Badge>
                        ) : held ? (
                          <Badge color="warning">{t(REINSERT_BLOCKER_WORDS[held])}</Badge>
                        ) : null}
                      </Button>
                    </li>
                  );
                })}
              </ul>
            </section>
          )}
        </aside>
        {current && (
          <VideoPane
            key={current.videoId}
            teamId={teamId}
            target={current}
            video={snapshot.videos.get(current.videoId) ?? null}
            job={snapshot.jobs.get(current.videoId) ?? null}
            deciding={snapshot.deciding.get(current.videoId) ?? null}
            blocked={snapshot.blocked.get(current.videoId) ?? null}
            decisionError={snapshot.decisionErrors.get(current.videoId)}
            catalogName={catalogName}
            canRemake={folders.length > 0 && !searching}
            price={priceFor(current.videoId)}
            onCancel={() => queue.cancel(current.videoId)}
            onRemake={() => queue.remake(askOf(current), folders)}
            onRetry={() => {
              const again = priceFor(current.videoId);
              queue.retry(current.videoId, again ?? undefined);
            }}
            onDismiss={() => queue.dismiss(current.videoId)}
            onAccept={() =>
              void queue
                .accept(
                  current.videoId,
                  t('catalogReinsertPreviousName', { name: baseName(current.videoName) })
                )
                .then(accepted => {
                  if (accepted) contentTraded(current.videoId);
                })
            }
            onDecline={() => void queue.decline(current.videoId)}
            onAsk={() => void queue.refresh([current.videoId])}
            onUndo={() =>
              void queue
                .undo(
                  current.videoId,
                  t('catalogReinsertOutputName', { name: baseName(current.videoName) })
                )
                .then(answer => {
                  if (answer.state !== 'done') return;
                  contentTraded(current.videoId);
                  setReplacedHere(
                    known => new Set([...known].filter(id => id !== current.videoId))
                  );
                })
            }
          />
        )}
      </div>
      <Pickers
        teamId={teamId}
        openVideo={openVideo}
        picking={picking}
        replacing
        onClose={() => setPicking(null)}
        onVideo={() => undefined}
        onFolder={(_what, folder, scan) => {
          setPicking(null);
          recipe.addFolder(folder, scan);
        }}
      />
    </Modal>
  );
}

/** Everything but «Several videos» ends without the person: only then a «when» can be promised. */
const endsByItself = (blocker: CatalogReinsertBlocker | null | undefined): boolean =>
  Boolean(blocker) && blocker !== 'several_creatives';

function VideoPane({
  teamId,
  target,
  video,
  job,
  deciding,
  blocked,
  decisionError,
  catalogName,
  canRemake,
  price,
  onCancel,
  onRemake,
  onRetry,
  onDismiss,
  onAccept,
  onDecline,
  onUndo,
  onAsk
}: {
  teamId: string;
  target: CatalogReinsertTarget;
  video: CatalogReinsertVideo | null;
  job: ReinsertJob | null;
  /** The decision on its way: the button pressed turns, the others wait. */
  deciding: ReinsertDecision | null;
  blocked: { catalogId: string | null; blocker: keyof typeof REINSERT_BLOCKER_WORDS }[] | null;
  decisionError: unknown;
  catalogName(catalogId: string): string | undefined;
  canRemake: boolean;
  /** What another try costs, as on «Make»; null when it cannot be told, and then none is made. */
  price: number | null;
  onCancel(): void;
  onRemake(): void;
  /** A failed try: made again, or put away (back to the candidate it was to replace). */
  onRetry(): void;
  onDismiss(): void;
  onAccept(): void;
  onDecline(): void;
  onUndo(): void;
  /** The server is asked again how the video stands. */
  onAsk(): void;
}) {
  const { t } = useI18n();
  const whyId = useId();
  const missing = useMissingCredits(price ?? 0);
  const candidate = job ? null : (video?.candidate ?? null);
  const review = candidate?.state === 'ready';
  /*
   * Once replaced, the video holds the new version and the candidate's file — in the trash —
   * the old one. «Before» stays the old version and «After» is what the catalogs show now.
   */
  const swapped = candidate?.state === 'accepted' || candidate?.state === 'applied';
  // «Back as it was» trades the two contents under the same two files: both are read again.
  const contents = swapped && candidate.undone ? candidate.id : '';
  const before = useMediaAddress(
    teamId,
    swapped ? (candidate.resultMaterialId ?? null) : target.videoId,
    contents
  );
  const after = useMediaAddress(
    teamId,
    review ? candidate.resultMaterialId : swapped ? target.videoId : null,
    contents
  );
  // The old version can no longer be played (its file left the trash): the video alone.
  const alone = swapped && (!candidate.resultMaterialId || before.missing);

  // The catalogs that show this video, each with what holds it, if anything.
  const catalogs = video?.catalogs.length
    ? video.catalogs
    : [{ catalogId: target.catalogId, lane: 'round' as const, blocker: null }];
  const heldBy = (catalogId: string) =>
    blocked?.find(entry => entry.catalogId === catalogId)?.blocker ??
    video?.catalogs.find(catalog => catalog.catalogId === catalogId)?.blocker ??
    null;
  const videoHeld = blocked?.find(entry => entry.catalogId === null)?.blocker ?? video?.blocker;
  const stale = teamErrorCodeOf(decisionError) === 'SOURCE_CHANGED';
  // The server refuses «Replace» as a whole while any catalog of the video waits.
  const held =
    videoHeld ?? catalogs.map(catalog => heldBy(catalog.catalogId)).find(Boolean) ?? null;

  /** The replacement goes back, or did. */
  const undone = swapped && candidate.undone === true;
  // What holds the video or a catalog of it by the server's last word, not by an old refusal.
  const heldNow = video?.blocker ?? catalogs.find(catalog => catalog.blocker)?.blocker ?? null;
  const onItsWay = candidate?.state === 'accepted';
  /**
   * «Back as it was» is there: of the replacement under way, or of the last one. While a catalog
   * writes its table the server takes the way back off a replacement under way: the button waits
   * in its place, it does not leave and come again.
   */
  const canUndo =
    !job &&
    !undone &&
    (((swapped || !candidate) && Boolean(video?.undo)) ||
      (onItsWay && !alone && endsByItself(heldNow)));
  // A replacement on its way holds its catalogs itself, and the server says when it can be left.
  const undoWaits = canUndo && !(onItsWay && video?.undo) && heldNow !== null;
  // The watch of a held video ends after a while: with the button off, nobody would ask again.
  useEffect(() => {
    if (!undoWaits) return;
    const timer = setInterval(onAsk, REINSERT_WATCH_MS);
    return () => clearInterval(timer);
    // One clock for as long as it waits, whatever is drawn meanwhile.
  }, [undoWaits, target.videoId]);
  // Which foot stands: another one comes in, the same one changes in place. A decision on its
  // way is the same foot: its button turns until the server's state is read.
  const foot = job
    ? job.phase
    : undone
      ? candidate.state === 'accepted'
        ? 'returning'
        : 'undone'
      : (candidate?.state ?? 'none');
  // Why a press would be refused stands beside the button; over the players only without one.
  // Of a replacement that can be left now, only what a press was answered counts.
  const beside = canUndo && onItsWay && !undoWaits ? (blocked?.[0]?.blocker ?? null) : held;
  const heldBeside = (review || canUndo) && beside !== null;

  let failure: string | null = null;
  if (job?.phase === 'failed') {
    try {
      failure = reinsertVersionFailure(job.error, t);
    } catch {
      failure = teamErrorMessageFor(job.error, t);
    }
  }

  return (
    <section className="catalog-reinsert-main" aria-label={target.videoName}>
      <header className="catalog-reinsert-head">
        <VideoName name={target.videoName} heading />
        <ul className="catalog-reinsert-catalogs">
          {videoHeld && !heldBeside && (
            <li>
              <Badge color="warning">{t(REINSERT_BLOCKER_WORDS[videoHeld])}</Badge>
            </li>
          )}
          {catalogs.map(catalog => {
            const waits = heldBy(catalog.catalogId);
            // The one catalog of a video has the video's own name: said twice, it is only noise.
            if (catalogs.length === 1 && (!waits || heldBeside)) return null;
            return (
              <li key={catalog.catalogId}>
                {catalogs.length > 1 && (
                  <CatalogName name={catalogName(catalog.catalogId) ?? '—'} />
                )}
                {waits && <Badge color="warning">{t(REINSERT_BLOCKER_WORDS[waits])}</Badge>}
              </li>
            );
          })}
        </ul>
      </header>
      {alone ? (
        <ReinsertCompare alone before={after} after={null} />
      ) : (
        <ReinsertCompare before={before} after={review || swapped ? after : null} />
      )}
      <div
        key={foot}
        ref={footLeaves}
        className={canUndo ? 'catalog-reinsert-foot has-back' : 'catalog-reinsert-foot'}
      >
        {!job && !undone && Boolean(decisionError) && (
          <p className="catalog-reinsert-error" role="alert">
            {teamErrorMessageFor(decisionError, t)}
          </p>
        )}
        {heldBeside &&
          (canUndo && endsByItself(beside) ? (
            <p id={whyId} className="catalog-reinsert-word is-why" role="status">
              {t('catalogReinsertBackWaits', { what: t(REINSERT_BLOCKER_WORDS[beside]) })}
            </p>
          ) : (
            <span id={whyId} className="catalog-reinsert-word">
              <Badge color="warning">{t(REINSERT_BLOCKER_WORDS[beside])}</Badge>
            </span>
          ))}
        {job?.phase === 'waiting' ? (
          <>
            <Badge color="neutral">{t('catalogReinsertWaiting')}</Badge>
            <Button size="sm" variant="ghost" color="neutral" onClick={onCancel}>
              {t('teamCancel')}
            </Button>
          </>
        ) : job?.phase === 'making' || candidate?.state === 'making' ? (
          <>
            <div className="catalog-reinsert-progress">
              <StageProgress
                stages={stagesOf(job ? job.stage : RUN_OPEN, t)}
                label={t('catalogReinsertMaking')}
                stepsLabel={t('catalogReinsertSteps')}
              />
            </div>
            {/* Always there: a run no page and no computer goes on with would stand for ever. */}
            <Button
              size="sm"
              variant="ghost"
              color="neutral"
              loading={job ? job.stopping : deciding === 'decline'}
              onClick={onCancel}
            >
              {t('teamCancel')}
            </Button>
          </>
        ) : job?.phase === 'failed' ? (
          <>
            <Alert color="error" title={t('catalogReinsertFailed')}>
              {failure}
            </Alert>
            {/* A way out of every failure: back to what the server has, or the same try again. */}
            <Button size="md" variant="ghost" color="neutral" onClick={onDismiss}>
              {t('catalogUpdaterClose')}
            </Button>
            <PaidButton
              foot
              quiet
              label="catalogReinsertAgainPaid"
              free="tryAgain"
              price={price}
              missing={missing}
              disabled={!canRemake}
              onPress={onRetry}
            />
          </>
        ) : candidate?.state === 'failed' ? (
          <>
            {/* The same look as a failure of this page's own; why, only that page knew. */}
            <Alert color="error" title={t('catalogReinsertFailed')} />
            <Button
              size="md"
              variant="ghost"
              color="neutral"
              loading={deciding === 'decline'}
              onClick={onDecline}
            >
              {t('catalogReinsertDecline')}
            </Button>
            <PaidButton
              foot
              label="catalogReinsertRemakePaid"
              free="catalogReinsertRemake"
              price={price}
              missing={missing}
              disabled={!canRemake || deciding !== null}
              onPress={onRemake}
            />
          </>
        ) : foot === 'returning' ? (
          <Badge color="info">
            <Spinner /> {t('catalogReinsertReturning')}
          </Badge>
        ) : undone ? (
          <Badge color="success">{t('catalogContentReverted')}</Badge>
        ) : swapped || canUndo ? (
          <>
            {candidate?.state === 'accepted' ? (
              <Badge color="info">
                <Spinner /> {t('catalogReinsertReplacing')}
              </Badge>
            ) : (
              <Badge color="success">{t('catalogReinsertReplaced')}</Badge>
            )}
            {canUndo && (
              <Button
                size="md"
                variant="soft"
                color="neutral"
                loading={deciding === 'undo'}
                disabled={undoWaits}
                aria-describedby={heldBeside ? whyId : undefined}
                onClick={onUndo}
              >
                {t('catalogReinsertBack')}
              </Button>
            )}
          </>
        ) : review ? (
          <>
            {/* The quiet one first, the one the window exists for last (docs/DESIGN.md). */}
            <Button
              size="md"
              variant="ghost"
              color="neutral"
              loading={deciding === 'decline'}
              disabled={deciding !== null}
              onClick={onDecline}
            >
              {t('catalogReinsertDecline')}
            </Button>
            <PaidButton
              foot
              quiet
              label="catalogReinsertRemakePaid"
              free="catalogReinsertRemake"
              price={price}
              missing={missing}
              disabled={!canRemake || deciding !== null}
              onPress={onRemake}
            />
            {!stale && (
              <Button
                size="md"
                color="primary"
                variant="solid"
                loading={deciding === 'accept'}
                disabled={held !== null || deciding !== null}
                onClick={onAccept}
              >
                {t('catalogReinsertReplace')}
              </Button>
            )}
          </>
        ) : null}
      </div>
    </section>
  );
}
