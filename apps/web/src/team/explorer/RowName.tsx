import { useEffect, useRef, type ReactNode } from 'react';
import type { TeamMaterialRow } from '@video-compressor/shared';
import { Input } from '../../components/ui/index';
import { useI18n } from '../../i18n';
import { teamErrorMessageFor } from '../errors';
import { useMaterialActions } from '../catalog/useMaterialActions';
import { selectBaseName, useRenameDraft } from '../materials/useRenameDraft';
import { materialRefOf } from './rowMaterialRef';
import { useExplorer } from './ExplorerProvider';
import { stopInlineRename, useIsRenaming } from './inlineRename';
import type { RowActionsProps } from './RowActions';

/**
 * A row's or tile's name — or, while it is being renamed, the field that edits it in place
 * (090, FR-033), as Finder and Drive do. `children` is the name as the caller draws it.
 *
 * Enter saves; Escape and losing focus cancel — a blur never saves silently. An empty or
 * unchanged name just closes. While the save runs the field is locked; a refusal leaves it open
 * with its message beneath. The rules are the dialog's: `useRenameDraft` serves both.
 */
export function RowName({
  row,
  actions,
  children
}: {
  row: TeamMaterialRow;
  actions?: RowActionsProps;
  children: ReactNode;
}) {
  const renaming = useIsRenaming(row.id);
  if (!renaming || !actions) return <>{children}</>;
  return <RenameField row={row} actions={actions} />;
}

function RenameField({ row, actions }: { row: TeamMaterialRow; actions: RowActionsProps }) {
  const { t } = useI18n();
  const { currentFolderId } = useExplorer();
  const material = materialRefOf(row, currentFolderId);
  const input = useRef<HTMLInputElement>(null);
  const saving = useRef(false);
  const mine = useMaterialActions({
    teamId: actions.teamId,
    material,
    client: actions.actionsClient,
    storageKind: actions.storageKind,
    destinationFolderId: currentFolderId,
    onChanged: actions.onChanged
  });
  saving.current = mine.busy;

  /** Close, and give the keys back to the list the row is in. */
  const finish = () => {
    const list = input.current?.closest<HTMLElement>('.team-explorer-content-keys');
    stopInlineRename(row.id);
    window.setTimeout(() => list?.focus({ preventScroll: true }), 0);
  };
  const draft = useRenameDraft({ material, rename: mine.rename, onDone: finish });
  const failed = mine.errorCode && !draft.clash ? mine.errorCode : null;

  // A field that goes away with its row (a folder change, a refresh) is not left "open" in the
  // store. Checked a tick later: a development double mount unmounts and mounts it at once.
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      window.setTimeout(() => {
        if (!mounted.current) stopInlineRename(row.id);
      }, 0);
    };
  }, [row.id]);

  // Focused on opening, and again when a refused save unlocks the field.
  useEffect(() => {
    if (!mine.busy) input.current?.focus({ preventScroll: true });
  }, [mine.busy]);

  return (
    <span
      className="team-explorer-rename"
      // The row beneath selects, opens and drags on presses; none of those is meant here.
      onClick={event => event.stopPropagation()}
      onDoubleClick={event => event.stopPropagation()}
      onMouseDown={event => event.stopPropagation()}
      onPointerDown={event => event.stopPropagation()}
      onDragStart={event => {
        event.preventDefault();
        event.stopPropagation();
      }}
      // The list's keys (Space, arrows, Delete, ⌘A) are the field's own while it is open.
      onKeyDown={event => {
        event.stopPropagation();
        if (event.key === 'Escape') {
          event.preventDefault();
          if (!saving.current) finish();
        }
      }}
    >
      <form
        onSubmit={event => {
          event.preventDefault();
          if (!saving.current) void draft.submit();
        }}
      >
        <Input
          ref={input}
          size="sm"
          aria-label={t('teamFileNewName')}
          invalid={draft.clash || Boolean(failed)}
          value={draft.value}
          disabled={mine.busy}
          onFocus={selectBaseName}
          onChange={event => draft.setValue(event.target.value)}
          // Leaving the field keeps what was typed, as a file manager does: a name that is a
          // change is saved, the same name just closes. One that cannot be saved (a clash, a
          // refusal) brings the caret back, so the reason under the field is not left behind.
          onBlur={() => {
            if (saving.current) return;
            void draft.submit().then(done => {
              if (!done) input.current?.focus({ preventScroll: true });
            });
          }}
        />
      </form>
      {(draft.clash || failed) && (
        <span className="soty-field-error team-explorer-rename-error" role="alert">
          {draft.clash ? t('teamExplorerFolderExists') : teamErrorMessageFor({ code: failed }, t)}
        </span>
      )}
    </span>
  );
}
