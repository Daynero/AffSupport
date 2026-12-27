/**
 * «Swap video» in the catalog manager (specs/088-reinsert/video-swap.md): the other mode of the
 * «Replace inserts» window. A catalog shows one video, and the person has chosen another finished
 * file of the space for it. Nothing is searched, made or paid for.
 *
 * The unit is the catalog: two catalogs of one video are two lines, and each is decided on its
 * own. A line is «Before» (the video the catalog shows) and «After» (the chosen one) with the
 * one control of the other mode, and two actions: «Replace» and «Decline». «Decline» only takes
 * the line out of this window; the server hears nothing of it.
 *
 * What was sent lives in the space's queue (reinsertQueue.ts), not here: the server finishes a
 * swap by itself, so the window can be closed at once, and opened again it shows where each
 * catalog stands. Only names, states and actions — nothing to read.
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { Alert, Badge, Button, IconButton, Modal, Spinner } from '../../../components/ui/index';
import { ICON_SIZE, ICON_STROKE } from '../../../components/icons';
import { useI18n } from '../../../i18n';
import type { CatalogReinsertBlocker } from '../../../api/space-storage';
import { teamErrorMessageFor } from '../../errors';
import type { CatalogReinsertWindowProps } from './CatalogReinsertWindow';
import {
  reinsertQueueOf,
  useReinsertSnapshot,
  type ReinsertSnapshot,
  type VideoSwapAsk,
  type VideoSwapJob
} from './reinsertQueue';
import { REINSERT_BLOCKER_WORDS, reinsertBlockerOf } from './useCatalogReinsert';
import { footLeaves } from './footMotion';
import { CatalogName } from './CatalogName';
import { ReinsertCompare } from './ReinsertCompare';
import { useMediaAddress } from './useMediaAddress';
import './catalog-reinsert.css';

/** One catalog asked of the window, with the video it shows and the one it is to show. */
export type VideoSwapTarget = VideoSwapAsk;

/** Where one catalog's swap stands; `phase` null: nothing was sent, the person decides. */
interface SwapStanding {
  phase: VideoSwapJob['phase'] | null;
  blocker: CatalogReinsertBlocker | null;
  error: unknown;
}

/**
 * This page's own ask first — if it is of the same two videos: the catalog may have been swapped
 * before, to something else. With none (the page was loaded again, or another page sent it), the
 * server's word under the new video: a catalog listed there already shows it.
 */
export function swapStandingOf(snapshot: ReinsertSnapshot, target: VideoSwapTarget): SwapStanding {
  const job = snapshot.swaps.get(target.catalogId);
  if (
    job &&
    job.videoId === target.videoId &&
    job.replacement.materialId === target.replacement.materialId
  )
    return { phase: job.phase, blocker: job.blocker, error: job.error };
  const shown = snapshot.videos
    .get(target.replacement.materialId)
    ?.catalogs.find(catalog => catalog.catalogId === target.catalogId);
  if (shown) {
    const state = shown.swap?.state;
    return {
      phase: state === 'accepted' ? 'replacing' : state === 'lapsed' ? 'failed' : 'replaced',
      blocker: null,
      error: null
    };
  }
  return { phase: null, blocker: reinsertBlockerOf(snapshot, target), error: null };
}

export function VideoSwapWindow({
  teamId,
  targets,
  focus = null,
  catalogName,
  onClose,
  onChanged
}: Omit<CatalogReinsertWindowProps, 'targets'> & { targets: readonly VideoSwapTarget[] }) {
  const { t } = useI18n();
  const queue = reinsertQueueOf(teamId);
  const snapshot = useReinsertSnapshot(teamId);

  // The list: what was asked, each catalog once, without what the person declined here; then
  // the swaps of other catalogs the server has not finished yet.
  /** Taken back in this window: the line says so, and does not offer to swap again at once. */
  const [back, setBack] = useState<ReadonlySet<string>>(() => new Set());
  const [declined, setDeclined] = useState<ReadonlySet<string>>(() => new Set());
  const items = useMemo(() => {
    const seen = new Set<string>();
    const list: VideoSwapTarget[] = [];
    for (const target of targets)
      if (!seen.has(target.catalogId) && seen.add(target.catalogId)) list.push(target);
    for (const job of snapshot.swaps.values())
      if (job.phase === 'replacing' && !seen.has(job.catalogId) && seen.add(job.catalogId))
        list.push(job);
    return list.filter(item => !declined.has(item.catalogId));
  }, [targets, snapshot.swaps, declined]);
  const [chosen, setChosen] = useState<string | null>(focus ?? targets[0]?.catalogId ?? null);
  const current = items.find(item => item.catalogId === chosen) ?? items[0] ?? null;

  // What the server says of both videos of each catalog, read as the window opens: the old one
  // has the catalog's blocker, the new one says whether the catalog shows it already.
  const asked = [
    ...new Set(targets.flatMap(target => [target.videoId, target.replacement.materialId]))
  ].join(',');
  useEffect(() => {
    if (asked) void queue.refresh(asked.split(','));
  }, [queue, asked]);

  // The catalog list beside the window is told of each step it has not seen: the server took
  // the swap, and the table shows the new video. What stood so when the window opened is not
  // told again.
  const told = useRef<Map<string, SwapStanding['phase']> | null>(null);
  useEffect(() => {
    const first = told.current === null;
    const known = (told.current ??= new Map());
    for (const item of items) {
      const { phase } = swapStandingOf(snapshot, item);
      const before = known.get(item.catalogId);
      if (before === phase) continue;
      known.set(item.catalogId, phase);
      if (first) continue;
      if (phase === 'replacing' || phase === 'replaced')
        onChanged?.({ catalogId: item.catalogId, state: phase });
      // Taken back: the catalog is its old video's row again.
      else if (phase === null && before === 'replacing')
        onChanged?.({ catalogId: item.catalogId, state: 'returned' });
    }
  }, [items, snapshot, onChanged]);

  const decline = (catalogId: string) => {
    queue.dropSwap(catalogId);
    // The last line gone, the window has nothing to show.
    if (items.every(item => item.catalogId === catalogId)) onClose();
    else setDeclined(known => new Set([...known, catalogId]));
  };

  return (
    <Modal
      nested
      size="xl"
      title={t('catalogVideoSwapAction')}
      // Its own close, as the manager under it has: the manager's cross is not this window's.
      headerAction={
        <IconButton variant="ghost" title="" label={t('catalogUpdaterClose')} onClick={onClose}>
          <X size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
        </IconButton>
      }
      className="catalog-reinsert-window"
      knowledgePlace="catalog-swap"
      onClose={onClose}
    >
      <div className="catalog-reinsert-body" data-single={items.length < 2 || undefined}>
        {items.length > 1 && (
          <aside className="catalog-reinsert-side">
            <section className="catalog-reinsert-queue" aria-label={t('productCatalogListTitle')}>
              <ul>
                {items.map(item => {
                  const standing = swapStandingOf(snapshot, item);
                  return (
                    <li key={item.catalogId}>
                      <Button
                        size="sm"
                        variant={item.catalogId === current?.catalogId ? 'soft' : 'ghost'}
                        color="neutral"
                        block
                        aria-current={item.catalogId === current?.catalogId ? 'true' : undefined}
                        className="catalog-reinsert-queue-item"
                        onClick={() => setChosen(item.catalogId)}
                      >
                        <CatalogName
                          name={catalogName(item.catalogId) ?? '—'}
                          hint={false}
                          compact
                        />
                        <StandingBadge standing={standing} />
                      </Button>
                    </li>
                  );
                })}
              </ul>
            </section>
          </aside>
        )}
        {current && (
          <SwapPane
            key={current.catalogId}
            teamId={teamId}
            target={current}
            name={catalogName(current.catalogId) ?? '—'}
            standing={swapStandingOf(snapshot, current)}
            cancelable={
              queue.cancelableSwap(current.catalogId, current.replacement.materialId) !== null
            }
            back={
              !back.has(current.catalogId)
                ? null
                : // The way back is a swap of its own while a table still links the new video.
                  snapshot.videos
                      .get(current.videoId)
                      ?.catalogs.find(catalog => catalog.catalogId === current.catalogId)?.swap
                      ?.state === 'accepted'
                  ? 'going'
                  : 'done'
            }
            canceling={snapshot.deciding.has(current.catalogId)}
            cancelBlocker={snapshot.blocked.get(current.catalogId)?.[0]?.blocker ?? null}
            cancelError={snapshot.decisionErrors.get(current.catalogId)}
            onCancel={() => {
              // Marked with the press: it is read only once the swap is gone, and marked after the
              // answer it would let the foot of an untouched catalog flash in between.
              setBack(known => new Set([...known, current.catalogId]));
              void queue.cancelSwap(current);
            }}
            onReplace={() => void queue.swap(current)}
            onDecline={() => decline(current.catalogId)}
          />
        )}
      </div>
    </Modal>
  );
}

/** The one word of a catalog's line; none while the person has yet to decide and nothing holds. */
function StandingBadge({ standing }: { standing: SwapStanding }) {
  const { t } = useI18n();
  const { phase, blocker } = standing;
  if (phase === 'sending' || phase === 'replacing')
    return <Badge color="info">{t('catalogReinsertReplacing')}</Badge>;
  if (phase === 'replaced') return <Badge color="success">{t('catalogReinsertReplaced')}</Badge>;
  if (phase === 'unfit') return <Badge color="error">{t('catalogVideoSwapUnfit')}</Badge>;
  if (phase === 'failed') return <Badge color="error">{t('catalogReinsertFailed')}</Badge>;
  return blocker ? <Badge color="warning">{t(REINSERT_BLOCKER_WORDS[blocker])}</Badge> : null;
}

function SwapPane({
  teamId,
  target,
  name,
  standing,
  cancelable,
  back,
  canceling,
  cancelBlocker,
  cancelError,
  onCancel,
  onReplace,
  onDecline
}: {
  teamId: string;
  target: VideoSwapTarget;
  name: string;
  standing: SwapStanding;
  /** The swap under way can be taken back; it was; it is being; and why the last try did not. */
  cancelable: boolean;
  back: 'going' | 'done' | null;
  canceling: boolean;
  cancelBlocker: CatalogReinsertBlocker | null;
  cancelError: unknown;
  onCancel(): void;
  onReplace(): void;
  onDecline(): void;
}) {
  const { t } = useI18n();
  const before = useMediaAddress(teamId, target.videoId);
  const after = useMediaAddress(teamId, target.replacement.materialId);
  // The chosen file is gone from the space: the server would refuse it, so it is not asked.
  const shown: SwapStanding =
    standing.phase === null && after.missing ? { ...standing, phase: 'unfit' } : standing;
  const { phase, blocker, error } = shown;
  const underWay = phase === 'sending' || phase === 'replacing';
  /** A failure the same ask may get past: the network, the storage, the space's quota. */
  const again = phase === 'failed' && Boolean(error);

  return (
    <section className="catalog-reinsert-main" aria-label={name}>
      <header className="catalog-reinsert-head">
        <CatalogName name={name} heading />
      </header>
      {before.missing ? (
        // The old video's file is gone: the new one alone, across the width.
        <ReinsertCompare alone before={after} after={null} />
      ) : (
        <ReinsertCompare
          before={before}
          after={after.missing ? null : after}
          names={{ before: target.videoName, after: target.replacement.name }}
        />
      )}
      {/* Another state is another foot: it comes in, the players above stay. */}
      <div
        key={underWay ? 'under-way' : (phase ?? back ?? 'open')}
        ref={footLeaves}
        className="catalog-reinsert-foot"
      >
        {underWay ? (
          <>
            {cancelBlocker ? (
              <span className="catalog-reinsert-word">
                <Badge color="warning">{t(REINSERT_BLOCKER_WORDS[cancelBlocker])}</Badge>
              </span>
            ) : (
              Boolean(cancelError) && (
                <p className="catalog-reinsert-error" role="alert">
                  {teamErrorMessageFor(cancelError, t)}
                </p>
              )
            )}
            <Badge color="info">
              <Spinner /> {t('catalogReinsertReplacing')}
            </Badge>
            {/* There from the first moment: coming later it pushed the word aside. */}
            <Button
              size="sm"
              variant="ghost"
              color="neutral"
              loading={canceling}
              disabled={!cancelable}
              onClick={onCancel}
            >
              {t('teamCancel')}
            </Button>
          </>
        ) : phase === 'replaced' ? (
          <Badge color="success">{t('catalogReinsertReplaced')}</Badge>
        ) : phase === null && back === 'going' ? (
          <Badge color="info">
            <Spinner /> {t('catalogReinsertReturning')}
          </Badge>
        ) : phase === null && back ? (
          <Badge color="success">{t('catalogContentReverted')}</Badge>
        ) : (
          <>
            {again && (
              <Alert color="error" live="alert" title={t('catalogReinsertFailed')}>
                {teamErrorMessageFor(error, t)}
              </Alert>
            )}
            {/* The quiet one first, the one the window exists for last (docs/DESIGN.md). */}
            <Button size="md" variant="ghost" color="neutral" onClick={onDecline}>
              {t('catalogReinsertDecline')}
            </Button>
            {again || (phase === null && !blocker) ? (
              <Button size="md" color="primary" variant="solid" onClick={onReplace}>
                {t('catalogReinsertReplace')}
              </Button>
            ) : (
              // Held or refused: the word of why stands where the action would be.
              <StandingBadge standing={shown} />
            )}
          </>
        )}
      </div>
    </section>
  );
}
