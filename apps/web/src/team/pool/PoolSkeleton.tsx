import { Card, Skeleton } from '../../components/ui/index';
import { useI18n } from '../../i18n';
import { useMediaQuery } from '../../lib/useMediaQuery';

/** Rows of a skeleton as tall as the card itself: on a phone each of them takes more lines. */
const ROWS = { plan: { wide: 2, phone: 5 }, pool: { wide: 7, phone: 10 } };

/** A card of the pool while it is read: nothing below it moves when the card comes. */
export function PoolSkeleton({ of }: { of: keyof typeof ROWS }) {
  const { t } = useI18n();
  const phone = useMediaQuery('(max-width: 768px)');
  return (
    <Card as="section" role="section" className="settings-section">
      <Skeleton shape="row" count={ROWS[of][phone ? 'phone' : 'wide']} label={t('loading')} />
    </Card>
  );
}

/** The plan and the pool of a small team. */
export function PoolSkeletons() {
  return (
    <>
      <PoolSkeleton of="plan" />
      <PoolSkeleton of="pool" />
    </>
  );
}
