/**
 * The «Change content» window as a chunk of its own (091, wave 5): the manager's list does not
 * need its forms and its picker until someone asks to change what the catalogs hold.
 */

import { lazy, Suspense } from 'react';
import { X } from 'lucide-react';
import { IconButton, LoadingState, Modal } from '../../../components/ui/index';
import { ICON_SIZE, ICON_STROKE } from '../../../components/icons';
import { useI18n } from '../../../i18n';
import type { CatalogContentWindowProps } from './CatalogContentWindow';

const Window = lazy(() =>
  import('./CatalogContentWindow').then(module => ({ default: module.CatalogContentWindow }))
);

export function LazyCatalogContentWindow(props: CatalogContentWindowProps) {
  const { t } = useI18n();
  return (
    <Suspense
      fallback={
        <Modal
          nested
          size="lg"
          title={
            props.rows.length === 1
              ? t('catalogContentTitle')
              : t('catalogContentTitleMany', { count: props.rows.length })
          }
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
          onClose={props.onClose}
        >
          <LoadingState count={1} label={t('catalogSettingsLoading')} />
        </Modal>
      }
    >
      <Window {...props} />
    </Suspense>
  );
}
