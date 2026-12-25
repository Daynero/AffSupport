/**
 * The export of one montage: its button in the bar, the window of it, and what the rest of the
 * app is told of the work.
 *
 * It is a piece of its own because the app tells it how far a video is every second. What hears
 * that is drawn again every second, so the timeline and the panels are not among it.
 */

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useToasts } from '../components/toast';
import { useI18n } from '../i18n';
import { usePublishStudioActivity } from '../studio/activity';
import { ExportPopover, type ExportPopoverProps } from '../studio/export/ExportPopover';
import type { MediaLibrary } from '../studio/montage/types';
import type { OutsideVideos } from '../studio/montage/useOutsideVideos';
import type { MontageHandle } from '../studio/montage/useMontage';
import { useMovieExport, type MovieExportOptions } from './useMovieExport';

export interface InsertsExportProps
  extends
    Omit<MovieExportOptions, 'media' | 'montage'>,
    Pick<ExportPopoverProps, 'disabled' | 'quiet' | 'agent' | 'onPickFolder'> {
  montage: MontageHandle;
  media: MediaLibrary;
  /** Videos from this computer: one is not exported before the space has it. */
  outside: OutsideVideos;
  project: { id: string; tool: string };
  /** What else the project is busy with, in words; told while nothing is being exported. */
  doing: string;
  /** The montage is on screen; leaving it while an export goes on is told once. */
  shown: boolean;
}

export function InsertsExport({
  project,
  doing,
  shown,
  disabled,
  quiet,
  agent,
  onPickFolder,
  outside,
  ...options
}: InsertsExportProps) {
  const { t } = useI18n();
  const { scope, montage, media, voice } = options;
  const made = useMovieExport(options);
  const { docs } = montage;
  const upload = useSyncExternalStore(
    outside.media.subscribe,
    useCallback(() => outside.waits(docs) ?? outside.bringing(), [outside, docs])
  );
  /** Asked for while a video is still on its way: these start by themselves when it is there. */
  const [held, setHeld] = useState<{ variations: readonly number[]; failed: number } | null>(null);
  const { start } = made;
  const waits = outside.waits(docs) !== null;
  useEffect(() => {
    if (!held || waits) return;
    setHeld(null);
    // One that did not get there was told of; a video without it is not what was asked for.
    if (outside.failed() === held.failed) start(held.variations);
  }, [held, waits, outside, start]);
  const model = {
    ...made,
    start: (variations: readonly number[]) =>
      waits ? setHeld({ variations, failed: outside.failed() }) : start(variations)
  };
  const { running, waiting } = model;
  const busy = running !== null || waiting.length > 0;
  // The work label is what keeps this montage mounted when it is left: a variation that waits for
  // its turn is work too, or the gap between two of them would let the montage go.
  const percent = busy ? Math.round(running?.percent ?? 0) : null;
  usePublishStudioActivity(
    scope,
    project.tool,
    project.id,
    percent !== null
      ? t('montageExporting', { percent })
      : upload !== null
        ? t('montageUploading', { percent: upload })
        : doing,
    percent
  );
  const { push } = useToasts();
  const was = useRef(shown);
  useEffect(() => {
    const left = was.current && !shown;
    was.current = shown;
    // Told on the leaving itself, not whenever a variation ends meanwhile.
    if (left && busy) push({ tone: 'info', text: t('montageExportBackground') });
  }, [shown, busy, push, t]);
  return (
    <ExportPopover
      model={model}
      variations={montage.docs.length}
      current={montage.index}
      library={media}
      cover={voice?.id}
      disabled={disabled}
      held={held && { percent: upload ?? 0, cancel: () => setHeld(null) }}
      quiet={quiet}
      agent={agent}
      onPickFolder={onPickFolder}
      shown={shown}
    />
  );
}
