/**
 * The export of one montage: its button in the bar, the window of it, and what the rest of the
 * app is told of the work.
 *
 * It is a piece of its own because the app tells it how far a video is every second. What hears
 * that is drawn again every second, so the timeline and the panels are not among it.
 */

import { useEffect, useRef } from 'react';
import { useToasts } from '../components/toast';
import { useI18n } from '../i18n';
import { usePublishStudioActivity } from '../studio/activity';
import { ExportPopover, type ExportPopoverProps } from '../studio/export/ExportPopover';
import type { MediaLibrary } from '../studio/montage/types';
import type { MontageHandle } from '../studio/montage/useMontage';
import { useMovieExport, type MovieExportOptions } from './useMovieExport';

export interface InsertsExportProps
  extends
    Omit<MovieExportOptions, 'media' | 'montage'>,
    Pick<ExportPopoverProps, 'disabled' | 'quiet' | 'agent' | 'onPickFolder'> {
  montage: MontageHandle;
  media: MediaLibrary;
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
  ...options
}: InsertsExportProps) {
  const { t } = useI18n();
  const { scope, montage, media, voice } = options;
  const model = useMovieExport(options);
  const { running, waiting } = model;
  const busy = running !== null || waiting.length > 0;
  // The work label is what keeps this montage mounted when it is left: a variation that waits for
  // its turn is work too, or the gap between two of them would let the montage go.
  const percent = busy ? Math.round(running?.percent ?? 0) : null;
  usePublishStudioActivity(
    scope,
    project.tool,
    project.id,
    percent === null ? doing : t('montageExporting', { percent }),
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
      quiet={quiet}
      agent={agent}
      onPickFolder={onPickFolder}
      shown={shown}
    />
  );
}
