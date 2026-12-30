/**
 * One end's files by levels (102): one's own first, as they were always kept, then what is shared
 * with the reader. Shared files are looked at and switched off for oneself, never removed; a level
 * that is not taken folds and says so.
 */

import '../../../styles/restitch-levels.lazy.css';
import { useState, type ReactNode } from 'react';
import { ChevronDown, Image, Video } from 'lucide-react';
import type { RestitchSlot } from '@video-compressor/shared';
import type {
  RestitchPoolFile,
  RestitchPoolGroup,
  RestitchPoolMode
} from '../../../api/team-restitch-pools';
import { ICON_STROKE } from '../../../components/icons';
import {
  Badge,
  Button,
  Collapse,
  FadeImage,
  IconButton,
  SegmentedControl,
  Skeleton
} from '../../../components/ui/index';
import { formatDuration } from '../../../format';
import { useI18n } from '../../../i18n';
import { useNarrow } from '../../../landing-editor/useNarrow';
import { LEVEL_COLORS, LEVEL_KEYS } from '../../restitch/RestitchTakes';
import { countOf, ownLevel } from '../../restitch/restitchPools';
import { RestitchFileViewer } from './RestitchFileViewer';
import type { RestitchLevels } from './useRestitchLevels';

/** «45:00», with the hours only when there are any. */
const clock = (ms: number) => formatDuration(ms / 1000).replace(/^00:/, '');

/** Two rows on a wide panel, one on a phone; the rest is behind «Показати всі». */
const SHOWN = 12;
const SHOWN_NARROW = 3;

export function RestitchLevelGroups({
  levels,
  slot,
  video,
  editable,
  own,
  onManage
}: {
  levels: RestitchLevels;
  slot: RestitchSlot;
  /** The end is a video: the levels are counted and shown in videos. */
  video: boolean;
  editable: boolean;
  /** One's own files, with the ways to add and remove them. */
  own: ReactNode;
  /** To where the team's files are kept, for whoever keeps them. */
  onManage?: () => void;
}) {
  const { pools } = levels;
  const mine = ownLevel(pools);
  const part = pools[slot];
  if (part.groups.length < 2) return <>{own}</>;
  return (
    <div className="restitch-levels">
      {part.groups.map(group =>
        group.level === mine ? (
          <OwnLevel
            key={group.level}
            group={group}
            video={video}
            mode={part.mode}
            choose={part.canChoose ? mode => levels.choose(slot, mode) : null}
            editable={editable}
          >
            {own}
          </OwnLevel>
        ) : (
          <SharedLevel
            key={group.level}
            levels={levels}
            slot={slot}
            group={group}
            video={video}
            taken={part.mode !== 'own' || !part.canChoose}
            onManage={group.level === 'crew' ? onManage : undefined}
          />
        )
      )}
    </div>
  );
}

function LevelHead({
  group,
  count,
  children
}: {
  group: RestitchPoolGroup;
  count: ReactNode;
  children?: ReactNode;
}) {
  const { t } = useI18n();
  return (
    <div className="restitch-level-head">
      <Badge color={LEVEL_COLORS[group.level]} variant="soft">
        {t(LEVEL_KEYS[group.level])}
      </Badge>
      <span className="restitch-level-count">{count}</span>
      {children}
    </div>
  );
}

function OwnLevel({
  group,
  video,
  mode,
  choose,
  editable,
  children
}: {
  group: RestitchPoolGroup;
  video: boolean;
  mode: RestitchPoolMode;
  choose: ((mode: RestitchPoolMode) => void) | null;
  editable: boolean;
  children: ReactNode;
}) {
  const { t } = useI18n();
  const narrow = useNarrow();
  const { all } = countOf(group, video);
  const idle = all > 0 && mode === 'shared';
  return (
    <section
      className="restitch-level"
      data-idle={idle || undefined}
      aria-label={t(LEVEL_KEYS[group.level])}
    >
      <LevelHead group={group} count={idle ? t('restitchLevelIdle') : all > 0 ? all : null}>
        {choose && (
          <SegmentedControl
            className="restitch-level-mode"
            label={t('restitchModeLabel')}
            size="sm"
            value={mode}
            disabled={!editable}
            onChange={choose}
            options={[
              { value: 'own', label: t(narrow ? 'restitchModeOwnShort' : 'restitchModeOwn') },
              { value: 'both', label: t(narrow ? 'restitchModeBothShort' : 'restitchModeBoth') },
              {
                value: 'shared',
                label: t(narrow ? 'restitchModeSharedShort' : 'restitchModeShared')
              }
            ]}
          />
        )}
      </LevelHead>
      <Collapse open={!idle}>{children}</Collapse>
    </section>
  );
}

function SharedLevel({
  levels,
  slot,
  group,
  video,
  taken,
  onManage
}: {
  levels: RestitchLevels;
  slot: RestitchSlot;
  group: RestitchPoolGroup;
  video: boolean;
  /** Whether the choice beside one's own lets the shared in at all. */
  taken: boolean;
  onManage?: () => void;
}) {
  const { t } = useI18n();
  const narrow = useNarrow();
  const { all, on, taken: drawn } = countOf(group, video);
  // Every file switched off is the reader's doing, and is undone here: the level stays open.
  const idle = !taken || (on > 0 && drawn === 0);
  const [opened, setOpened] = useState<boolean | null>(null);
  const open = opened ?? !idle;
  const [whole, setWhole] = useState(false);
  const [at, setAt] = useState<string | null>(null);
  const read = levels.sharedFiles(slot, group.level);
  const files = read?.files.filter(file => (file.kind === 'video') === video) ?? [];
  const limit = narrow ? SHOWN_NARROW : SHOWN;
  const shown = whole ? files : files.slice(0, limit);
  const name = t(LEVEL_KEYS[group.level]);
  return (
    <section className="restitch-level" data-idle={idle || undefined} aria-label={name}>
      <LevelHead
        group={group}
        count={
          all === 0
            ? t('restitchLevelNone')
            : idle
              ? t('restitchLevelIdle')
              : t(narrow ? 'restitchLevelOnShort' : 'restitchLevelOn', {
                  on: switchedOn(read?.files, files, on),
                  all
                })
        }
      >
        {onManage && (
          <Button className="restitch-level-manage" size="sm" variant="ghost" onClick={onManage}>
            {t('restitchLevelManage')}
          </Button>
        )}
        {all > 0 && (
          <IconButton
            className="restitch-level-fold"
            size="sm"
            variant="ghost"
            title=""
            label={t(open ? 'restitchLevelFold' : 'restitchLevelUnfold', { name })}
            aria-expanded={open}
            onClick={() => setOpened(!open)}
          >
            <ChevronDown strokeWidth={ICON_STROKE} aria-hidden="true" />
          </IconButton>
        )}
      </LevelHead>
      {all > 0 && (
        <Collapse open={open}>
          {read ? (
            <ul className="restitch-level-files">
              {shown.map(file => (
                <SharedFile
                  key={file.id}
                  file={file}
                  picture={levels.tile(file)}
                  onOpen={() => setAt(file.id)}
                  onSwitch={off => levels.switchFile(file, off)}
                />
              ))}
            </ul>
          ) : (
            <Skeleton shape="tile" label={t('loading')} />
          )}
          {!whole && files.length > limit && (
            <Button
              className="restitch-level-more"
              size="sm"
              variant="ghost"
              onClick={() => setWhole(true)}
            >
              {t('restitchLevelShowAll', { count: files.length })}
            </Button>
          )}
        </Collapse>
      )}
      {at !== null && (
        <RestitchFileViewer
          files={files}
          at={at}
          tile={levels.tile}
          url={levels.url}
          onAt={setAt}
          onSwitch={levels.switchFile}
          onClose={() => setAt(null)}
        />
      )}
    </section>
  );
}

/** What is on by the files themselves while all of them are here: a press is seen at once. */
const switchedOn = (
  read: readonly RestitchPoolFile[] | undefined,
  files: readonly RestitchPoolFile[],
  counted: number
) => (read && read.length < 1000 ? files.filter(file => !file.off).length : counted);

function SharedFile({
  file,
  picture,
  onOpen,
  onSwitch
}: {
  file: RestitchPoolFile;
  picture: string | null;
  onOpen: () => void;
  onSwitch: (off: boolean) => void;
}) {
  const { t } = useI18n();
  const Glyph = file.kind === 'video' ? Video : Image;
  return (
    <li className="restitch-file" data-off={file.off || undefined}>
      <button
        type="button"
        className="restitch-file-open"
        aria-label={t('restitchFileOpen', { name: file.name })}
        title={file.name}
        onClick={onOpen}
      >
        {picture ? (
          <FadeImage src={picture} alt="" />
        ) : (
          <Glyph size={20} strokeWidth={ICON_STROKE} aria-hidden="true" />
        )}
        {file.durationMs && file.kind === 'video' ? (
          <span className="restitch-file-length">{clock(file.durationMs)}</span>
        ) : null}
      </button>
      {/* The press reaches a finger's width around the drawn switch. */}
      <button
        type="button"
        role="switch"
        className="restitch-file-switch"
        aria-checked={!file.off}
        aria-label={t('restitchFileSwitch', { name: file.name })}
        onClick={() => onSwitch(!file.off)}
      >
        <span className="restitch-file-track" aria-hidden="true">
          <span className="restitch-file-knob" />
        </span>
      </button>
    </li>
  );
}
