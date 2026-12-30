/** Under the wish: how much of each folder it asks for, how much there is, and what is left. */

import { Button } from '../components/ui';
import { useI18n } from '../i18n';
import type { WishState } from './wish-state';

export function WishLines({ state, onApply }: { state: WishState; onApply(): void }) {
  const { t } = useI18n();
  const { shares, apart, undone } = state;
  if (!shares.length && !undone) return null;
  return (
    <div role="status" data-testid="wish-lines">
      {shares.map(({ folders, share, count, total, short, clips }) => {
        const names = folders.join(', ');
        const asked =
          share === null
            ? t('insertsShareMore', { folder: names })
            : t('insertsShare', { folder: names, percent: Math.round(share * 100) });
        return (
          <p key={names} className="montage-muted">
            {total === 0
              ? asked
              : t(short ? 'insertsShareShort' : 'insertsShareCount', {
                  asked,
                  count,
                  total,
                  clips
                })}
          </p>
        );
      })}
      {apart && (
        <Button size="xs" variant="link" onClick={onApply}>
          {t('insertsShareApply')}
        </Button>
      )}
      {undone && <p className="montage-muted">{t('insertsWishUndone', { words: undone })}</p>}
    </div>
  );
}
