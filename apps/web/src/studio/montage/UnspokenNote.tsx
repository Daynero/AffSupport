/** Why the selected insert is marked, what is said over it, and what may be done about it. */

import type { InsertPlacement, InsertWord } from '@video-compressor/shared';
import { Button } from '../../components/ui/index';
import { useI18n } from '../../i18n';
import { saidDuring } from './unspoken';

export function UnspokenNote({
  item,
  words,
  finished,
  onApprove,
  onRemove
}: {
  item: InsertPlacement;
  words: readonly InsertWord[];
  /** A finished video: without the insert the one that was there is seen again. */
  finished: boolean;
  onApprove(): void;
  onRemove(): void;
}) {
  const { t } = useI18n();
  const said = saidDuring(words, item);
  return (
    <div className="montage-unspoken" data-testid="unspoken-note">
      <p className="montage-muted">
        {item.about ? t('insertsUnspokenAbout', { about: item.about }) : t('insertsUnspoken')}
      </p>
      {said && <p>{t('insertsUnspokenSaid', { words: said })}</p>}
      <div className="montage-actions">
        <Button size="sm" variant="soft" onClick={onApprove}>
          {t('insertsUnspokenFine')}
        </Button>
        <Button size="sm" variant="soft" onClick={onRemove}>
          {t(finished ? 'insertsUnspokenOld' : 'insertsRemove')}
        </Button>
      </div>
    </div>
  );
}
