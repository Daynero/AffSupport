/**
 * The catalog manager as a chunk of its own (091).
 *
 * The space's first screen needs the manager's chip, which reads a ready state from the server,
 * and nothing else of it: the list, the rows, the toolbar and the bulk editor are code for the
 * moment the window opens. This file is what the shell holds in its place — a frame in the
 * manager's own shape while the chunk arrives, and a plain «try again» inside that frame when it
 * will not.
 */

import { Suspense, useRef } from 'react';
import { X } from 'lucide-react';
import { Empty, IconButton, RouteSkeleton } from '../../components/ui/index';
import { Modal } from '../../components/Modal';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons';
import { useI18n } from '../../i18n';
import { ChunkFailedActions, recoverableLazy } from '../../lib/recoverable-lazy';
import type { CatalogUpdaterDialog } from './CatalogUpdaterDialog';

type DialogProps = Parameters<typeof CatalogUpdaterDialog>[0];

const managerChunk = recoverableLazy(
  () => import('./CatalogUpdaterDialog'),
  module => module.CatalogUpdaterDialog,
  (props, retry) => <ManagerFrame onClose={props.onClose} failed={{ retry }} />
);
const Manager = managerChunk.Component;

/** Starts the chunk ahead of the press (chip hover or focus, the palette). Idempotent; a load
 *  that fails is shown by the window itself, when it opens. */
export const preloadCatalogUpdater = () => {
  void managerChunk.preload();
};

/** `failed` once the chunk will not load; its `retry` is null when only a reload can help. */
function ManagerFrame({
  onClose,
  failed
}: {
  onClose: () => void;
  failed?: { retry: (() => void) | null };
}) {
  const { t } = useI18n();
  return (
    <Modal
      bare
      knowledgePlace="catalogs"
      labelledBy="catalog-manager-frame-title"
      onClose={onClose}
      backdropClassName="team-updater-backdrop"
      className="team-updater-dialog catalog-manager-dialog"
    >
      <header className="team-updater-header">
        <h2 id="catalog-manager-frame-title">{t('catalogUpdaterTitle')}</h2>
        <IconButton variant="ghost" title="" label={t('catalogUpdaterClose')} onClick={onClose}>
          <X size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
        </IconButton>
      </header>
      {failed ? (
        <Empty
          title={t('chunkFailedTitle')}
          description={t('chunkFailedBody')}
          action={<ChunkFailedActions onRetry={failed.retry} />}
        />
      ) : (
        /* Same window, same size: the skeleton waits out --delay-skeleton, so a chunk already near
           arrives without a flash, and nothing moves when the manager lands. */
        <RouteSkeleton variant="list" label={t('loading')} />
      )}
    </Modal>
  );
}

export function LazyCatalogUpdaterDialog(props: DialogProps) {
  // The opener, taken before the frame takes focus: the frame and the manager are two windows
  // in a row, and the second would otherwise remember the first as its opener.
  const opener = useRef<HTMLElement | null | undefined>(undefined);
  if (opener.current === undefined) {
    const active = typeof document === 'undefined' ? null : document.activeElement;
    opener.current = active instanceof HTMLElement && active !== document.body ? active : null;
  }
  return (
    <Suspense fallback={<ManagerFrame onClose={props.onClose} />}>
      <Manager {...props} returnFocus={props.returnFocus ?? opener.current} />
    </Suspense>
  );
}
