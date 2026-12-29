import { useId } from 'react';
import { Button, Checkbox, Collapse, Modal } from '../components/ui';
import { deleteItemsManyTitleKey, useI18n } from '../i18n';
import { useDeleteForever } from './deleteForeverPreference';
import { useGivenInserts } from './inserts/givenStore';
import {
  leavingSentence,
  standingSentence,
  toldBy,
  useDeletionEffect,
  usePressAfterNames,
  type DeletionTold
} from './deletionEffect';

/**
 * The question before files, folders or catalogs of an R2 space are deleted — the one window
 * every surface asks it in. It always asks; the tick «Видалити назавжди, без кошика» stays where
 * the person left it (`useDeleteForever`), and with it the confirm button is the solid danger one.
 *
 * It names the catalogs that go along (20270221110000), and for good the ones that keep the file
 * in the trash. A delete for good waits for those names, up to five seconds, because only what
 * was shown is erased; a plain delete pressed before them holds the press for two.
 *
 * «Скасувати» stands on the left and «Видалити» on the right, quiet until the tick makes it
 * final, and the focus opens on «Скасувати» (090, FR-011): a key pressed in a hurry keeps the
 * files, and the tick is never the first thing under the keyboard.
 */
export function DeleteItemsDialog({
  teamId,
  ids,
  names,
  folder = false,
  busy = false,
  nested = false,
  onCancel,
  onConfirm
}: {
  teamId: string;
  /** The chosen files, folders and catalogs. */
  ids: readonly string[];
  /** What is being deleted: one name is quoted, several are counted. */
  names: readonly string[];
  /** A folder is among them, so one kept file is not the whole of it. */
  folder?: boolean;
  busy?: boolean;
  nested?: boolean;
  onCancel: () => void;
  onConfirm: (permanent: boolean, told: DeletionTold) => void;
}) {
  const { t, language } = useI18n();
  const choice = useDeleteForever(teamId);
  const { effect, pending } = useDeletionEffect(teamId, ids);
  const bodyId = useId();
  // The clips the Studio loses with a folder that is given as inserts (100).
  const given = useGivenInserts(folder ? teamId : null);
  const clips = (given?.sources ?? [])
    .filter(source => source.teamId === teamId)
    .flatMap(source => source.roots)
    .filter(root => given?.folders.includes(root.id))
    .flatMap(root => {
      if (ids.includes(root.id)) return root.groups;
      // A folder inside: it goes with every folder under it.
      const gone = root.groups.filter(group => ids.includes(group.id));
      return root.groups.filter(({ path }) =>
        gone.some(folder => folder.path.every((name, depth) => path[depth] === name))
      );
    })
    .reduce((sum, group) => sum + group.clips, 0);
  const along = leavingSentence(t, effect, ids, choice.checked);
  const standing = choice.checked ? standingSentence(t, effect?.standing ?? []) : '';
  // With one file that stays, «it cannot be restored» would be untrue.
  const warns = !(standing && names.length === 1 && !folder);
  // A delete for good does not take a press before the names; a plain one holds it briefly.
  const waiting = choice.checked && pending;
  const press = usePressAfterNames({
    choice: `${ids.join('\n')}\n${choice.checked}`,
    pending,
    along,
    run: () => onConfirm(choice.checked, toldBy(effect, ids))
  });
  return (
    <Modal
      nested={nested}
      busy={busy}
      size="sm"
      onClose={onCancel}
      title={
        names.length === 1
          ? t('deleteItemsTitle', { name: names[0] ?? '' })
          : t(deleteItemsManyTitleKey(language, names.length), { count: names.length })
      }
      describedBy={bodyId}
      initialFocus=".ui-confirm-cancel"
      footer={
        <>
          <Button
            className="ui-confirm-cancel"
            color="neutral"
            variant="outline"
            disabled={busy}
            onClick={onCancel}
          >
            {t('teamCancel')}
          </Button>
          <Button
            color="error"
            variant={choice.checked ? 'solid' : 'soft'}
            loading={busy || waiting || press.waiting}
            onClick={press.press}
          >
            {t('deleteItemsConfirm')}
          </Button>
        </>
      }
    >
      <div id={bodyId} aria-live="polite">
        <Collapse open={Boolean(along)}>
          <p className="prose">{along}</p>
        </Collapse>
        <Collapse open={warns}>
          <p className="prose">
            {t(choice.checked ? 'deleteItemsBodyForever' : 'deleteItemsBody')}
          </p>
        </Collapse>
        <Collapse open={clips > 0}>
          {clips > 0 && <p className="prose">{t('teamInsertsDeleting', { count: clips })}</p>}
        </Collapse>
        <Collapse open={Boolean(standing)}>
          <p className="prose">{standing}</p>
        </Collapse>
      </div>
      {choice.available && (
        <Checkbox
          label={t('deleteForeverCheckbox')}
          checked={choice.checked}
          disabled={busy}
          onChange={choice.setChecked}
        />
      )}
    </Modal>
  );
}
