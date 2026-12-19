import { useEffect, useState } from 'react';
import type { R2SpaceAllowance } from '@video-compressor/shared';
import { Alert } from '../../components/ui/index';
import { spaceLimitKey, useI18n } from '../../i18n';

/**
 * 20261229400000: how many spaces on Soty storage this person may own and owns now, asked when
 * the create wizard opens and again on `round` (after a creation was refused at the limit). Null
 * until it is known, and for good where it cannot be: creation itself still refuses past it.
 */
export function useR2SpaceAllowance(
  load: (() => Promise<R2SpaceAllowance | null>) | undefined,
  enabled: boolean,
  round = 0
): R2SpaceAllowance | null {
  const [allowance, setAllowance] = useState<R2SpaceAllowance | null>(null);
  useEffect(() => {
    if (!enabled || !load) return;
    let live = true;
    void load()
      .catch(() => null)
      .then(value => {
        if (live) setAllowance(value);
      });
    return () => {
      live = false;
    };
  }, [enabled, load, round]);
  return enabled ? allowance : null;
}

/** Someone the database says may not create a space at all: no tariff, not a pilot, not an admin. */
export function r2SpaceNotPermitted(allowance: R2SpaceAllowance | null): boolean {
  return allowance !== null && allowance.canCreate === false;
}

/** Someone who owns as many spaces on Soty storage as they may. */
export function r2SpacesFull(allowance: R2SpaceAllowance | null): boolean {
  return allowance !== null && allowance.ownedSpaces >= allowance.maxSpaces;
}

/** «Свій простір створюється за тарифом…» — said before anyone fills the name in. */
export function SpaceNotPermittedNotice() {
  const { t } = useI18n();
  return <Alert color="warning">{t('spaceStorageSpaceNeedsTariff')}</Alert>;
}

/** «Можна мати не більше 1 простору у сховищі Soty.» — said before anyone presses Continue. */
export function SpaceLimitNotice({ allowance }: { allowance: R2SpaceAllowance }) {
  const { t, language } = useI18n();
  return (
    <Alert color="warning">
      {t(spaceLimitKey(language, allowance.maxSpaces), { max: allowance.maxSpaces })}
    </Alert>
  );
}
