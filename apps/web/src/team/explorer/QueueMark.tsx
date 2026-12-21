import { AudioLines, Clock } from 'lucide-react';
import { ICON_STROKE } from '../../components/icons';
import { useI18n } from '../../i18n';
import { useAgentQueueMark } from '../processing/AgentQueueProvider';
import { useRowWorking } from './workingRows';

/**
 * A file's quiet mark while the space's queue holds it (owner, 2026-12-05): «Queued» while it
 * waits, «Transcribing» or «Working» while it runs. Nothing when the queue has it not — the
 * corner panel is where the queue itself is read.
 */
export function QueueMark({ id }: { id: string }) {
  const { t } = useI18n();
  const queued = useAgentQueueMark(id);
  const working = useRowWorking(id);
  const mark = queued ?? (working ? { tool: 'download' as const, running: true } : null);
  if (!mark) return null;
  const Icon = mark.running ? AudioLines : Clock;
  const label = mark.running
    ? t(mark.tool === 'transcription' ? 'teamTranscriptInProgress' : 'teamQueueMarkRunning')
    : t('teamQueueMarkQueued');
  return (
    <span className={`team-explorer-queue-mark${mark.running ? ' is-running' : ''}`}>
      <Icon size={14} strokeWidth={ICON_STROKE} aria-hidden="true" />
      {label}
    </span>
  );
}
