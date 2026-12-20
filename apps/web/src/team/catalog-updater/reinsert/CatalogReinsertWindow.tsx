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
 */

import { useEffect, useMemo, useRef, useState } from 'react';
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
import { teamApi } from '../../../api/team';
import { spaceStorageApi, type CatalogReinsertVideo } from '../../../api/space-storage';
import { teamErrorCodeOf, teamErrorMessageFor } from '../../errors';
import { useTeam } from '../../TeamContext';
import { privateCacheActor } from '../../private-cache-scope';
import { useFreshAddress } from '../../preview/useFreshAddress';
import { Pickers, type Picking } from '../../../inserts/Pickers';
import { loadSetup, type InsertsSetup } from '../../../inserts/job';
import { recipeScopeOf, REINSERT_TOOL } from '../../../inserts/project';
import { useRecipe } from '../../../inserts/useRecipe';
import {
  reinsertVersionFailure,
  reinsertVersionPrice,
  type ReinsertVersionStage
} from '../../../inserts/reinsertVersion';
import { PaidButton } from '../../../studio/ai/PaidButton';
import { useMissingCredits } from '../../../studio/ai/usePaidStep';
import { reinsertQueueOf, type ReinsertAsk, type ReinsertJob } from './reinsertQueue';
import {
  REINSERT_BLOCKER_WORDS,
  reinsertStateOf,
  useReinsertSnapshot,
  type ReinsertRowState
} from './useCatalogReinsert';
import { ReinsertCompare } from './ReinsertCompare';
import './catalog-reinsert.css';

/** One video asked of the window, with the catalog it was asked from. */
export interface CatalogReinsertTarget {
  videoId: string;
  videoName: string;
  catalogId: string;
}

export interface CatalogReinsertWindowProps {
  teamId: string;
  /** The videos asked, in the list's order. */
  targets: readonly CatalogReinsertTarget[];
  /** The video shown first; the first one when absent. */
  focus?: string | null;
  /** A catalog's name, for the line under the video. */
  catalogName(catalogId: string): string | undefined;
  onClose(): void;
}

/** A file name without its extension: «TR 7.mp4» → «TR 7». */
const baseName = (name: string) => name.replace(/\.[^./\\]{1,8}$/u, '') || name;

/** What the search of each video costs; a price that cannot be told counts as nothing. */
function priceOf(durationMs: number | null | undefined): number {
  if (durationMs === null || durationMs === undefined) return 0;
  try {
    return reinsertVersionPrice(durationMs);
  } catch {
    return 0;
  }
}

const STEPS: readonly { id: ReinsertVersionStage['step']; label: TranslationKey }[] = [
  { id: 'finding', label: 'catalogReinsertStepFinding' },
  { id: 'clips', label: 'catalogReinsertStepClips' },
  { id: 'rendering', label: 'catalogReinsertStepRendering' },
  { id: 'saving', label: 'catalogReinsertStepSaving' }
];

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
const STATE_WORDS: Record<Exclude<ReinsertRowState, null>, TranslationKey> = {
  making: 'catalogReinsertMaking',
  review: 'catalogReinsertReview',
  replacing: 'catalogReinsertReplacing'
};

/** A file's address for a player, renewed when it runs out. */
function useMediaAddress(teamId: string, materialId: string | null) {
  const [media, setMedia] = useState<{ id: string; src: string; expiresAt: string } | null>(null);
  useEffect(() => {
    if (!materialId) return;
    let live = true;
    void teamApi.previewMaterial(teamId, materialId, 'media').then(
      result => {
        if (live && result.kind === 'media')
          setMedia({ id: materialId, src: result.rangeUrl, expiresAt: result.expiresAt });
      },
      () => undefined
    );
    return () => {
      live = false;
    };
  }, [teamId, materialId]);
  const shown = media && media.id === materialId ? media : null;
  const renew = useFreshAddress(
    shown,
    () => teamApi.previewMaterial(teamId, materialId ?? '', 'media', { fresh: true }),
    next =>
      materialId && setMedia({ id: materialId, src: next.rangeUrl, expiresAt: next.expiresAt })
  );
  return { src: shown?.src ?? null, onFailed: () => void renew() };
}

export function CatalogReinsertWindow({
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

  // The lengths of the videos, for the price.
  const [lengths, setLengths] = useState<ReadonlyMap<string, number | null>>(new Map());
  const ids = items.map(item => item.videoId).join(',');
  useEffect(() => {
    if (!ids) return;
    const controller = new AbortController();
    void spaceStorageApi.clipFacts(teamId, ids.split(','), controller.signal).then(
      facts => {
        if (controller.signal.aborted || !facts) return;
        setLengths(new Map(facts.map(fact => [fact.id, fact.durationMs])));
      },
      () => undefined
    );
    return () => controller.abort();
  }, [teamId, ids]);

  const askOf = (item: CatalogReinsertTarget): ReinsertAsk => ({
    ...item,
    outputName: t('catalogReinsertOutputName', { name: baseName(item.videoName) })
  });
  /**
   * Videos with nothing made, being made or waiting for a decision. Only those the server has
   * answered about: before its answer a ready candidate looks like nothing, and would be paid
   * for twice.
   */
  const toMake = items.filter(item => {
    const job = snapshot.jobs.get(item.videoId);
    const known = snapshot.videos.get(item.videoId);
    const candidate = known?.candidate;
    return (
      (job?.phase === 'failed' || (!job && known !== undefined)) &&
      (!candidate || candidate.state === 'applied')
    );
  });
  const price = toMake.reduce((sum, item) => sum + priceOf(lengths.get(item.videoId)), 0);
  const missing = useMissingCredits(price);

  return (
    <Modal
      nested
      size="xl"
      title={t('catalogReinsertAction')}
      className="catalog-reinsert-window"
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
              variant="ghost"
              leading={<Plus size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />}
              onClick={() => setPicking('folder')}
            >
              {t('insertsAddFolder')}
            </Button>
            {recipe.error && <p className="catalog-reinsert-error">{recipe.error}</p>}
            {folders.length > 0 && !searching && toMake.length > 0 && (
              <PaidButton
                label="catalogReinsertMake"
                price={price}
                missing={missing}
                onPress={() => queue.enqueue(toMake.map(askOf), folders)}
              />
            )}
          </section>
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
                      <span className="catalog-reinsert-name" title={item.videoName}>
                        {item.videoName}
                      </span>
                      {job?.phase === 'waiting' ? (
                        <Badge color="neutral">{t('catalogReinsertWaiting')}</Badge>
                      ) : failed ? (
                        <Badge color="error">{t('catalogReinsertFailed')}</Badge>
                      ) : applied ? (
                        <Badge color="success">{t('catalogReinsertReplaced')}</Badge>
                      ) : state ? (
                        <Badge color={state === 'review' ? 'secondary' : 'info'}>
                          {t(STATE_WORDS[state])}
                        </Badge>
                      ) : null}
                    </Button>
                  </li>
                );
              })}
            </ul>
          </section>
        </aside>
        {current && (
          <VideoPane
            key={current.videoId}
            teamId={teamId}
            target={current}
            video={snapshot.videos.get(current.videoId) ?? null}
            job={snapshot.jobs.get(current.videoId) ?? null}
            deciding={snapshot.deciding.has(current.videoId)}
            blocked={snapshot.blocked.get(current.videoId) ?? null}
            decisionError={snapshot.decisionErrors.get(current.videoId)}
            catalogName={catalogName}
            canRemake={folders.length > 0 && !searching}
            onCancel={() => queue.cancel(current.videoId)}
            onRemake={() => queue.remake(askOf(current), folders)}
            onAccept={() =>
              void queue.accept(
                current.videoId,
                t('catalogReinsertPreviousName', { name: baseName(current.videoName) })
              )
            }
            onDecline={() => void queue.decline(current.videoId)}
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
  onCancel,
  onRemake,
  onAccept,
  onDecline
}: {
  teamId: string;
  target: CatalogReinsertTarget;
  video: CatalogReinsertVideo | null;
  job: ReinsertJob | null;
  deciding: boolean;
  blocked: { catalogId: string | null; blocker: keyof typeof REINSERT_BLOCKER_WORDS }[] | null;
  decisionError: unknown;
  catalogName(catalogId: string): string | undefined;
  canRemake: boolean;
  onCancel(): void;
  onRemake(): void;
  onAccept(): void;
  onDecline(): void;
}) {
  const { t } = useI18n();
  const candidate = job ? null : (video?.candidate ?? null);
  const review = candidate?.state === 'ready';
  const before = useMediaAddress(teamId, target.videoId);
  const after = useMediaAddress(teamId, review ? candidate.resultMaterialId : null);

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
  const held = Boolean(videoHeld) || catalogs.some(catalog => heldBy(catalog.catalogId));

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
        <h3 className="catalog-reinsert-name" title={target.videoName}>
          {target.videoName}
        </h3>
        <ul className="catalog-reinsert-catalogs">
          {videoHeld && (
            <li>
              <Badge color="warning">{t(REINSERT_BLOCKER_WORDS[videoHeld])}</Badge>
            </li>
          )}
          {catalogs.map(catalog => {
            const waits = heldBy(catalog.catalogId);
            return (
              <li key={catalog.catalogId}>
                <span className="catalog-reinsert-name">
                  {catalogName(catalog.catalogId) ?? '—'}
                </span>
                {waits && <Badge color="warning">{t(REINSERT_BLOCKER_WORDS[waits])}</Badge>}
              </li>
            );
          })}
        </ul>
      </header>
      <ReinsertCompare before={before} after={review ? after : null} />
      <div className="catalog-reinsert-foot">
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
                stages={stagesOf(job?.stage ?? null, t)}
                label={t('catalogReinsertMaking')}
                stepsLabel={t('catalogReinsertSteps')}
              />
            </div>
            {job && (
              <Button size="sm" variant="ghost" color="neutral" onClick={onCancel}>
                {t('teamCancel')}
              </Button>
            )}
          </>
        ) : job?.phase === 'failed' ? (
          <Alert color="error" title={t('catalogReinsertFailed')}>
            {failure}
          </Alert>
        ) : candidate?.state === 'failed' ? (
          <>
            <Badge color="error">{t('catalogReinsertFailed')}</Badge>
            <Button
              size="md"
              color="primary"
              variant="solid"
              disabled={!canRemake}
              onClick={onRemake}
            >
              {t('catalogReinsertRemake')}
            </Button>
          </>
        ) : candidate?.state === 'accepted' || deciding ? (
          <Badge color="info">
            <Spinner /> {t('catalogReinsertReplacing')}
          </Badge>
        ) : candidate?.state === 'applied' ? (
          <Badge color="success">{t('catalogReinsertReplaced')}</Badge>
        ) : review ? (
          <>
            {Boolean(decisionError) && (
              <p className="catalog-reinsert-error" role="alert">
                {teamErrorMessageFor(decisionError, t)}
              </p>
            )}
            {/* The quiet one first, the one the window exists for last (docs/DESIGN.md). */}
            <Button size="md" variant="ghost" color="neutral" onClick={onDecline}>
              {t('catalogReinsertDecline')}
            </Button>
            <Button
              size="md"
              variant="soft"
              color="neutral"
              disabled={!canRemake}
              onClick={onRemake}
            >
              {t('catalogReinsertRemake')}
            </Button>
            {!stale && (
              <Button size="md" color="primary" variant="solid" disabled={held} onClick={onAccept}>
                {t('catalogReinsertReplace')}
              </Button>
            )}
          </>
        ) : null}
      </div>
    </section>
  );
}
