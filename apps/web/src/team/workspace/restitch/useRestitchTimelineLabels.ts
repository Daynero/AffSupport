/** The words of the re-stitch strip, for the settings screen and for the Studio's export. */

import { restitchMinutesKey, useI18n } from '../../../i18n';
import {
  spanText,
  type FinalDuration,
  type RestitchTimelineLabels
} from '../../../components/ui/index';
import type { RestitchForm } from './restitch-form';

export function useRestitchTimelineLabels(
  form: Pick<RestitchForm, 'startDurationMode' | 'customStartDurationMs'>,
  duration: FinalDuration
) {
  const { t, language } = useI18n();
  const lengthOf = (value: FinalDuration) => t('teamRestitchMinutes', { span: spanText(value) });
  const startLength =
    form.startDurationMode === 'one-frame'
      ? t('teamRestitchOneFrame')
      : t('teamRestitchMs', { ms: form.customStartDurationMs });
  const labels: RestitchTimelineLabels = {
    loading: t('teamRestitchLoading'),
    start: t('teamRestitchPartStart'),
    startLength,
    video: t('teamRestitchPartVideo'),
    videoLength: t('teamRestitchVideoAsIs'),
    end: t('teamRestitchPartEnd'),
    endLength:
      duration.low === duration.high
        ? lengthOf(duration)
        : t('teamRestitchMinutesRandom', { span: spanText(duration) }),
    off: t('teamRestitchOff'),
    builtin: t('teamRestitchBuiltinShort'),
    random: count => t('teamRestitchRandomPick', { count }),
    axisBreak: t('teamRestitchAxisBreak'),
    videoNote: t('teamRestitchVideoExplain'),
    toggle: (end, enabled) =>
      t(
        end === 'start'
          ? enabled
            ? 'teamRestitchStartTurnOff'
            : 'teamRestitchStartTurnOn'
          : enabled
            ? 'teamRestitchEndTurnOff'
            : 'teamRestitchEndTurnOn'
      ),
    sliderLow: t('teamRestitchSliderLow'),
    sliderHigh: t('teamRestitchSliderHigh'),
    valueText: value =>
      value.low === value.high
        ? t(restitchMinutesKey(language, value.high), { span: value.high })
        : t('teamRestitchValueRandom', { span: spanText(value) }),
    unit: t('launchesMinutesShort')
  };
  return { labels, lengthOf, startLength };
}
