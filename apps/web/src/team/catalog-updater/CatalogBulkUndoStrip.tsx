import { useCallback, useState } from 'react';
import { X } from 'lucide-react';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons';
import { IconButton } from '../../components/ui/index';
import { useI18n } from '../../i18n';
import { CatalogBulkUndo, type CatalogBulkUndoProps } from './CatalogBulkUndo';
import { leavingStrip } from './leavingStrip';

/** «Saved N catalogs · Undo saved changes» in the manager, after the window that saved them. */
export function CatalogBulkUndoStrip({
  onActivityChange,
  onDismiss,
  onConfirmed,
  ...undo
}: Omit<CatalogBulkUndoProps, 'onStart'> & { onDismiss: () => void }) {
  const { t } = useI18n();
  const [restored, setRestored] = useState(0);
  const [busy, setBusy] = useState(false);
  const report = useCallback<CatalogBulkUndoProps['onActivityChange']>(
    activity => {
      setBusy(activity.pending || activity.uncertain);
      onActivityChange(activity);
    },
    [onActivityChange]
  );
  const left = undo.receipts.length - restored;
  return (
    <footer
      ref={leavingStrip}
      className="team-updater-footer catalog-undo-notice catalog-content-strip"
      role="group"
      aria-label={t('catalogUpdaterBulkUndo')}
    >
      {left > 0 && <span role="status">{t('catalogUpdaterBulkSaved', { count: left })}</span>}
      <CatalogBulkUndo
        {...undo}
        inline
        onStart={() => {}}
        onConfirmed={receipt => {
          setRestored(count => count + 1);
          onConfirmed(receipt);
        }}
        onActivityChange={report}
      />
      <IconButton
        size="sm"
        variant="ghost"
        label={t('catalogContentDismiss')}
        disabled={busy}
        onClick={onDismiss}
      >
        <X size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
      </IconButton>
    </footer>
  );
}
