import type { ReactNode } from 'react';
import { X } from 'lucide-react';
import { Alert, IconButton } from '../components/ui/index';
import { useI18n } from '../i18n';

/** Asked for what the Soty here cannot do yet; the rest of the editor works on under it (097). */
export function RenewalAlert({ action, onClose }: { action: ReactNode; onClose: () => void }) {
  const { t } = useI18n();
  return (
    <Alert
      color="warning"
      live="alert"
      className="landing-editor-alert"
      title={t('toolRunsInSotyUpdate')}
      action={
        <span className="landing-editor-renewal">
          {action}
          <IconButton
            size="sm"
            variant="ghost"
            color="neutral"
            label={t('toastDismiss')}
            onClick={onClose}
          >
            <X size={16} aria-hidden="true" />
          </IconButton>
        </span>
      }
    />
  );
}
