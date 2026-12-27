/**
 * The «Replace inserts» window as a chunk of its own (088): it brings the Studio's folders and
 * players, which the manager's list has no need of until the window opens.
 */

import { lazy, Suspense } from 'react';
import { X } from 'lucide-react';
import { IconButton, LoadingState, Modal } from '../../../components/ui/index';
import { ICON_SIZE, ICON_STROKE } from '../../../components/icons';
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
        <Modal
          nested
          size="xl"
          // The mode is the first target's, as the window itself decides it.
          title={t(
            props.targets[0]?.replacement ? 'catalogVideoSwapAction' : 'catalogReinsertAction'
          )}
          headerAction={
            <IconButton
              variant="ghost"
              title=""
              label={t('catalogUpdaterClose')}
              onClick={props.onClose}
            >
              <X size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
            </IconButton>
          }
          // The same place as the window that takes this frame's place, so the pin does not blink.
          knowledgePlace={props.targets[0]?.replacement ? 'catalog-swap' : 'studio-reinsert'}
          onClose={props.onClose}
        >
          <div className="catalog-reinsert-loading">
            <LoadingState count={1} label={t('catalogSettingsLoading')} />
          </div>
        </Modal>
      }
    >
      <Window {...props} />
    </Suspense>
  );
}
