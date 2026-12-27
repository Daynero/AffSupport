import { StickyNote } from 'lucide-react';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons';
import { useI18n } from '../../i18n';
import { MaterialNoteBlock } from '../materials/MaterialNote';
import { useMaterialNote, useNoteDraft } from '../materials/materialNotes';
import { PaneFold, PaneFoldWait } from './PaneFold';

/**
 * A file's note in its card: the start of it on a line, the whole of it under the line. A file
 * without one has the way to write it, and words left unsaved are never folded away.
 */
export function PaneNote({
  teamId,
  materialId,
  canEdit,
  revision
}: {
  teamId: string;
  materialId: string;
  canEdit: boolean;
  revision?: number;
}) {
  const { t } = useI18n();
  const entry = useMaterialNote(teamId, materialId, { revision });
  const drafted = useNoteDraft(teamId, materialId) !== undefined;
  // A card that takes over from another waits for the note by this name.
  if (entry.state === 'loading' && canEdit)
    return <PaneFoldWait className="team-material-note-pending" />;
  const note = entry.state === 'ready' ? entry.note : null;
  return (
    <PaneFold
      icon={<StickyNote size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />}
      title={t('materialNoteTitle')}
      summary={note}
      folds={Boolean(note)}
      startsOpen={drafted}
    >
      <MaterialNoteBlock
        teamId={teamId}
        materialId={materialId}
        canEdit={canEdit}
        revision={revision}
      />
    </PaneFold>
  );
}
