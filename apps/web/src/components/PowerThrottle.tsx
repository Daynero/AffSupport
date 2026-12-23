import { useEffect, useId, useRef, useState, type CSSProperties } from 'react';
import { POWER_LIMIT_MAX, POWER_LIMIT_MIN } from '@video-compressor/shared';
import { analytics } from '../analytics/service';
import { useI18n } from '../i18n';
import { usePower } from '../lib/power';
import { useSotyLoad } from '../lib/soty-load';
import { PowerLever } from './PowerLever';
import { PowerLoadMeter, useLoadMeter } from './PowerLoadMeter';
import { PowerReadout, PowerThrottleNotice } from './PowerReadout';
import { Popover, StatusPill, Switch } from './ui/index';

/**
 * The header control: a gauge and the limit it stands at; it opens the throttle.
 *
 * The pill carries the current setting even while closed. Without that, a limit
 * set weeks ago reads as "Soty has become slow" rather than "I told Soty to use
 * less of this machine" — and there would be nothing on screen to connect the
 * two.
 */
export function PowerThrottle() {
  const { t } = useI18n();
  const {
    limitPercent,
    setLimit,
    status,
    watch,
    error,
    limitApplied,
    keepAwake,
    setKeepAwake,
    keepAwakeFailed
  } = usePower();
  const [open, setOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const panelId = useId();
  // One reading for the button and for the panel's line, so they cannot disagree.
  const sotyLoad = useSotyLoad();
  const load = sotyLoad.load;
  const meter = useLoadMeter(load);

  const limited = limitPercent < POWER_LIMIT_MAX;
  const disabled = status === 'unsupported';
  const powerTravel = (limitPercent - POWER_LIMIT_MIN) / (POWER_LIMIT_MAX - POWER_LIMIT_MIN);
  // Purple at minimum, warming continuously through magenta/red into Soty
  // honey at full power. The button and the panel, which stands in the body, take
  // the same style, so every visual signal shares exactly the same live colour.
  const powerHue = 258 + powerTravel * 140;
  const powerLightness = 62 - powerTravel * 9;
  const powerStyle = {
    '--power-level-color': `hsl(${powerHue} 82% ${powerLightness}%)`,
    ...meter.style
  } as CSSProperties;

  // Measurement runs only while the panel is open, on both sides of the wire.
  useEffect(() => {
    if (!open) return;
    return watch();
  }, [open, watch]);

  return (
    <div className="power-throttle" style={powerStyle}>
      <StatusPill
        ref={buttonRef}
        className="power-toggle"
        data-limited={limited ? 'true' : undefined}
        data-meter={meter.showing ? 'on' : undefined}
        mark={{ id: 'gauge', node: <PowerGauge travel={powerTravel} /> }}
        folds="md"
        underlay={<PowerLoadMeter meter={meter} />}
        label={`${t('powerControl')}: ${limitPercent}%`}
        hint={
          load?.availability === 'ok' && meter.showing
            ? t('powerLoadTitle', {
                usage: [
                  t('powerLoadCpu', { percent: load.cpuPercent }),
                  ...(load.gpuPercent === null
                    ? []
                    : [t('powerLoadGpu', { percent: load.gpuPercent })])
                ].join(' · '),
                limit: limitPercent
              })
            : t('powerLimitAt', { percent: limitPercent })
        }
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-controls={open ? panelId : undefined}
        onClick={() => {
          const next = !open;
          setOpen(next);
          if (next) analytics.track('power_panel_opened', {});
        }}
      >
        {`${limitPercent}%`}
      </StatusPill>
      <Popover
        open={open}
        onClose={() => setOpen(false)}
        anchor={buttonRef}
        placement="bottom-end"
        label={t('powerControl')}
        className="power-popover"
        // The panel stands in the body: Tab from the button would pass it by.
        initialFocus='[role="slider"]'
      >
        <div className="power-panel" id={panelId} style={powerStyle}>
          <div className="power-panel__heading">
            <p className="power-panel__title">{t('powerPanelTitle')}</p>
            <p
              className="power-panel__value"
              aria-label={t('powerLimitAt', { percent: limitPercent })}
            >
              <strong>{limitPercent}</strong>
              <span>%</span>
            </p>
          </div>
          <PowerLever
            value={limitPercent}
            disabled={disabled}
            onChange={percent => {
              setLimit(percent);
              analytics.track('power_limit_changed', { limit_percent: percent });
            }}
          />
          <PowerReadout sotyLoad={sotyLoad.supported ? { load, showing: meter.showing } : null} />
          <PowerThrottleNotice />
          {!limitApplied && !error ? (
            <p className="power-panel__pending">{t('powerLimitNotApplied')}</p>
          ) : null}
          {error ? <p className="power-panel__error">{t('powerLimitFailed')}</p> : null}
          {/* Shown only where the local app can actually do it: a switch that changes nothing
              is worse than no switch. */}
          {keepAwake ? (
            <div className="power-panel__awake">
              <Switch
                size="sm"
                label={t('powerKeepAwake')}
                checked={keepAwake.enabled}
                onChange={setKeepAwake}
              />
            </div>
          ) : null}
          {keepAwake && keepAwakeFailed ? (
            <p className="power-panel__error">{t('powerKeepAwakeFailed')}</p>
          ) : null}
        </div>
      </Popover>
    </div>
  );
}

/** A gauge whose needle stands where the limit does. */
function PowerGauge({ travel }: { travel: number }) {
  return (
    <svg
      className="power-gauge"
      style={{ '--needle': `${Math.round(travel * 200 - 100)}deg` } as CSSProperties}
      viewBox="0 0 24 24"
      aria-hidden="true"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path className="power-gauge__scale" d="M3.7 18a9.2 9.2 0 1 1 16.6 0" />
      <path className="power-gauge__needle" d="M12 14V7" />
      <circle cx="12" cy="14" r="1.8" fill="currentColor" stroke="none" />
    </svg>
  );
}
