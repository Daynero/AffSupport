import { Progress } from '../../components/ui/index';
import { useI18n, type TranslationKey } from '../../i18n';
import { KindIcon } from './KindIcon';
import type { PendingView } from './pendingUploadState';

const STATE_WORDS: Record<PendingView['state'], TranslationKey> = {
  queued: 'teamExplorerPendingQueued',
  preparing: 'teamExplorerPendingPreparing',
  sending: 'teamExplorerPendingSending'
};

/**
 * Files on their way into the open folder (090, FR-024): a row each, with the kind's glyph, the
 * name, the state in a word and a bar. They stand from the moment the files are chosen, so a
 * folder being filled is never "empty" and never an unexplained wait.
 */
export function PendingUploads({ items }: { items: readonly PendingView[] }) {
  const { t } = useI18n();
  if (items.length === 0) return null;
  return (
    <ul className="team-explorer-pending" role="list" aria-live="polite">
      {items.map(item => (
        <li key={item.id} className="team-explorer-pending-row" data-state={item.state}>
          <KindIcon kind={item.kind} className="team-explorer-pending-icon" />
          <span className="team-explorer-pending-name">{item.name}</span>
          <span className="team-explorer-pending-state">{t(STATE_WORDS[item.state])}</span>
          <Progress
            size="sm"
            className="team-explorer-pending-bar"
            label={item.name}
            value={item.state === 'queued' ? 0 : item.progress}
            valueText={t(STATE_WORDS[item.state])}
          />
        </li>
      ))}
    </ul>
  );
}
