import { Modal } from '../../components/ui/index';
import { useI18n } from '../../i18n';
import { navigateTo } from '../../lib/navigation';
import { StorageMeterPanel } from './StorageMeterPanel';
import { storageItemRoute } from './storageItemRoute';
import { storageScopeLabels, useSpaceStorage } from './useSpaceStorage';

export { storageItemRoute };

/**
 * 057 T057: the memory panel of an R2 space over the page, at the address the space's state
 * already uses for its storage detail (`storage=1`) — so a warning anywhere can send a person
 * here, and a reload in the middle keeps it open.
 */
export function SpaceStorageDialog({
  teamId,
  open,
  onClose,
  canDelete
}: {
  teamId: string;
  open: boolean;
  onClose: () => void;
  canDelete: boolean;
}) {
  const { t } = useI18n();
  // The same read as the panel's own: one request for both.
  const { summary } = useSpaceStorage(teamId, { enabled: open });
  if (!open) return null;
  return (
    <Modal
      open
      onClose={onClose}
      title={t(storageScopeLabels(summary).title)}
      size="lg"
      className="space-storage-dialog"
    >
      <StorageMeterPanel
        teamId={teamId}
        canDelete={canDelete}
        onOpenItem={item => navigateTo(storageItemRoute(teamId, item))}
      />
    </Modal>
  );
}
