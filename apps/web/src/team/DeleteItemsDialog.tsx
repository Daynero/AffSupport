import { useId } from 'react';
import { Button, Checkbox, Modal } from '../components/ui';
import { deleteItemsManyTitleKey, useI18n } from '../i18n';
import { useDeleteForever } from './deleteForeverPreference';

/**
 * The question before files or folders of an R2 space are deleted. It always asks; the tick
 * «Видалити назавжди, без кошика» stays where the person left it (`useDeleteForever`), and with it
 * the confirm button is the solid danger one.
 *
 * «Скасувати» stands on the left and «Видалити» on the right, quiet until the tick makes it
 * final, and the focus opens on «Скасувати» (090, FR-011): a key pressed in a hurry keeps the
 * files, and the tick is never the first thing under the keyboard.
 */
export function DeleteItemsDialog({
  teamId,
  names,
  busy = false,
  nested = false,
  onCancel,
  onConfirm
}: {
  teamId: string;
  /** What is being deleted: one name is quoted, several are counted. */
  names: readonly string[];
  busy?: boolean;
  nested?: boolean;
  onCancel: () => void;
  onConfirm: (permanent: boolean) => void;
}) {
  const { t, language } = useI18n();
  const choice = useDeleteForever(teamId);
  const bodyId = useId();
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
            loading={busy}
            onClick={() => onConfirm(choice.checked)}
          >
            {t('deleteItemsConfirm')}
          </Button>
        </>
      }
    >
      <p className="prose" id={bodyId}>
        {t(choice.checked ? 'deleteItemsBodyForever' : 'deleteItemsBody')}
      </p>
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
