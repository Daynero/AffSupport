/**
 * «Stitching» in the export window: off, nothing more is shown; on, how the videos will come out,
 * with the way to the space's settings. Off in the space, that way is the button to press.
 */

import { Suspense, useId } from 'react';
import { Button, Skeleton, Switch } from '../../components/ui/index';
import { useI18n } from '../../i18n';
import { recoverableLazy } from '../../lib/recoverable-lazy';
import type { StitchPlanProps } from './StitchPlan';

const stitchPlan = recoverableLazy(
  () => import('./StitchPlan'),
  module => module.StitchPlan
);
const StitchPlan = stitchPlan.Component;

export function StitchField({
  on,
  onChange,
  ...plan
}: StitchPlanProps & { on: boolean; onChange(on: boolean): void }) {
  const { t } = useI18n();
  const label = useId();
  return (
    <li className="studio-stitch-field">
      <div className="montage-row">
        <span id={label} className="montage-row-label">
          {t('studioStitch')}
        </span>
        <span className="studio-stitch-switch">
          <Switch size="sm" aria-labelledby={label} checked={on} onChange={onChange} />
          {on && (
            <Button size="sm" variant="ghost" onClick={() => plan.onSettings(true)}>
              {t('catalogContentChange')}
            </Button>
          )}
        </span>
      </div>
      {on && (
        <Suspense fallback={<Skeleton shape="block" label={t('loading')} />}>
          <StitchPlan {...plan} />
        </Suspense>
      )}
    </li>
  );
}
