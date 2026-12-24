import { useId } from 'react';
import type { CatalogRegistryRow } from '../../api/team';
import { Button } from '../../components/ui/index';
import { useI18n, type TranslationKey } from '../../i18n';
import { teamErrorMessageFor } from '../errors';
import { catalogCodeMessage } from '../catalogFixActions';
import { catalogRowProgress, catalogStageText } from './CatalogProgressRow';
import { roundReportsStage } from './CatalogRowStage';
import { needsVideo } from './catalogRowActivity';
import type { CatalogRowWord, CatalogWord } from './catalogRowWord';

const WORD_KEYS: Record<CatalogWord, TranslationKey> = {
  new: 'catalogWordNew',
  queued: 'catalogWordQueued',
  updating: 'catalogWordUpdating',
  restitching: 'catalogWordRestitching',
  verifying: 'catalogWordVerifying',
  stopping: 'catalogWordStopping',
  updated: 'catalogWordUpdated',
  partial: 'catalogWordPartial',
  failed: 'catalogWordFailed',
  unconfirmed: 'catalogWordUnconfirmed',
  waitsComputer: 'catalogWordWaitsComputer',
  detached: 'catalogWordDetached',
  changing: 'catalogWordChanging'
};

export const catalogWordKey = (word: CatalogWord): TranslationKey => WORD_KEYS[word];

/** Codes the computer gets over by itself, permission included: not told to the person (R8). */
const SELF_MENDING_CODES: ReadonlySet<string> = new Set([
  'AUTH_REQUIRED',
  'PERMISSION_DENIED',
  'RECOVERY_SECRET_LOST',
  'BACKEND_UNREACHABLE',
  'RATE_LIMITED',
  'DRIVE_UNAVAILABLE',
  'INVALID_RESPONSE',
  'INVALID_INPUT',
  'AGENT_REQUIRED',
  'AGENT_STALLED',
  'AGENT_ID_CONFLICT'
]);

/**
 * The sentence behind the word (091): the stage, the reason, the hint the row used to write out
 * under the name. It lives in the word's tooltip and in the history, not in the row.
 */
export function catalogWordTitle(
  row: CatalogRegistryRow,
  word: CatalogRowWord,
  t: ReturnType<typeof useI18n>['t'],
  when: (iso: string) => string,
  shortWhen: (iso: string) => string
): string | undefined {
  const profile = row.profile;
  const nextTry = word.retryAt ? t('catalogNextTryAt', { time: shortWhen(word.retryAt) }) : null;
  switch (word.word) {
    case 'updated':
      return (
        [
          word.at ? when(word.at) : null,
          word.keptVideo ? t('catalogUpdaterResult_videoKept') : null
        ]
          .filter(Boolean)
          .join(' · ') || undefined
      );
    case 'new':
      return undefined;
    case 'queued':
    case 'updating':
    case 'restitching': {
      const unknown =
        row.videoGeneration?.state === 'unknown' ? t('catalogUpdaterVideoUnknownStop') : null;
      /* One state at a time: a round nobody holds is waiting for its next try, and the stage it
         last reported is where it stopped, not what happens now. Videos still being made are work
         whoever holds the round. */
      const held =
        row.roundWorkerLive === true ||
        (Boolean(row.progressAttemptId) && row.progressAttemptId === row.activeAttemptId);
      if (nextTry && !held && word.word !== 'restitching')
        return [nextTry, unknown].filter(Boolean).join(' · ');
      // The stage the round is at, as the row used to write it under the name; the profile's own
      // wording only stands in until the round has reported one.
      const live = catalogRowProgress(row);
      const fallback: TranslationKey = profile?.reconciliationRequired
        ? 'catalogUpdaterStageVerifying'
        : needsVideo(row) && profile?.restitchStatus !== 'ready'
          ? profile?.restitchStatus === 'preparing'
            ? 'catalogRunPreparingVideo'
            : 'catalogRunVideoWaiting'
          : 'catalogUpdaterUpdatingNow';
      const stage = catalogStageText(
        t,
        live.active && roundReportsStage(row) ? live.label : fallback,
        live.active ? live.count : null
      );
      const tail = word.word === 'queued' ? t('catalogWorkQueued') : null;
      return [stage, tail, unknown].filter(Boolean).join(' · ');
    }
    case 'verifying':
      return t('catalogDeliveryCheckingHint');
    case 'stopping':
      return t('catalogVideoCreationCanceling');
    case 'detached':
      return t('catalogOtherFolderRunHint', { folder: row.driveConnection?.folderName ?? '' });
    case 'unconfirmed':
      return word.code === 'VIDEO_UNKNOWN'
        ? t('catalogUpdaterVideoUnknownStop')
        : row.lastUpdateError === 'CATALOG_ATTEMPT_STATE_INCONSISTENT'
          ? teamErrorMessageFor({ code: row.lastUpdateError }, t)
          : profile?.reconciliationRequired
            ? t('catalogDeliveryUncertainHint')
            : t('catalogUpdaterResult_unknown');
    case 'waitsComputer': {
      if (word.code && word.code !== 'COMPUTER_SILENT') {
        const reason = catalogCodeMessage(word.code, t);
        return nextTry ? `${reason} · ${nextTry}` : reason;
      }
      // The computer answered and said why it stopped: that beats «open Soty», which would not
      // help. What Soty puts right by itself is not told: the video is simply being prepared.
      const blocked = row.videoKept?.blockCode;
      if (blocked)
        return SELF_MENDING_CODES.has(blocked)
          ? t('catalogRunPreparingVideo')
          : catalogCodeMessage(blocked, t);
      return row.videoKept?.computerSeenAt
        ? `${t('catalogVideoComputerSilentSince', { date: when(row.videoKept.computerSeenAt) })} ${t('computerWaiting')}`
        : `${t('catalogVideoComputerSilent')} ${t('computerWaiting')}`;
    }
    case 'partial':
      return t(
        profile?.restitch && !row.lastUpdateError
          ? 'catalogUpdaterResult_videoKept'
          : 'catalogUpdaterResult_partial'
      );
    case 'failed': {
      if (row.videoGeneration?.state === 'unknown') return t('catalogUpdaterVideoUnknownStop');
      // The word says «failed» once; the sentence says why — from the attempt, else from the
      // space's connection, which is what the repair button is for. Neither: the word alone.
      const state = row.driveConnection?.state;
      const code =
        word.code ??
        (state === 'needs_reauth'
          ? 'NEEDS_REAUTH'
          : state === 'root_missing'
            ? 'ROOT_MISSING'
            : state === 'detached'
              ? 'CONNECTION_DETACHED'
              : null);
      const reason = code ? catalogCodeMessage(code, t) : undefined;
      if (!reason) return nextTry ?? undefined;
      return nextTry ? `${reason} · ${nextTry}` : reason;
    }
  }
}

/**
 * One word for the catalog's state, in the colour of its role (091). A press opens the catalog's
 * history. The word is text, never only a colour; the figure beside it is quiet.
 */
export function CatalogRowWordCell({
  row,
  word,
  when,
  shortWhen,
  onPress
}: {
  row: CatalogRegistryRow;
  word: CatalogRowWord;
  when: (iso: string) => string;
  shortWhen: (iso: string) => string;
  /** What a press does: the history, or the settings for a refused re-stitch. */
  onPress?: () => void;
}) {
  const { t } = useI18n();
  const label = t(WORD_KEYS[word.word]);
  const figure = word.count
    ? t('catalogWordCount', { ready: word.count.ready, total: word.count.total })
    : word.word === 'updated' && word.at
      ? shortWhen(word.at)
      : null;
  const title = catalogWordTitle(row, word, t, when, shortWhen);
  const reasonId = useId();
  const name = `${t('catalogWordFor', { word: label, name: row.name })}${figure ? ` · ${figure}` : ''}`;
  return (
    <span className="catalog-word" role="status" data-word={word.word} data-tone={word.tone}>
      {onPress ? (
        <Button
          color="neutral"
          variant="ghost"
          size="sm"
          className="catalog-word-button"
          title={title}
          aria-label={name}
          aria-describedby={title ? reasonId : undefined}
          onClick={onPress}
        >
          {label}
        </Button>
      ) : (
        <span className="catalog-word-text" title={title} aria-label={name}>
          {label}
        </span>
      )}
      {title && (
        <span id={reasonId} className="sr-only">
          {title}
        </span>
      )}
      {figure && <span className="catalog-word-figure">{figure}</span>}
    </span>
  );
}
