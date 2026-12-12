import { ConfirmDialog } from '../components/ui';
import { useI18n } from '../i18n';
import { useDeleteForever } from './deleteForeverPreference';

/**
 * The question before files or folders of an R2 space are deleted. It always asks; the tick
 * «Видалити назавжди, без кошика» stays where the person left it (`useDeleteForever`), and with it
 * the confirm button is the solid danger one.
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
  const { t } = useI18n();
  const choice = useDeleteForever(teamId);
  return (
    <ConfirmDialog
      nested={nested}
      busy={busy}
      title={
        names.length === 1
          ? t('deleteItemsTitle', { name: names[0] ?? '' })
          : t('deleteItemsManyTitle', { count: names.length })
      }
      body={t(choice.checked ? 'deleteItemsBodyForever' : 'deleteItemsBody')}
      confirmLabel={t('deleteItemsConfirm')}
      cancelLabel={t('teamCancel')}
      onCancel={onCancel}
      onConfirm={() => onConfirm(choice.checked)}
      forever={
        choice.available
          ? {
              label: t('deleteForeverCheckbox'),
              checked: choice.checked,
              onChange: choice.setChecked
            }
          : undefined
      }
    />
  );
}
