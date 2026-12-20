/**
 * The «Replace inserts» window as a chunk of its own (088): it brings the Studio's folders and
 * players, which the manager's list has no need of until the window opens.
 */

import { lazy, Suspense } from 'react';
import { LoadingState, Modal } from '../../../components/ui/index';
import { useI18n } from '../../../i18n';
import type { CatalogReinsertWindowProps } from './CatalogReinsertWindow';

const Window = lazy(() =>
  import('./CatalogReinsertWindow').then(module => ({ default: module.CatalogReinsertWindow }))
);

export function LazyCatalogReinsertWindow(props: CatalogReinsertWindowProps) {
  const { t } = useI18n();
  return (
    <Suspense
      fallback={
        <Modal nested size="xl" title={t('catalogReinsertAction')} onClose={props.onClose}>
          <LoadingState count={1} label={t('catalogSettingsLoading')} />
        </Modal>
      }
    >
      <Window {...props} />
    </Suspense>
  );
}
