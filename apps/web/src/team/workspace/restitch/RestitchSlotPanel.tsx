/**
 * What a clip of the re-stitch timeline opens (071): its switch, its pictures and its length.
 *
 * One panel under the strip rather than two columns beside each other — the strip already shows
 * both ends, so the panel only needs to say more about the one that was picked, the way an
 * editor's inspector follows the selected clip.
 */

import { useEffect, useState } from 'react';
import { Image as ImageIcon, Timer } from 'lucide-react';
import type {
  RestitchPoolSummary,
  RestitchSlot,
  RestitchSourceInput,
  StorageBackend
} from '@video-compressor/shared';
import { ICON_SIZE, ICON_STROKE } from '../../../components/icons';
import {
  Button,
  Collapse,
  Input,
  RadioGroup,
  SegmentedControl,
  Skeleton,
  Switch
} from '../../../components/ui/index';
import { parseMillisecondsInput } from '../../../components/ImageEmbeddingSection';
import type { RestitchPoolVideos } from '../../../api/team';
import { useI18n, type TranslationKey } from '../../../i18n';
import { RestitchSourcePool, type RestitchSourcePoolClient } from '../RestitchSourcePool';
import { RestitchTakes } from '../../restitch/RestitchTakes';
import { countOf, ownLevel, takenOf } from '../../restitch/restitchPools';
import { BUILTIN_PICTURES, builtinSlot, type RestitchForm } from './restitch-form';
import { RestitchLevelGroups } from './RestitchLevelGroups';
import type { RestitchLevels } from './useRestitchLevels';

export function RestitchSlotPanel({
  teamId,
  slot,
  form,
  onForm,
  formEditable,
  pool,
  poolsEditable,
  poolClient,
  onPoolChange,
  thumbnailFor,
  folderCoverFor,
  storage,
  allRefused = false,
  videos = null,
  loading = false,
  levels = null,
  onOwnSettings,
  onManageCrew
}: {
  teamId: string;
  slot: RestitchSlot;
  form: RestitchForm;
  onForm: (next: RestitchForm) => void;
  formEditable: boolean;
  pool: RestitchPoolSummary | null;
  poolsEditable: boolean;
  poolClient?: RestitchSourcePoolClient;
  onPoolChange: (slot: RestitchSlot, items: RestitchSourceInput[]) => void;
  thumbnailFor?: (materialId: string) => string | null;
  /** A folder's first picture (see `RestitchSourcePool`). */
  folderCoverFor?: (folderMaterialId: string) => string | null | undefined;
  /** Where the space keeps its files; an R2 space's pool never speaks of Drive. */
  storage?: StorageBackend;
  /** Every picture of the pool is one Soty on this computer could not read. */
  allRefused?: boolean;
  /** The videos the end's pool holds (086); null while unread, or when the backend has no count. */
  videos?: RestitchPoolVideos | null;
  /**
   * The settings are still being read (owner 2026-12-07): the card keeps its name and its place,
   * and shimmers where its switch, its pictures and its length will be — no guess in between.
   */
  loading?: boolean;
  /** The team's, the space's and one's own files (102); null where there are no levels. */
  levels?: RestitchLevels | null;
  /** Takes the lengths and switches into one's own hands; absent when they already are. */
  onOwnSettings?: () => void;
  onManageCrew?: () => void;
}) {
  const { t } = useI18n();
  const enabled = slot === 'start' ? form.startEnabled : form.endEnabled;
  const videoEnd = slot === 'end' && form.endKind === 'video';
  // A video end with no video of its own in the pool falls back to Soty's shared one.
  const builtin = levels
    ? enabled && takenOf(levels.pools, levels.pools[slot], videoEnd).total === 0
    : videoEnd
      ? enabled && videos?.count === 0
      : builtinSlot(enabled, pool);
  const overruled = levels && onOwnSettings ? overruledBy(levels, slot, enabled, videoEnd) : null;

  if (loading)
    return (
      <section
        className={`team-restitch-slot team-restitch-slot-${slot} is-loading`}
        aria-labelledby={`team-restitch-slot-${slot}`}
        aria-busy="true"
      >
        <div className="team-restitch-slot-head">
          <h3 id={`team-restitch-slot-${slot}`}>
            {t(slot === 'start' ? 'teamRestitchPartStart' : 'teamRestitchPartEnd')}
          </h3>
        </div>
        <Skeleton className="team-restitch-slot-skeleton" shape="text" count={2} />
        <Skeleton className="team-restitch-slot-skeleton" shape="tile" />
      </section>
    );

  const own = pool && (
    <RestitchSourcePool
      teamId={teamId}
      slot={slot}
      pool={pool}
      editable={poolsEditable}
      client={poolClient}
      onChange={onPoolChange}
      thumbnailFor={thumbnailFor}
      folderCoverFor={folderCoverFor}
      storage={storage}
      videos={videos}
      videoMode={videoEnd}
      allRefused={allRefused}
      counted={!levels}
      builtin={
        builtin
          ? videoEnd
            ? // Beside the pool's pictures: they are not videos, so Soty's video still stands in.
              { picture: null, label: t('teamRestitchBuiltinVideoName'), alongside: true }
            : {
                picture: BUILTIN_PICTURES[slot],
                label: t('teamRestitchBuiltinName'),
                alongside: Boolean(levels)
              }
          : null
      }
    />
  );
  return (
    <section
      className={`team-restitch-slot team-restitch-slot-${slot}${enabled ? '' : ' is-off'}`}
      aria-labelledby={`team-restitch-slot-${slot}`}
    >
      {/* The name the strip uses, and the same switch it carries. */}
      <div className="team-restitch-slot-head">
        <h3
          id={`team-restitch-slot-${slot}`}
          // A fact about the result, on the name of the part it is about.
          title={slot === 'end' ? t('teamRestitchEndHint') : undefined}
        >
          {t(slot === 'start' ? 'teamRestitchPartStart' : 'teamRestitchPartEnd')}
        </h3>
        {slot === 'start' ? (
          <Switch
            className="feature-switch"
            checked={enabled}
            disabled={!formEditable}
            onChange={next => onForm({ ...form, startEnabled: next })}
            label={t('teamRestitchStartSwitch')}
          />
        ) : (
          // The end's on/off stays on the strip; here only what follows the video is chosen,
          // and choosing never turns the end on by itself.
          <SegmentedControl
            label={t('teamRestitchEndKind')}
            size="sm"
            value={form.endKind}
            disabled={!formEditable}
            onChange={endKind => onForm({ ...form, endKind })}
            options={[
              { value: 'image', label: t('teamRestitchEndKindImage') },
              { value: 'video', label: t('teamRestitchEndKindVideo') }
            ]}
          />
        )}
      </div>
      {overruled && (
        <p className="restitch-overruled" role="status">
          <span>{t(overruled)}</span>
          <Button size="sm" variant="outline" onClick={onOwnSettings}>
            {t('restitchOwnSettings')}
          </Button>
        </p>
      )}
      <Collapse open={enabled}>
        <div className="team-restitch-slot-body">
          {levels ? (
            <>
              <RestitchTakes pools={levels.pools} slot={slot} video={videoEnd} />
              <RestitchLevelGroups
                levels={levels}
                slot={slot}
                video={videoEnd}
                editable={poolsEditable}
                own={own}
                onManage={onManageCrew}
              />
            </>
          ) : (
            own
          )}
          {/* The final picture's length is the strip's own slider; only the start's is here. */}
          {slot === 'start' && <StartLength form={form} onForm={onForm} disabled={!formEditable} />}
        </div>
      </Collapse>
    </section>
  );
}

/** One's own files are here, and the space's settings leave them out: what they say instead. */
function overruledBy(
  { pools }: RestitchLevels,
  slot: RestitchSlot,
  enabled: boolean,
  video: boolean
): TranslationKey | null {
  const mine = pools[slot].groups.find(group => group.level === ownLevel(pools));
  if (!mine || mine.images + mine.videos === 0) return null;
  if (!enabled) return slot === 'start' ? 'restitchSpaceStartOff' : 'restitchSpaceEndOff';
  if (slot === 'start' || countOf(mine, video).all > 0) return null;
  return video ? 'restitchSpaceEndVideo' : 'restitchSpaceEndPicture';
}

/** One frame, or a length in milliseconds — the stitcher's own control, unchanged. */
function StartLength({
  form,
  onForm,
  disabled
}: {
  form: RestitchForm;
  onForm: (next: RestitchForm) => void;
  disabled: boolean;
}) {
  const { t } = useI18n();
  const [text, setText] = useState(String(form.customStartDurationMs));
  useEffect(() => setText(String(form.customStartDurationMs)), [form.customStartDurationMs]);
  const valid = parseMillisecondsInput(text) !== null;
  const custom = form.startDurationMode !== 'one-frame';
  return (
    <div className="field-group team-restitch-length">
      <div className="field-label">
        <span>{t('teamRestitchDurationLabel')}</span>
      </div>
      <div className="start-duration-row">
        <RadioGroup
          className="fit-mode-pictos"
          variant="pictos"
          label={t('startImageDuration')}
          value={custom ? 'custom' : 'one-frame'}
          disabled={disabled}
          onChange={mode => onForm({ ...form, startDurationMode: mode })}
          options={[
            {
              value: 'one-frame',
              label: t('startDurationOneFrame'),
              icon: <ImageIcon size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
            },
            {
              value: 'custom',
              label: t('customDuration'),
              icon: <Timer size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
            }
          ]}
        />
        {custom && (
          <Input
            className="custom-duration-input"
            width="narrow"
            size="sm"
            suffix={t('millisecondsUnit')}
            type="text"
            inputMode="numeric"
            placeholder="100"
            value={text}
            disabled={disabled}
            aria-label={t('customStartDurationInput')}
            invalid={Boolean(text) && !valid}
            onChange={event => {
              setText(event.target.value);
              const ms = parseMillisecondsInput(event.target.value);
              if (ms !== null) onForm({ ...form, customStartDurationMs: ms });
            }}
          />
        )}
      </div>
      <Collapse open={custom && Boolean(text) && !valid}>
        <span className="soty-field-error">{t('invalidCustomStartDuration')}</span>
      </Collapse>
    </div>
  );
}
