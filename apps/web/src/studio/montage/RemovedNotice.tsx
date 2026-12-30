/**
 * Said over a montage that was removed in another window: it stays as it is, nothing of it is
 * saved any more, and the one thing to do is to keep it as a new one.
 */

import { useState } from 'react';
import { Trash2 } from 'lucide-react';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons';
import { Alert, Button } from '../../components/ui/index';
import { useI18n } from '../../i18n';

export function RemovedNotice({ onKeep }: { onKeep(): Promise<void> }) {
  const { t } = useI18n();
  const [keeping, setKeeping] = useState(false);
  return (
    <Alert
      color="neutral"
      className="montage-removed"
      icon={<Trash2 size={ICON_SIZE} strokeWidth={ICON_STROKE} />}
      title={t('studioRemoved')}
      action={
        <Button
          size="sm"
          color="primary"
          loading={keeping}
          onClick={() => {
            setKeeping(true);
            void onKeep().finally(() => setKeeping(false));
          }}
        >
          {t('studioKeepAsNew')}
        </Button>
      }
    />
  );
}
