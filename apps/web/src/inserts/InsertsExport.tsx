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
import { endStitch, takeStitches, useStitchesAsked } from '../studio/stitch/asks';
import { useMovieExport, type MovieExportOptions } from './useMovieExport';

export interface InsertsExportProps
  extends
    Omit<MovieExportOptions, 'media' | 'montage' | 'onStitchEnd'>,
    Pick<ExportPopoverProps, 'disabled' | 'quiet' | 'agent' | 'stitchAgent' | 'onPickFolder'> {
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
  stitchAgent,
  onPickFolder,
  outside,
  ...options
}: InsertsExportProps) {
  const { t } = useI18n();
  const { scope, montage, media, voice } = options;
  const { id: projectId } = project;
  const made = useMovieExport({
    ...options,
    projectId,
    onStitchEnd: useCallback(({ id }: { id: string }) => endStitch(projectId, id), [projectId])
  });
  // «Stitch» of the home's shelf: this project made the video, so its queue stitches it.
  const asked = useStitchesAsked();
  const { stitch } = made;
  useEffect(() => {
    for (const source of takeStitches(projectId)) stitch(source);
  }, [asked, projectId, stitch]);
  useEffect(() => () => endStitch(projectId), [projectId]);
  const { docs } = montage;
  const upload = useSyncExternalStore(
    outside.media.subscribe,
    useCallback(() => outside.waits(docs) ?? outside.bringing(), [outside, docs])
  );
  /** Asked for while a video is still on its way: these start by themselves when it is there. */
  const [held, setHeld] = useState<readonly number[] | null>(null);
  /** The files they waited for when they were last looked at. */
  const awaited = useRef<readonly string[]>([]);
  const { push } = useToasts();
  const { start } = made;
  const filesFor = useCallback(
    (variations: readonly number[]) =>
      outside.pending(docs.filter((_, index) => variations.includes(index))),
    [docs, outside]
  );
  useEffect(() => {
    if (!held) return;
    // A video without a file that did not get there is not what was asked for.
    const dropped = outside.lost(awaited.current);
    awaited.current = filesFor(held);
    if (!dropped && awaited.current.length) return;
    setHeld(null);
    if (dropped) push({ tone: 'warning', text: t('montageExportDropped') });
    else start(held);
  }, [held, filesFor, outside, start, push, t]);
  const model = {
    ...made,
    start: (variations: readonly number[]) => {
      awaited.current = filesFor(variations);
      if (awaited.current.length) setHeld(variations);
      else start(variations);
    }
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
      : // An export that waits is work until it has started, or the montage would be let go of.
        upload !== null || held
        ? t('montageUploading', { percent: upload ?? 99 })
        : // Closed now, the montage would lose the place these are to stand in.
          outside.cutting
          ? t('teamTrimQueueTitle')
          : doing,
    percent
  );
  const was = useRef(shown);
  useEffect(() => {
    const left = was.current && !shown;
    was.current = shown;
    // Told on the leaving itself, not whenever a variation ends meanwhile.
    if (left && busy) push({ tone: 'info', text: t('montageExportBackground') });
  }, [shown, busy, push, t]);
  return (
    <ExportPopover
      teamId={options.teamId}
      model={model}
      variations={montage.docs.length}
      current={montage.index}
      library={media}
      cover={voice?.id}
      disabled={disabled}
      held={held && { percent: upload ?? 0, cancel: () => setHeld(null) }}
      quiet={quiet}
      agent={agent}
      stitchAgent={stitchAgent}
      onPickFolder={onPickFolder}
      shown={shown}
    />
  );
}
