import { useEffect, useRef, useState, type RefObject } from 'react';
import { PencilLine, Plus } from 'lucide-react';
import { MATERIAL_NOTE_MAX } from '@video-compressor/shared';
import { Alert, Button, IconButton, Modal, Popover, Textarea } from '../../components/ui/index';
import { ICON_STROKE } from '../../components/icons';
import { useToasts } from '../../components/toast';
import { useI18n } from '../../i18n';
import { teamErrorMessageFor } from '../errors';
import {
  NOTE_CHANGED,
  hasOtherEditor,
  keepNoteDraft,
  noteDraft,
  sameNote,
  saveMaterialNote,
  useMaterialNote,
  useNoteDraft,
  type MaterialNoteClient
} from './materialNotes';

/**
 * A note on a file (024): a few words a person leaves for the next one — what the video was made
 * for, which account it ran on, what to fix before it goes out again.
 *
 * It is Soty's, not Drive's: nothing is written to the file, so its version does not move and a
 * download carries no trace of it. The card shows it where the file is described; editing happens
 * in place, the way a comment is edited in Linear, and the same editor opens from any menu.
 */

/** Past this many characters the card shows the start and a "Show all". */
const FOLDED_AT = 280;

export function MaterialNoteEditor({
  teamId,
  materialId,
  initial,
  client,
  onDone
}: {
  teamId: string;
  materialId: string;
  initial: string;
  client?: MaterialNoteClient;
  onDone: () => void;
}) {
  const { t } = useI18n();
  const { push } = useToasts();
  const field = useRef<HTMLTextAreaElement>(null);
  // Left unsaved before: the words are back in the field, which then does not take the focus
  // from the list the file was chosen in.
  const [restored] = useState(() => noteDraft(teamId, materialId));
  const [busy, setBusy] = useState(false);
  // Somebody else wrote the note meanwhile: neither text goes over the other unasked. Where
  // nothing is typed here, or it says the same, the newer note is simply taken.
  const held = useNoteDraft(teamId, materialId);
  const { text: draft, over } =
    held &&
    (sameNote(initial, held.over) ||
      !(sameNote(held.text, held.over) || sameNote(held.text, initial)))
      ? held
      : { text: initial, over: initial };
  const conflict = !busy && !sameNote(initial, over);
  const tooLong = draft.trim().length > MATERIAL_NOTE_MAX;
  const unchanged = sameNote(draft, initial);

  useEffect(() => {
    const node = field.current;
    if (!node || restored !== undefined) return;
    node.focus();
    node.setSelectionRange(node.value.length, node.value.length);
  }, [restored]);

  const shown = useRef(true);
  useEffect(() => {
    shown.current = true;
    return () => {
      shown.current = false;
    };
  }, []);
  /** Saved or given up: these words are not held any more, and only their own editor is closed.
      What was typed since is still held. */
  const finish = () => {
    if (sameNote(noteDraft(teamId, materialId)?.text ?? null, draft))
      keepNoteDraft(teamId, materialId, null);
    if (shown.current) onDone();
  };
  /** Open in another editor too, the words stay there: only this one is closed. */
  const cancel = () => (!conflict && hasOtherEditor(teamId, materialId) ? onDone() : finish());

  const save = async (over: string) => {
    if (busy || tooLong) return;
    if (unchanged) {
      finish();
      return;
    }
    setBusy(true);
    try {
      const saved = await saveMaterialNote(teamId, materialId, draft, client, over);
      push({ tone: 'success', text: t(saved ? 'materialNoteSaved' : 'materialNoteRemoved') });
      finish();
    } catch (cause) {
      // Still open here, the two notes are shown side by side instead.
      if (cause !== NOTE_CHANGED || !shown.current)
        push({ tone: 'error', text: teamErrorMessageFor(cause, t) });
      setBusy(false);
    }
  };

  return (
    <form
      className="team-material-note-editor"
      onSubmit={event => {
        event.preventDefault();
        // «Keep mine»: over the note that is shown beside it.
        if (conflict) keepNoteDraft(teamId, materialId, { text: draft, over: initial });
        void save(conflict ? initial : over);
      }}
    >
      <Textarea
        ref={field}
        size="sm"
        rows={4}
        value={draft}
        invalid={tooLong}
        disabled={busy}
        aria-label={t('materialNoteTitle')}
        placeholder={t('materialNotePlaceholder')}
        onChange={event => {
          const text = event.target.value;
          const nothing = text === initial || (conflict && sameNote(text, over));
          keepNoteDraft(teamId, materialId, nothing ? null : { text, over });
        }}
        onKeyDown={event => {
          if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
            event.preventDefault();
            if (!conflict) void save(over);
          }
          if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            cancel();
          }
        }}
      />
      {conflict && (
        <Alert color="warning" live="alert" title={t('materialNoteConflict')}>
          {initial || t('materialNoteRemoved')}
        </Alert>
      )}
      <div className="team-material-note-editor-bar">
        <span className={tooLong ? 'team-material-note-count is-over' : 'team-material-note-count'}>
          {draft.trim().length > MATERIAL_NOTE_MAX * 0.8
            ? `${draft.trim().length} / ${MATERIAL_NOTE_MAX}`
            : t('materialNoteSaveHint')}
        </span>
        <Button
          type="button"
          size="sm"
          color="neutral"
          variant="ghost"
          disabled={busy}
          onClick={cancel}
        >
          {t(conflict ? 'teamTaskConflictTakeNewer' : 'teamCancel')}
        </Button>
        <Button
          // Two buttons, not one renamed: a press meant for «Save» must not answer the question.
          key={conflict ? 'mine' : 'save'}
          type="submit"
          size="sm"
          color="primary"
          variant="solid"
          loading={busy}
          disabled={tooLong}
        >
          {t(conflict ? 'teamTaskConflictKeepMine' : 'materialNoteSave')}
        </Button>
      </div>
    </form>
  );
}

function NoteText({ note }: { note: string }) {
  const { t } = useI18n();
  const [whole, setWhole] = useState(false);
  const folds = note.length > FOLDED_AT;
  return (
    <>
      <p className="team-material-note-text">
        {folds && !whole ? `${note.slice(0, FOLDED_AT).trimEnd()}…` : note}
      </p>
      {folds && (
        <Button
          color="neutral"
          variant="link"
          size="xs"
          className="team-material-note-more"
          onClick={() => setWhole(current => !current)}
        >
          {t(whole ? 'materialNoteShowLess' : 'materialNoteShowAll')}
        </Button>
      )}
    </>
  );
}

/** The note in a file's details card: read at a glance, edited in place. */
export function MaterialNoteBlock({
  teamId,
  materialId,
  canEdit,
  revision,
  client
}: {
  teamId: string;
  materialId: string;
  canEdit: boolean;
  revision?: number;
  client?: MaterialNoteClient;
}) {
  const { t } = useI18n();
  const entry = useMaterialNote(teamId, materialId, { revision, client });
  const [editing, setEditing] = useState(() => noteDraft(teamId, materialId) !== undefined);
  // Another file in the same card: its own note, or the words left unsaved in it.
  const [shownId, setShownId] = useState(materialId);
  if (shownId !== materialId) {
    setShownId(materialId);
    setEditing(noteDraft(teamId, materialId) !== undefined);
  }

  // Being read: nothing to show yet, but a card that is replacing another waits for this (058),
  // so that the note's row does not drop out and come back.
  if (entry.state === 'loading')
    return <span className="team-material-note-pending" aria-busy="true" hidden />;
  if (entry.state !== 'ready') return null;
  const note = entry.note;

  if (editing && canEdit) {
    return (
      <section className="team-material-note is-editing" aria-label={t('materialNoteTitle')}>
        <MaterialNoteEditor
          key={materialId}
          teamId={teamId}
          materialId={materialId}
          initial={note ?? ''}
          client={client}
          onDone={() => setEditing(false)}
        />
      </section>
    );
  }

  if (!note) {
    if (!canEdit) return null;
    return (
      <Button
        type="button"
        size="sm"
        color="neutral"
        variant="ghost"
        className="team-material-note-add"
        onClick={() => setEditing(true)}
      >
        <Plus size={16} strokeWidth={ICON_STROKE} aria-hidden="true" />
        {t('materialNoteAdd')}
      </Button>
    );
  }

  return (
    <section className="team-material-note" aria-label={t('materialNoteTitle')}>
      <header className="team-material-note-head">
        <span>{t('materialNoteTitle')}</span>
        {canEdit && (
          <IconButton
            size="xs"
            variant="ghost"
            label={t('materialNoteEdit')}
            onClick={() => setEditing(true)}
          >
            <PencilLine aria-hidden="true" />
          </IconButton>
        )}
      </header>
      <NoteText key={note} note={note} />
    </section>
  );
}

/** The same note, opened from a menu: a row, a search result, a task's attachment. */
export function MaterialNoteDialog({
  teamId,
  materialId,
  name,
  canEdit,
  client,
  onClose
}: {
  teamId: string;
  materialId: string;
  name: string;
  canEdit: boolean;
  client?: MaterialNoteClient;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const entry = useMaterialNote(teamId, materialId, { client });

  return (
    <Modal nested size="sm" title={t('materialNoteDialogTitle', { name })} onClose={onClose}>
      <div className="team-material-note-dialog">
        {entry.state === 'loading' && (
          <p className="team-material-note-quiet">{t('teamPreviewLoading')}</p>
        )}
        {entry.state === 'failed' && <p className="soty-field-error">{t('materialNoteFailed')}</p>}
        {entry.state === 'ready' &&
          (canEdit ? (
            <MaterialNoteEditor
              teamId={teamId}
              materialId={materialId}
              initial={entry.note ?? ''}
              client={client}
              onDone={onClose}
            />
          ) : entry.note ? (
            <NoteText note={entry.note} />
          ) : (
            <p className="team-material-note-quiet">{t('materialNoteEmpty')}</p>
          ))}
      </div>
    </Modal>
  );
}

/**
 * The note from a row's menu, on the row (090, FR-033): a dialog in the middle of the window
 * covered the very file the note is about. The editor is the same one; Escape and a press
 * outside close it, and a reader who may not edit gets the text, or its absence, in the same place.
 */
export function MaterialNotePopover({
  teamId,
  materialId,
  canEdit,
  anchor,
  client,
  onClose
}: {
  teamId: string;
  materialId: string;
  canEdit: boolean;
  anchor: RefObject<HTMLElement | null>;
  client?: MaterialNoteClient;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const entry = useMaterialNote(teamId, materialId, { client });
  return (
    <Popover
      open
      onClose={onClose}
      anchor={anchor}
      placement="bottom-start"
      label={t('materialNoteTitle')}
      className="team-material-note-popover team-row-popover"
    >
      <div className="team-material-note-dialog">
        {entry.state === 'loading' && (
          <p className="team-material-note-quiet">{t('teamPreviewLoading')}</p>
        )}
        {entry.state === 'failed' && <p className="soty-field-error">{t('materialNoteFailed')}</p>}
        {entry.state === 'ready' &&
          (canEdit ? (
            <MaterialNoteEditor
              teamId={teamId}
              materialId={materialId}
              initial={entry.note ?? ''}
              client={client}
              onDone={onClose}
            />
          ) : entry.note ? (
            <NoteText note={entry.note} />
          ) : (
            <p className="team-material-note-quiet">{t('materialNoteEmpty')}</p>
          ))}
      </div>
    </Popover>
  );
}
