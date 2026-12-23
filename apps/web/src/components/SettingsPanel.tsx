import { useEffect, useRef, useState } from 'react';
import { useSettingsOpen } from './useSettingsOpen';
import { SettingsBody, SettingsPanelHeader } from './SettingsPanelHeader';
import {
  Files,
  Film,
  FolderOpen,
  Gauge,
  Gem,
  Monitor,
  Sparkles,
  SlidersHorizontal,
  Timer
} from 'lucide-react';
import { ICON_SIZE, ICON_STROKE } from './icons';
import {
  CRF_MAX,
  CRF_MIN,
  DEFAULT_CRF,
  encodingFromSettings,
  FRAME_RATE_MAX,
  FRAME_RATE_MIN,
  RESOLUTION_MAX,
  RESOLUTION_MIN,
  VIDEO_BITRATE_MAX_KBPS,
  VIDEO_BITRATE_MIN_KBPS,
  type AgentSettings,
  type AgentSettingsPatch
} from '@video-compressor/shared';
import { compactPath } from '../format';
import { isValidIntegerInput } from '../queue-ui';
import type { Translate } from '../i18n';
import { Collapse, HelpTip, Input, RadioGroup, Slider, Switch } from './ui/index';
import {
  compressorDuration,
  finalDurationSummary,
  ImageEmbeddingSection
} from './ImageEmbeddingSection';

// The presets are exactly the pictos on the row. A value outside them (25 fps,
// 1440p) opens the custom field with that value in it; a preset list wider
// than the row left such a value with no selected picto and no field at all.
const FPS_OPTIONS = [24, 30, 60];
const RESOLUTION_OPTIONS = [720, 1080];

type UpdateSettings = (patch: AgentSettingsPatch, debounce?: boolean) => void;

export function SettingsPanel({
  settings,
  disabled,
  updateSettings,
  chooseOutputFolder,
  uploadImages = async () => {},
  removeImage = async () => {},
  uploadEndVideos,
  removeEndVideo,
  onEmbeddingValidityChange = () => {},
  explicitImageChoice = false,
  durationRange = false,
  empty = true,
  t
}: {
  settings: AgentSettings;
  disabled: boolean;
  updateSettings: UpdateSettings;
  chooseOutputFolder: () => void;
  uploadImages?: (slot: 'start' | 'end', files: File[]) => Promise<void>;
  removeImage?: (slot: 'start' | 'end', id: string) => Promise<void>;
  /** 086: both given means the final frame may be a video. */
  uploadEndVideos?: (files: File[]) => Promise<void>;
  removeEndVideo?: (id: string) => Promise<void>;
  imageUrl?: (id: string) => string;
  onEmbeddingValidityChange?: (valid: boolean) => void;
  explicitImageChoice?: boolean;
  durationRange?: boolean;
  /** Nothing in the queue yet: the settings are what the page has to show. */
  empty?: boolean;
  t: Translate;
}) {
  const [open, toggleOpen] = useSettingsOpen('compressor', empty);
  // The optimal preset overrides the custom fields, so the summary reads the
  // encoding that will actually run rather than the untouched form values.
  const summary = encodingFromSettings(settings);
  return (
    <section
      className={`settings-panel ${open ? '' : 'is-collapsed'}`.trim()}
      aria-labelledby="settings-title"
      data-knowledge-place="compressor"
    >
      {/* The whole header is the toggle: gear and title on the left, the
          current choices in the middle (only while collapsed, so they never
          duplicate the controls below), chevron in the corner. */}
      <SettingsPanelHeader
        title={t('compressionSettings')}
        titleId="settings-title"
        bodyId="settings-body"
        open={open}
        onToggle={toggleOpen}
        summary={
          <>
            <span>
              <span className="settings-summary-key">{t('settingsSummaryResolution')}</span>
              {summary.resolutionLimit
                ? `${summary.resolutionLimit}p`
                : t('settingsSummaryOriginal')}
            </span>
            <span>
              <span className="settings-summary-key">{t('settingsSummaryFps')}</span>
              {summary.frameRate ?? t('settingsSummaryOriginal')}
            </span>
            <span>
              <span className="settings-summary-key">{t('settingsSummaryQuality')}</span>
              {summary.rateControl === 'crf'
                ? `CRF ${summary.crf}`
                : `${summary.videoBitrateKbps} kbps`}
            </span>
            {/* Embedding is only worth a word when it is on. */}
            {settings.imageEmbedding.enabled && <span>{t('settingsSummaryEmbedding')}</span>}
            {settings.imageEmbedding.enabled && settings.imageEmbedding.endEnabled !== false && (
              <span>
                <span className="settings-summary-key">{t('endKindLabel')}</span>
                {finalDurationSummary(
                  t,
                  Boolean(uploadEndVideos && removeEndVideo) &&
                    settings.imageEmbedding.endKind === 'video',
                  compressorDuration(settings.imageEmbedding, durationRange, () => {}).value
                )}
              </span>
            )}
          </>
        }
      />
      <SettingsBody id="settings-body" open={open}>
        <div className="settings-primary-row">
          <div className="field-group">
            <FieldLabel label={t('compressionMode')} />
            <RadioGroup
              className="fit-mode-pictos"
              variant="pictos"
              label={t('compressionMode')}
              value={settings.mode}
              disabled={disabled}
              onChange={mode => updateSettings({ mode })}
              options={[
                {
                  value: 'optimal',
                  label: t('optimal'),
                  icon: <Sparkles size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
                },
                {
                  value: 'custom',
                  label: t('custom'),
                  icon: (
                    <SlidersHorizontal
                      size={ICON_SIZE}
                      strokeWidth={ICON_STROKE}
                      aria-hidden="true"
                    />
                  )
                }
              ]}
            />
            {/* The picto pair says nothing on its own, so the chosen mode is
              spelled out under it — the preset's numbers live in its tip. */}
            <span
              className="optimal-summary"
              title={settings.mode === 'optimal' ? t('optimalSummary') : undefined}
            >
              {settings.mode === 'optimal'
                ? `${t('optimal')} · ${t('optimalSummary')}`
                : t('custom')}
            </span>
          </div>
          <OutputSettings
            settings={settings}
            disabled={disabled}
            updateSettings={updateSettings}
            chooseOutputFolder={chooseOutputFolder}
            t={t}
          />
          {/* The two yes-or-no choices share one cell (070, the tools pass): "embed images"
              was a row of its own under the panel, one switch alone on a full-width line. */}
          <div className="field-group settings-switches">
            <div className="metadata-settings">
              <Switch
                className="feature-switch"
                checked={settings.stripMetadata}
                disabled={disabled}
                onChange={next => updateSettings({ stripMetadata: next })}
                label={<strong>{t('stripMetadata')}</strong>}
              />
              <HelpTip label={t('stripMetadataTooltip')}>{t('stripMetadataTooltip')}</HelpTip>
            </div>
            <div className="metadata-settings image-embedding-toggle">
              <Switch
                className="feature-switch"
                checked={settings.imageEmbedding.enabled}
                disabled={disabled}
                onChange={next => updateSettings({ imageEmbedding: { enabled: next } })}
                label={<strong>{t('embedImages')}</strong>}
              />
              <HelpTip label={t('embedImagesTooltip')}>{t('embedImagesTooltip')}</HelpTip>
            </div>
          </div>
        </div>
        <div className="mode-detail">
          <Collapse open={settings.mode === 'custom'}>
            <CustomSettings
              settings={settings}
              disabled={disabled || settings.mode !== 'custom'}
              updateSettings={updateSettings}
              t={t}
            />
          </Collapse>
        </div>
        <ImageEmbeddingSection
          toggleElsewhere
          explicitChoiceAllowed={explicitImageChoice}
          settings={settings.imageEmbedding}
          disabled={disabled}
          update={(patch, debounce) => updateSettings({ imageEmbedding: patch }, debounce)}
          uploadImages={uploadImages}
          removeImage={removeImage}
          videoTail={Boolean(uploadEndVideos && removeEndVideo)}
          uploadEndVideos={uploadEndVideos}
          removeEndVideo={removeEndVideo}
          durationRange={durationRange}
          onValidityChange={onEmbeddingValidityChange}
          t={t}
        />
      </SettingsBody>
    </section>
  );
}

function CustomSettings({
  settings,
  disabled,
  updateSettings,
  t
}: {
  settings: AgentSettings;
  disabled: boolean;
  updateSettings: UpdateSettings;
  t: Translate;
}) {
  // 'Оптимальний' is the CRF preset (DEFAULT_CRF); picking Gem keeps the
  // custom CRF editable even when its value happens to equal the preset.
  // While the CRF slider is being dragged the gem button grows 30% and
  // repaints from the live value instead of the debounced setting.
  const [crfDrag, setCrfDrag] = useState<number | null>(null);
  useEffect(() => {
    if (crfDrag === null) return;
    const release = () => setCrfDrag(null);
    // Pointer release ends the zoom; the idle timer catches every other way
    // a drag can end (keyboard arrows, focus loss, synthetic events).
    const idle = window.setTimeout(release, 800);
    window.addEventListener('pointerup', release);
    window.addEventListener('pointercancel', release);
    return () => {
      window.clearTimeout(idle);
      window.removeEventListener('pointerup', release);
      window.removeEventListener('pointercancel', release);
    };
  }, [crfDrag]);
  const [rateMode, setRateMode] = useState<'optimal' | 'crf' | 'bitrate'>(
    settings.rateControl === 'bitrate'
      ? 'bitrate'
      : settings.crf === DEFAULT_CRF
        ? 'optimal'
        : 'crf'
  );

  return (
    <div className="custom-settings">
      <FpsControl settings={settings} disabled={disabled} updateSettings={updateSettings} t={t} />
      <ResolutionControl
        settings={settings}
        disabled={disabled}
        updateSettings={updateSettings}
        t={t}
      />
      <div className="field-group rate-control-field custom-column-primary">
        <FieldLabel label={t('rateControl')} />
        <div className="start-duration-row">
          <RadioGroup
            className="fit-mode-pictos"
            variant="pictos"
            label={t('rateControl')}
            value={rateMode}
            disabled={disabled}
            onChange={next => {
              setRateMode(next);
              if (next === 'optimal') updateSettings({ rateControl: 'crf', crf: DEFAULT_CRF });
              else if (next === 'crf') updateSettings({ rateControl: 'crf' });
              else updateSettings({ rateControl: 'bitrate' });
            }}
            options={[
              {
                value: 'optimal',
                label: t('optimal'),
                icon: <Sparkles size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
              },
              {
                value: 'crf',
                label: t('constantQuality'),
                // The gem grows while the slider moves, so the crystal falling
                // apart is visible on the button that owns it.
                className: crfDrag !== null ? 'is-zoomed' : undefined,
                icon: <PixelGem crf={crfDrag ?? settings.crf} selected={rateMode === 'crf'} />
              },
              {
                value: 'bitrate',
                label: t('targetBitrate'),
                icon: <Gauge size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
              }
            ]}
          />
          {rateMode === 'optimal' ? null : rateMode === 'crf' ? (
            <RateValueCrf
              settings={settings}
              disabled={disabled}
              updateSettings={updateSettings}
              onDrag={setCrfDrag}
              t={t}
            />
          ) : (
            <RateValueBitrate
              settings={settings}
              disabled={disabled}
              updateSettings={updateSettings}
              t={t}
            />
          )}
        </div>
        <span className="optimal-summary">
          {rateMode === 'optimal'
            ? `${t('optimal')} · CRF ${DEFAULT_CRF}`
            : rateMode === 'crf'
              ? `CRF ${settings.crf}`
              : `${settings.videoBitrateKbps} ${t('bitrateUnit')}`}
        </span>
      </div>
    </div>
  );
}

function FpsControl({
  settings,
  disabled,
  updateSettings,
  t
}: {
  settings: AgentSettings;
  disabled: boolean;
  updateSettings: UpdateSettings;
  t: Translate;
}) {
  const initialChoice = fpsChoice(settings.frameRate);
  const [choice, setChoice] = useState(initialChoice);
  const [custom, setCustom] = useState(
    initialChoice === 'custom' && settings.frameRate ? String(settings.frameRate) : ''
  );
  useEffect(() => {
    const next = fpsChoice(settings.frameRate);
    setChoice(next);
    if (next === 'custom' && settings.frameRate) setCustom(String(settings.frameRate));
  }, [settings.frameRate]);
  const valid = isValidIntegerInput(custom, FRAME_RATE_MIN, FRAME_RATE_MAX);

  return (
    <div className="field-group custom-column-primary">
      <FieldLabel label={t('frameRate')} tooltip={t('frameRateTooltip')} />
      <div className="start-duration-row">
        <RadioGroup
          className="fit-mode-pictos"
          variant="pictos"
          label={t('frameRate')}
          value={choice}
          disabled={disabled}
          onChange={next => {
            setChoice(next);
            if (next === 'original') updateSettings({ frameRate: null });
            else if (next === 'custom') setCustom('');
            else updateSettings({ frameRate: Number(next) });
          }}
          options={[
            {
              value: 'original',
              label: t('asOriginal'),
              icon: <Film size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
            },
            ...FPS_OPTIONS.map(value => ({
              value: String(value),
              label: `${value} FPS`,
              short: value
            })),
            {
              value: 'custom',
              label: t('customValue'),
              icon: <Timer size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
            }
          ]}
        />
        {choice === 'custom' && (
          <Input
            className="fps-input"
            width="narrow"
            size="sm"
            suffix="fps"
            type="number"
            inputMode="numeric"
            min={FRAME_RATE_MIN}
            max={FRAME_RATE_MAX}
            value={custom}
            disabled={disabled}
            aria-label={t('customFps')}
            invalid={!valid && custom !== ''}
            onChange={event => {
              const value = event.target.value;
              setCustom(value);
              if (isValidIntegerInput(value, FRAME_RATE_MIN, FRAME_RATE_MAX)) {
                updateSettings({ frameRate: Number(value) }, true);
              }
            }}
          />
        )}
      </div>
      <span className="optimal-summary">
        {choice === 'original'
          ? t('asOriginal')
          : choice === 'custom'
            ? `${custom || '—'} FPS`
            : `${choice} FPS`}
      </span>
      <Collapse open={choice === 'custom' && !valid && custom !== ''}>
        <span className="soty-field-error">
          {t('invalidFrameRate', { min: FRAME_RATE_MIN, max: FRAME_RATE_MAX })}
        </span>
      </Collapse>
    </div>
  );
}

function ResolutionControl({
  settings,
  disabled,
  updateSettings,
  t
}: {
  settings: AgentSettings;
  disabled: boolean;
  updateSettings: UpdateSettings;
  t: Translate;
}) {
  const initialChoice = resolutionChoice(settings.resolutionLimit);
  const [choice, setChoice] = useState(initialChoice);
  const [custom, setCustom] = useState(
    initialChoice === 'custom' && settings.resolutionLimit ? String(settings.resolutionLimit) : ''
  );
  useEffect(() => {
    const next = resolutionChoice(settings.resolutionLimit);
    setChoice(next);
    if (next === 'custom' && settings.resolutionLimit) setCustom(String(settings.resolutionLimit));
  }, [settings.resolutionLimit]);
  const valid = isValidIntegerInput(custom, RESOLUTION_MIN, RESOLUTION_MAX);

  return (
    <div className="field-group custom-column-secondary">
      <FieldLabel label={t('resolution')} tooltip={t('resolutionTooltip')} />
      <div className="start-duration-row">
        <RadioGroup
          className="fit-mode-pictos"
          variant="pictos"
          label={t('resolution')}
          value={choice}
          disabled={disabled}
          onChange={next => {
            setChoice(next);
            if (next === 'original') updateSettings({ resolutionLimit: null });
            else if (next === 'custom') setCustom('');
            else updateSettings({ resolutionLimit: Number(next) });
          }}
          options={[
            {
              value: 'original',
              label: t('asOriginal'),
              icon: <Monitor size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
            },
            ...RESOLUTION_OPTIONS.map(value => ({
              value: String(value),
              label: `${value}p`,
              short: `${value}p`
            })),
            {
              value: 'custom',
              label: t('customValue'),
              icon: <Timer size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
            }
          ]}
        />
        {choice === 'custom' && (
          <Input
            className="res-input"
            width="narrow"
            size="sm"
            suffix="px"
            type="number"
            inputMode="numeric"
            min={RESOLUTION_MIN}
            max={RESOLUTION_MAX}
            value={custom}
            disabled={disabled}
            aria-label={t('customResolution')}
            invalid={!valid && custom !== ''}
            onChange={event => {
              const value = event.target.value;
              setCustom(value);
              if (isValidIntegerInput(value, RESOLUTION_MIN, RESOLUTION_MAX)) {
                updateSettings({ resolutionLimit: Number(value) }, true);
              }
            }}
          />
        )}
      </div>
      <span className="optimal-summary">
        {choice === 'original'
          ? t('asOriginal')
          : choice === 'custom'
            ? `${custom || '—'}p`
            : `${choice}p`}
      </span>
      <Collapse open={choice === 'custom' && !valid && custom !== ''}>
        <span className="soty-field-error">
          {t('invalidResolution', { min: RESOLUTION_MIN, max: RESOLUTION_MAX })}
        </span>
      </Collapse>
    </div>
  );
}

function RateValueCrf({
  settings,
  disabled,
  updateSettings,
  onDrag,
  t
}: {
  settings: AgentSettings;
  disabled: boolean;
  updateSettings: UpdateSettings;
  onDrag: (value: number | null) => void;
  t: Translate;
}) {
  // Local value keeps the thumb glued to the pointer; the settings update
  // itself is debounced behind it.
  const [value, setValue] = useState(settings.crf);
  useEffect(() => setValue(settings.crf), [settings.crf]);
  return (
    <>
      {/* The inventory's slider on its gradient track (070 T036). The gem grows from the first
          movement; the panel's own release watch shrinks it back. */}
      <span className="crf-track-wrap" title={t('crfTooltip')}>
        <Slider
          gradient
          min={CRF_MIN}
          max={CRF_MAX}
          step={1}
          value={value}
          disabled={disabled}
          aria-label={t('crf')}
          onChange={next => {
            setValue(next);
            onDrag(next);
            updateSettings({ crf: next }, true);
          }}
        />
      </span>
      <span className="rate-optimal-note">CRF {value}</span>
    </>
  );
}

/**
 * The diamond that falls apart: the Gem icon is rasterized through a tiny
 * canvas whose sample size shrinks as CRF grows, so dragging the slider
 * visibly pixelates the crystal on the button itself.
 */
function PixelGem({ crf, selected }: { crf: number; selected: boolean }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const hiddenRef = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const canvas = canvasRef.current;
    const svg = hiddenRef.current?.querySelector('svg');
    if (!canvas || !svg) return;
    const color = getComputedStyle(canvas).color;
    const markup = svg.outerHTML.replaceAll('currentColor', color);
    const img = new Image();
    img.onload = () => {
      const context = canvas.getContext('2d');
      if (!context) return;
      const SIZE = 40;
      const ratio = (crf - CRF_MIN) / (CRF_MAX - CRF_MIN);
      const sample = Math.max(5, Math.round(SIZE - ratio * (SIZE - 5)));
      const tmp = document.createElement('canvas');
      tmp.width = sample;
      tmp.height = sample;
      const tmpContext = tmp.getContext('2d');
      if (!tmpContext) return;
      tmpContext.drawImage(img, 0, 0, sample, sample);
      context.imageSmoothingEnabled = false;
      context.clearRect(0, 0, SIZE, SIZE);
      context.drawImage(tmp, 0, 0, SIZE, SIZE);
    };
    img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(markup)}`;
  }, [crf, selected]);
  return (
    <>
      <span ref={hiddenRef} style={{ display: 'none' }} aria-hidden="true">
        <Gem size={ICON_SIZE} strokeWidth={ICON_STROKE} />
      </span>
      <canvas ref={canvasRef} className="pixel-gem" width={40} height={40} aria-hidden="true" />
    </>
  );
}

function RateValueBitrate({
  settings,
  disabled,
  updateSettings,
  t
}: {
  settings: AgentSettings;
  disabled: boolean;
  updateSettings: UpdateSettings;
  t: Translate;
}) {
  const [value, setValue] = useState(String(settings.videoBitrateKbps));
  useEffect(() => setValue(String(settings.videoBitrateKbps)), [settings.videoBitrateKbps]);
  const valid = isValidIntegerInput(value, VIDEO_BITRATE_MIN_KBPS, VIDEO_BITRATE_MAX_KBPS);
  return (
    <Input
      className="bitrate-input"
      width="narrow"
      size="sm"
      suffix="kbps"
      type="number"
      inputMode="numeric"
      min={VIDEO_BITRATE_MIN_KBPS}
      max={VIDEO_BITRATE_MAX_KBPS}
      value={value}
      disabled={disabled}
      aria-label={t('videoBitrate')}
      title={t('bitrateTooltip')}
      invalid={!valid && value !== ''}
      onChange={event => {
        const next = event.target.value;
        setValue(next);
        if (isValidIntegerInput(next, VIDEO_BITRATE_MIN_KBPS, VIDEO_BITRATE_MAX_KBPS)) {
          updateSettings({ videoBitrateKbps: Number(next) }, true);
        }
      }}
    />
  );
}

function OutputSettings({
  settings,
  disabled,
  updateSettings,
  chooseOutputFolder,
  t
}: {
  settings: AgentSettings;
  disabled: boolean;
  updateSettings: UpdateSettings;
  chooseOutputFolder: () => void;
  t: Translate;
}) {
  return (
    <div className="output-settings">
      <div className="field-group">
        <FieldLabel label={t('saveResults')} tooltip={t('saveTooltip')} />
        <div className="output-control-row">
          <RadioGroup
            className="fit-mode-pictos"
            variant="pictos"
            label={t('saveResults')}
            value={settings.outputMode}
            disabled={disabled}
            /* Choosing a folder opens the picker; the mode follows from what
               comes back, so a cancelled picker does not change the setting. */
            onChange={mode =>
              mode === 'chosen-folder'
                ? chooseOutputFolder()
                : updateSettings({ outputMode: 'next-to-originals' })
            }
            options={[
              {
                value: 'next-to-originals',
                label: t('nextToOriginals'),
                icon: <Files size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
              },
              {
                value: 'chosen-folder',
                label: t('chooseFolder'),
                icon: <FolderOpen size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
              }
            ]}
          />
          <Input
            className="suffix-input"
            width="narrow"
            size="sm"
            type="text"
            maxLength={60}
            placeholder="_compressed"
            title={t('outputSuffixLabel')}
            aria-label={t('outputSuffixLabel')}
            value={settings.outputSuffix ?? ''}
            disabled={disabled}
            onChange={event => updateSettings({ outputSuffix: event.target.value }, true)}
          />
        </div>
        {/* The chosen destination sits under its icons, like every other picto
            group, and the folder path goes one line lower still. */}
        <span className="optimal-summary output-mode-summary">
          {settings.outputMode === 'next-to-originals' ? t('nextToOriginals') : t('chooseFolder')}
        </span>
        {settings.outputMode === 'chosen-folder' && (
          <span className="selected-folder" title={settings.outputFolder ?? t('noFolderSelected')}>
            {settings.outputFolder ? compactPath(settings.outputFolder) : t('noFolderSelected')}
          </span>
        )}
      </div>
    </div>
  );
}

function FieldLabel({ label, tooltip }: { label: string; tooltip?: string }) {
  return (
    <div className="field-label">
      <span>{label}</span>
      {tooltip && <HelpTip label={tooltip}>{tooltip}</HelpTip>}
    </div>
  );
}

function fpsChoice(value: number | null) {
  if (value === null) return 'original';
  return FPS_OPTIONS.includes(value) ? String(value) : 'custom';
}

function resolutionChoice(value: number | null) {
  if (value === null) return 'original';
  return RESOLUTION_OPTIONS.includes(value) ? String(value) : 'custom';
}
