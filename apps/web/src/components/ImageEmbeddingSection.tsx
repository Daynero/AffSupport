import {
  useEffect,
  useRef,
  useState,
  type DragEvent,
  type KeyboardEvent,
  type RefObject,
  useLayoutEffect
} from 'react';
import {
  imageEmbeddingSelectionError,
  RESTITCH_TAIL_VIDEO_EXTENSIONS,
  MAX_CUSTOM_FINAL_IMAGE_DURATION_SECONDS,
  MAX_CUSTOM_START_IMAGE_DURATION_MS,
  MIN_CUSTOM_START_IMAGE_DURATION_MS,
  type ImageAsset,
  type ImageEmbeddingSettings,
  type ImageEmbeddingSettingsPatch,
  type ImageSlot,
  type VideoAsset
} from '@video-compressor/shared';
import type { TranslationKey, Translate } from '../i18n';
import { imageContentPath } from '../api/subresource-paths';
import {
  Crop,
  Dices,
  Image as ImageIcon,
  Minimize2,
  Plus,
  Timer,
  UnfoldVertical,
  Video,
  X
} from 'lucide-react';
import { ICON_SIZE, ICON_STROKE } from './icons';
import { useSubresourceUrl } from '../api/useSubresourceUrl';
import {
  Alert,
  Collapse,
  FileTrigger,
  HelpTip,
  IconButton,
  Input,
  RadioGroup,
  SegmentedControl,
  Select,
  Spinner,
  Switch,
  type FileTriggerHandle
} from './ui/index';

const supportedExtensions = new Set(['.png', '.jpg', '.jpeg', '.webp']);
const supportedMimeTypes = new Set(['image/png', 'image/jpeg', 'image/webp']);
const videoExtensions: ReadonlySet<string> = new Set(RESTITCH_TAIL_VIDEO_EXTENSIONS);

export function ImageEmbeddingSection({
  settings,
  disabled,
  update,
  uploadImages,
  removeImage,
  uploadEndVideos,
  removeEndVideo,
  videoTail = false,
  onValidityChange,
  explicitChoiceAllowed = false,
  /**
   * Whether embedding is a choice on this screen.
   *
   * It is for the compressor, where a run may or may not add images. It is not for the
   * stitcher, whose entire purpose is the screens — and neither is "replace existing", which
   * that tool decides for itself from what it finds at the edges. Both controls are hidden
   * there rather than forked, so there is still one gallery and one set of settings.
   */
  optional = true,
  toggleElsewhere = false,
  slotContent,
  t
}: {
  settings: ImageEmbeddingSettings;
  disabled: boolean;
  update: (patch: ImageEmbeddingSettingsPatch, debounce?: boolean) => void;
  uploadImages: (slot: ImageSlot, files: File[]) => Promise<void>;
  removeImage: (slot: ImageSlot, id: string) => Promise<void>;
  /** 086: the final frame may be a video. Only the compressor passes these; elsewhere it stays a picture. */
  uploadEndVideos?: (files: File[]) => Promise<void>;
  removeEndVideo?: (id: string) => Promise<void>;
  videoTail?: boolean;
  onValidityChange: (valid: boolean) => void;
  explicitChoiceAllowed?: boolean;
  optional?: boolean;
  /** The on/off switch is drawn by the caller, beside its other switches (the compressor). */
  toggleElsewhere?: boolean;
  /**
   * What a slot shows in place of its gallery (030). A space's settings draw from Drive
   * pools, not from this machine's library, so the slot keeps its switch, its duration and
   * its fit — the stitcher's own controls — and the pictures come from the node given here.
   */
  slotContent?: Partial<Record<ImageSlot, React.ReactNode>>;
  t: Translate;
}) {
  const [customTime, setCustomTime] = useState(() =>
    formatMinutesInput(settings.customFinalDurationSeconds)
  );
  useEffect(() => {
    setCustomTime(formatMinutesInput(settings.customFinalDurationSeconds));
  }, [settings.customFinalDurationSeconds]);
  const parsedCustomTime = parseMinutesInput(customTime);
  const customTimeValid = parsedCustomTime !== null;
  const [customStartMs, setCustomStartMs] = useState(() => String(settings.customStartDurationMs));
  useEffect(() => {
    setCustomStartMs(String(settings.customStartDurationMs));
  }, [settings.customStartDurationMs]);
  const parsedCustomStartMs = parseMillisecondsInput(customStartMs);
  const customStartMsValid = parsedCustomStartMs !== null;
  const endVideoMode = videoTail && settings.endKind === 'video';
  // In the video mode an empty own list is not a fault: the shared pool fills in (FR-024), and a
  // stale explicit picture choice is not consulted at all.
  const finalDurationValid =
    (!settings.endImages.length && !endVideoMode) ||
    settings.finalDurationMode !== 'custom' ||
    customTimeValid;
  const startDurationValid =
    !settings.startImages.length || settings.startDurationMode !== 'custom' || customStartMsValid;
  const selectionError = imageEmbeddingSelectionError(
    endVideoMode ? { ...settings, selectedEndImageId: null } : settings
  );
  useEffect(() => {
    onValidityChange(
      !settings.enabled || (finalDurationValid && startDurationValid && !selectionError)
    );
  }, [settings.enabled, finalDurationValid, startDurationValid, selectionError, onValidityChange]);

  const disabledIds = new Set(settings.disabledImageIds ?? []);
  const toggleImage = (id: string) => {
    const next = disabledIds.has(id)
      ? (settings.disabledImageIds ?? []).filter(item => item !== id)
      : [...(settings.disabledImageIds ?? []), id];
    update({ disabledImageIds: next });
  };

  return (
    <div className="image-embedding-settings">
      {optional && !toggleElsewhere && (
        <div className="image-embedding-toggle">
          <Switch
            className="feature-switch"
            checked={settings.enabled}
            disabled={disabled}
            onChange={next => update({ enabled: next })}
            label={<strong>{t('embedImages')}</strong>}
          />
          <HelpTip label={t('embedImagesTooltip')}>{t('embedImagesTooltip')}</HelpTip>
        </div>
      )}

      <Collapse open={settings.enabled || !optional}>
        <div className="image-embedding-panel">
          <div className="embedding-settings-row">
            {optional && (
              <div className="field-group metadata-settings replace-existing-setting">
                <Switch
                  className="feature-switch"
                  checked={settings.replaceExisting}
                  disabled={disabled}
                  onChange={next => update({ replaceExisting: next })}
                  label={<strong>{t('replaceExistingImages')}</strong>}
                />
                <HelpTip label={t('replaceExistingImagesHint')}>
                  {t('replaceExistingImagesHint')}
                </HelpTip>
              </div>
            )}
            <div className="field-group embedding-fit-row">
              <FieldLabel label={t('frameFit')} tooltip={t('frameFitTooltip')} />
              <RadioGroup
                className="fit-mode-pictos"
                variant="pictos"
                label={t('frameFit')}
                value={settings.fitMode}
                disabled={disabled}
                onChange={fitMode => update({ fitMode })}
                options={[
                  {
                    value: 'cover',
                    label: t('fitCover'),
                    icon: <Crop size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
                  },
                  {
                    value: 'contain',
                    label: t('fitContain'),
                    icon: (
                      <Minimize2 size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
                    )
                  },
                  {
                    value: 'stretch',
                    label: t('fitStretch'),
                    icon: (
                      <UnfoldVertical
                        size={ICON_SIZE}
                        strokeWidth={ICON_STROKE}
                        aria-hidden="true"
                      />
                    )
                  }
                ]}
              />
              <span className="optimal-summary">
                {t(
                  settings.fitMode === 'cover'
                    ? 'fitCover'
                    : settings.fitMode === 'contain'
                      ? 'fitContain'
                      : 'fitStretch'
                )}
              </span>
              {settings.fitMode === 'stretch' && (
                <span className="field-hint">{t('fitStretchWarning')}</span>
              )}
            </div>
          </div>
          <div className="image-columns">
            <ImageColumn
              slot="start"
              content={slotContent?.start}
              title={t('startImageTitle')}
              description={t('startImageDescription')}
              slotEnabled={settings.startEnabled !== false}
              onToggleSlot={() => update({ startEnabled: settings.startEnabled === false })}
              assets={settings.startImages}
              disabled={disabled}
              uploadImages={uploadImages}
              removeImage={removeImage}
              disabledIds={disabledIds}
              onToggleImage={toggleImage}
              t={t}
            >
              <div className="embedding-column-fields">
                {!slotContent && explicitChoiceAllowed && (
                  <>
                    <Select
                      aria-label={t('chooseStartImage')}
                      value={settings.selectedStartImageId ?? 'random'}
                      disabled={disabled}
                      options={[
                        { value: 'random', label: t('imageSelectionRandom') },
                        ...settings.startImages
                          .filter(asset => !disabledIds.has(asset.id))
                          .map(asset => ({ value: asset.id, label: asset.fileName }))
                      ]}
                      onChange={id => update({ selectedStartImageId: id === 'random' ? null : id })}
                    />
                    {selectionError === 'start' && (
                      <Alert color="warning" variant="soft" live="alert">
                        {t('imageUnavailable')}
                      </Alert>
                    )}
                  </>
                )}

                <div className="field-group start-duration-field">
                  <div className="start-duration-row">
                    <RadioGroup
                      className="fit-mode-pictos"
                      variant="pictos"
                      label={t('startImageDuration')}
                      value={settings.startDurationMode === 'one-frame' ? 'one-frame' : 'custom'}
                      disabled={disabled}
                      onChange={startDurationMode => update({ startDurationMode })}
                      options={[
                        {
                          value: 'one-frame',
                          label: t('startDurationOneFrame'),
                          icon: (
                            <ImageIcon
                              size={ICON_SIZE}
                              strokeWidth={ICON_STROKE}
                              aria-hidden="true"
                            />
                          )
                        },
                        {
                          value: 'custom',
                          label: t('customDuration'),
                          icon: (
                            <Timer size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
                          )
                        }
                      ]}
                    />
                    {settings.startDurationMode === 'custom' && (
                      <>
                        <Input
                          className="custom-duration-input"
                          width="narrow"
                          size="sm"
                          suffix={t('millisecondsUnit')}
                          type="text"
                          inputMode="numeric"
                          placeholder="100"
                          value={customStartMs}
                          disabled={disabled}
                          aria-label={t('customStartDurationInput')}
                          invalid={Boolean(customStartMs) && !customStartMsValid}
                          onChange={event => {
                            const value = event.target.value;
                            setCustomStartMs(value);
                            const ms = parseMillisecondsInput(value);
                            if (ms !== null) update({ customStartDurationMs: ms }, true);
                          }}
                        />
                        <Collapse open={!customStartMsValid}>
                          <span className="soty-field-error">
                            {t('invalidCustomStartDuration')}
                          </span>
                        </Collapse>
                      </>
                    )}
                  </div>
                  <span className="optimal-summary">
                    {`${t('duration')}: `}
                    {settings.startDurationMode === 'one-frame'
                      ? t('startDurationOneFrame')
                      : `${settings.customStartDurationMs} ${t('millisecondsUnit')}`}
                  </span>
                </div>
              </div>
            </ImageColumn>
            <ImageColumn
              slot="end"
              content={slotContent?.end}
              title={endVideoMode ? t('endVideoTitle') : t('endImageTitle')}
              description={t('endImageDescription')}
              slotEnabled={settings.endEnabled !== false}
              onToggleSlot={() => update({ endEnabled: settings.endEnabled === false })}
              assets={settings.endImages}
              videoTail={
                videoTail && uploadEndVideos && removeEndVideo
                  ? {
                      videos: settings.endVideos ?? [],
                      active: endVideoMode,
                      upload: uploadEndVideos,
                      remove: removeEndVideo
                    }
                  : undefined
              }
              disabled={disabled}
              uploadImages={uploadImages}
              removeImage={removeImage}
              disabledIds={disabledIds}
              onToggleImage={toggleImage}
              t={t}
            >
              <div className="embedding-column-fields">
                {videoTail && uploadEndVideos && removeEndVideo && !slotContent && (
                  <SegmentedControl
                    label={t('endKindLabel')}
                    size="sm"
                    value={endVideoMode ? 'video' : 'image'}
                    disabled={disabled}
                    options={[
                      { value: 'image', label: t('endKindImage') },
                      { value: 'video', label: t('endKindVideo') }
                    ]}
                    // 'image' is the default, so choosing it removes the key (old agents read none).
                    onChange={kind => update({ endKind: kind })}
                  />
                )}
                {!slotContent && explicitChoiceAllowed && !endVideoMode && (
                  <>
                    <Select
                      aria-label={t('chooseEndImage')}
                      value={settings.selectedEndImageId ?? 'random'}
                      disabled={disabled}
                      options={[
                        { value: 'random', label: t('imageSelectionRandom') },
                        ...settings.endImages
                          .filter(asset => !disabledIds.has(asset.id))
                          .map(asset => ({ value: asset.id, label: asset.fileName }))
                      ]}
                      onChange={id => update({ selectedEndImageId: id === 'random' ? null : id })}
                    />
                    {selectionError === 'end' && (
                      <Alert color="warning" variant="soft" live="alert">
                        {t('imageUnavailable')}
                      </Alert>
                    )}
                  </>
                )}

                <div className="field-group final-duration-field">
                  <div className="start-duration-row">
                    <RadioGroup
                      className="fit-mode-pictos"
                      variant="pictos"
                      label={t('finalImageDuration')}
                      value={settings.finalDurationMode}
                      disabled={disabled}
                      onChange={finalDurationMode => update({ finalDurationMode })}
                      options={[
                        ...(
                          [
                            ['random-30-40', t('randomDuration30To40'), '30–40'],
                            ['random-40-50', t('randomDuration40To50'), '40–50'],
                            ['random-50-60', t('randomDuration50To60'), '50–60']
                          ] as const
                        ).map(([value, label, range]) => ({
                          value,
                          label,
                          short: (
                            <>
                              <Dices size={16} strokeWidth={ICON_STROKE} aria-hidden="true" />
                              <span>{range}</span>
                            </>
                          )
                        })),
                        {
                          value: 'custom' as const,
                          label: t('customDuration'),
                          icon: (
                            <Timer size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
                          )
                        }
                      ]}
                    />
                    {settings.finalDurationMode === 'custom' && (
                      <>
                        <Input
                          className="custom-duration-input"
                          width="narrow"
                          size="sm"
                          suffix={t('minutesUnit')}
                          type="text"
                          inputMode="numeric"
                          placeholder="54"
                          value={customTime}
                          disabled={disabled}
                          aria-label={t('customDurationInput')}
                          invalid={Boolean(customTime) && !customTimeValid}
                          onChange={event => {
                            const value = event.target.value;
                            setCustomTime(value);
                            const seconds = parseMinutesInput(value);
                            if (seconds !== null)
                              update({ customFinalDurationSeconds: seconds }, true);
                          }}
                        />
                      </>
                    )}
                  </div>
                  <Collapse open={!customTimeValid}>
                    <span className="soty-field-error">{t('invalidCustomDuration')}</span>
                  </Collapse>
                  <span className="optimal-summary">
                    {`${t('duration')}: `}
                    {settings.finalDurationMode === 'custom'
                      ? `${Math.round(settings.customFinalDurationSeconds / 60)} ${t('minutesUnit')}`
                      : t(
                          settings.finalDurationMode === 'random-30-40'
                            ? 'randomDuration30To40'
                            : settings.finalDurationMode === 'random-50-60'
                              ? 'randomDuration50To60'
                              : 'randomDuration40To50'
                        )}
                  </span>
                </div>
              </div>
            </ImageColumn>
          </div>

          {!slotContent &&
            !endVideoMode &&
            !settings.startImages.length &&
            !settings.endImages.length && (
              <Alert
                className="embedding-empty-warning"
                color="warning"
                variant="soft"
                live="alert"
              >
                {t('embeddingNeedsImage')}
              </Alert>
            )}
        </div>
      </Collapse>
    </div>
  );
}

function ImageColumn({
  slot,
  title,
  description,
  slotEnabled,
  onToggleSlot,
  assets,
  videoTail,
  disabled,
  uploadImages,
  removeImage,
  disabledIds,
  onToggleImage,
  children,
  content,
  t
}: {
  videoTail?: VideoTailProps;
  slotEnabled: boolean;
  onToggleSlot: () => void;
  slot: ImageSlot;
  /** Replaces the drop area when the pictures live elsewhere than this machine. */
  content?: React.ReactNode;
  title: string;
  description: string;
  assets: ImageAsset[];
  disabled: boolean;
  uploadImages: (slot: ImageSlot, files: File[]) => Promise<void>;
  removeImage: (slot: ImageSlot, id: string) => Promise<void>;
  disabledIds?: ReadonlySet<string>;
  onToggleImage?: (id: string) => void;
  t: Translate;
  children?: React.ReactNode;
}) {
  // The whole panel is the drop target, not just the tile grid: a file let go
  // over the heading, the duration row or the empty space below the tiles
  // belongs to this gallery just as much as one dropped on the '+' tile.
  const panel = useRef<HTMLElement>(null);
  const [dragging, setDragging] = useState(false);
  return (
    <section
      className={`image-column ${dragging ? 'is-dragging' : ''}`.trim()}
      aria-label={title}
      ref={panel}
    >
      <div className="image-column-heading">
        <Switch
          className="feature-switch slot-feature-switch"
          checked={slotEnabled}
          aria-label={title}
          onChange={onToggleSlot}
        />
        <h3>{title}</h3>
        <HelpTip label={description}>{description}</HelpTip>
      </div>
      <Collapse open={slotEnabled}>
        <div className="image-column-body">
          {children}
          {content !== undefined ? (
            content
          ) : (
            <ImageDropArea
              slot={slot}
              assets={assets}
              videoTail={videoTail}
              dropTarget={panel}
              onDraggingChange={setDragging}
              disabled={disabled}
              uploadImages={uploadImages}
              removeImage={removeImage}
              disabledIds={disabledIds}
              onToggleImage={onToggleImage}
              t={t}
            />
          )}
        </div>
      </Collapse>
    </section>
  );
}

/** What the end slot needs to hold videos beside pictures (086). */
interface VideoTailProps {
  videos: VideoAsset[];
  /** The grid shows the videos instead of the pictures. */
  active: boolean;
  upload: (files: File[]) => Promise<void>;
  remove: (id: string) => Promise<void>;
}

export function ImageDropArea({
  slot,
  assets,
  videoTail,
  disabled,
  uploadImages,
  removeImage,
  disabledIds,
  onToggleImage,
  dropTarget,
  onDraggingChange,
  t
}: {
  slot: ImageSlot;
  assets: ImageAsset[];
  videoTail?: VideoTailProps;
  disabled: boolean;
  /** When given, this element — not the tile grid — receives the drop. */
  dropTarget?: RefObject<HTMLElement | null>;
  onDraggingChange?: (dragging: boolean) => void;
  uploadImages: (slot: ImageSlot, files: File[]) => Promise<void>;
  removeImage: (slot: ImageSlot, id: string) => Promise<void>;
  disabledIds?: ReadonlySet<string>;
  onToggleImage?: (id: string) => void;
  t: Translate;
}) {
  const picker = useRef<FileTriggerHandle>(null);
  // Scrolling is switched on only when the tiles actually overflow two rows,
  // so a short gallery never swallows the page's wheel events.
  const scrollHost = useRef<HTMLDivElement>(null);
  const [scrollable, setScrollable] = useState(false);
  // Measured from the grid's own height against the host's two-row cap, so the
  // answer never depends on the state it is about to set — the earlier version
  // compared the host's scroll height with its client height, which stayed
  // equal once scrolling was on and left it stuck there.
  useLayoutEffect(() => {
    const host = scrollHost.current;
    const grid = host?.firstElementChild as HTMLElement | null;
    if (!host || !grid) return;
    const measure = () => {
      const cap = Number.parseFloat(getComputedStyle(host).maxHeight);
      if (!Number.isFinite(cap)) return;
      setScrollable(grid.getBoundingClientRect().height > cap + 1);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(host);
    observer.observe(grid);
    window.addEventListener('resize', measure);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', measure);
    };
  });
  const dragDepth = useRef(0);
  const [dragging, setDragging] = useState(false);
  const [busy, setBusy] = useState(false);
  const [errorKey, setErrorKey] = useState<TranslationKey | null>(null);
  useEffect(() => {
    if (!errorKey) return;
    const timeout = window.setTimeout(() => setErrorKey(null), 2000);
    return () => window.clearTimeout(timeout);
  }, [errorKey]);

  const choose = () => {
    if (disabled || busy) return;
    picker.current?.open();
  };
  const accept = async (files: File[]) => {
    if (!files.length || disabled || busy) return;
    const videos = videoTail ? files.filter(isSupportedVideoFile) : [];
    const pictures = files.filter(file => !videos.includes(file));
    if (pictures.some(file => !isSupportedImageFile(file))) {
      setErrorKey('unsupportedImageFormat');
      return;
    }
    setBusy(true);
    setErrorKey(null);
    try {
      // A mixed set sorts itself: each kind goes to its own list.
      if (pictures.length) await uploadImages(slot, pictures);
      if (videos.length && videoTail) await videoTail.upload(videos);
    } catch (error) {
      setErrorKey(imageErrorKey(error));
    } finally {
      setBusy(false);
    }
  };
  const acceptRef = useRef(accept);
  acceptRef.current = accept;
  useEffect(() => {
    const host = dropTarget?.current;
    if (!host) return;
    const depth = { value: 0 };
    const setActive = (active: boolean) => {
      setDragging(active);
      onDraggingChange?.(active);
    };
    const over = (event: Event) => event.preventDefault();
    const enter = (event: Event) => {
      event.preventDefault();
      depth.value += 1;
      setActive(true);
    };
    const leave = () => {
      depth.value = Math.max(0, depth.value - 1);
      if (!depth.value) setActive(false);
    };
    const drop = (event: Event) => {
      event.preventDefault();
      depth.value = 0;
      setActive(false);
      const files = (event as globalThis.DragEvent).dataTransfer?.files;
      void acceptRef.current(Array.from(files ?? []));
    };
    host.addEventListener('dragenter', enter);
    host.addEventListener('dragover', over);
    host.addEventListener('dragleave', leave);
    host.addEventListener('drop', drop);
    return () => {
      host.removeEventListener('dragenter', enter);
      host.removeEventListener('dragover', over);
      host.removeEventListener('dragleave', leave);
      host.removeEventListener('drop', drop);
      onDraggingChange?.(false);
    };
  }, [dropTarget, onDraggingChange]);
  const onDragEnter = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    if (disabled || busy) return;
    dragDepth.current++;
    setDragging(true);
  };
  const onDragLeave = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    dragDepth.current = Math.max(0, dragDepth.current - 1);
    if (!dragDepth.current) setDragging(false);
  };
  const onDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    dragDepth.current = 0;
    setDragging(false);
    void accept(Array.from(event.dataTransfer.files));
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!['Enter', ' '].includes(event.key)) return;
    event.preventDefault();
    choose();
  };
  const remove = async (id: string) => {
    if (disabled || busy) return;
    setBusy(true);
    setErrorKey(null);
    try {
      if (videoTail?.active) await videoTail.remove(id);
      else await removeImage(slot, id);
    } catch (error) {
      setErrorKey(imageErrorKey(error));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div
      className={`image-drop-wrapper ${dragging ? 'is-dragging' : ''}`}
      onDragEnter={dropTarget ? undefined : onDragEnter}
      onDragOver={dropTarget ? undefined : event => event.preventDefault()}
      onDragLeave={dropTarget ? undefined : onDragLeave}
      onDrop={dropTarget ? undefined : onDrop}
    >
      {/* The add tile opens the inventory's picker through its handle (070 T036). */}
      <FileTrigger
        ref={picker}
        acceptedFileTypes={[
          'image/png',
          'image/jpeg',
          'image/webp',
          '.png',
          '.jpg',
          '.jpeg',
          '.webp',
          ...(videoTail ? ['video/*', ...RESTITCH_TAIL_VIDEO_EXTENSIONS] : [])
        ]}
        label={slot === 'start' ? t('chooseStartImage') : t('chooseEndImage')}
        onSelect={files => void accept(files)}
      />
      <div
        className={`image-grid-scroll ${scrollable ? 'is-scrollable' : ''}`.trim()}
        ref={scrollHost}
      >
        <div
          className={`image-grid ${dragging ? 'is-dragging' : ''} ${errorKey ? 'has-error' : ''}`}
          role="group"
          aria-label={
            slot === 'start'
              ? t('startImageTitle')
              : videoTail?.active
                ? t('endVideoTitle')
                : t('endImageTitle')
          }
        >
          {videoTail?.active
            ? videoTail.videos.map(video => (
                <div
                  className={`selected-image-tile is-video ${
                    disabledIds?.has(video.id) ? 'is-inactive' : 'is-active'
                  }`}
                  key={video.id}
                  title={disabledIds?.has(video.id) ? t('imageInactiveHint') : t('imageActiveHint')}
                  role={onToggleImage ? 'button' : undefined}
                  tabIndex={onToggleImage && !disabled ? 0 : undefined}
                  aria-pressed={onToggleImage ? !disabledIds?.has(video.id) : undefined}
                  onClick={() => {
                    if (!disabled && onToggleImage) onToggleImage(video.id);
                  }}
                  data-inactive-label={t('imageInactiveBadge')}
                  onKeyDown={event => {
                    if (!onToggleImage || disabled) return;
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault();
                      onToggleImage(video.id);
                    }
                  }}
                >
                  <div className="selected-video-body">
                    <Video size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
                    <strong>{video.fileName}</strong>
                  </div>
                  <IconButton
                    className="selected-image-action is-delete"
                    label={t('deleteImage')}
                    disabled={disabled || busy}
                    onClick={event => {
                      event.stopPropagation();
                      void remove(video.id);
                    }}
                  >
                    <X size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
                  </IconButton>
                  <span>{formatVideoDuration(video.durationSeconds)}</span>
                </div>
              ))
            : null}
          {videoTail?.active && !videoTail.videos.length && (
            <div className="selected-image-tile is-video is-builtin">
              <div className="selected-video-body">
                <Video size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
                <strong>{t('teamRestitchBuiltinVideoName')}</strong>
              </div>
            </div>
          )}
          {(videoTail?.active ? [] : assets).map(asset => (
            <div
              className={`selected-image-tile ${
                disabledIds?.has(asset.id) ? 'is-inactive' : 'is-active'
              }`}
              key={asset.id}
              title={disabledIds?.has(asset.id) ? t('imageInactiveHint') : t('imageActiveHint')}
              role={onToggleImage ? 'button' : undefined}
              tabIndex={onToggleImage && !disabled ? 0 : undefined}
              aria-pressed={onToggleImage ? !disabledIds?.has(asset.id) : undefined}
              onClick={() => {
                if (!disabled && onToggleImage) onToggleImage(asset.id);
              }}
              data-inactive-label={t('imageInactiveBadge')}
              onKeyDown={event => {
                if (!onToggleImage || disabled) return;
                if (event.key === 'Enter' || event.key === ' ') {
                  event.preventDefault();
                  onToggleImage(asset.id);
                }
              }}
            >
              <AssetThumbnail id={asset.id} fileName={asset.fileName} />

              <IconButton
                className="selected-image-action is-delete"
                label={t('deleteImage')}
                disabled={disabled || busy}
                onClick={event => {
                  event.stopPropagation();
                  void remove(asset.id);
                }}
              >
                <X size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
              </IconButton>
              <span>
                {asset.width}×{asset.height}
              </span>
            </div>
          ))}
          <div
            className={`image-drop-zone image-add-tile ${disabled ? 'is-disabled' : ''}`}
            role="button"
            title={`${t('addImage')} · ${t('imageFormats')}`}
            aria-label={t('addImage')}
            tabIndex={!disabled ? 0 : -1}
            aria-disabled={disabled}
            onClick={choose}
            onKeyDown={onKeyDown}
          >
            <div className="image-drop-message is-minimal">
              {busy ? <Spinner /> : <Plus size={ICON_SIZE} strokeWidth={ICON_STROKE} />}
            </div>
          </div>
        </div>
      </div>
      <div className="image-grid-error" aria-live="polite">
        {errorKey && (
          <strong className="soty-field-error" role="alert">
            {t(errorKey)}
          </strong>
        )}
      </div>
    </div>
  );
}

export function isSupportedImageFile(file: Pick<File, 'name' | 'type'>) {
  const extension = file.name.slice(file.name.lastIndexOf('.')).toLowerCase();
  return supportedExtensions.has(extension) && (!file.type || supportedMimeTypes.has(file.type));
}

export function isSupportedVideoFile(file: Pick<File, 'name' | 'type'>) {
  const extension = file.name.slice(file.name.lastIndexOf('.')).toLowerCase();
  return videoExtensions.has(extension) && (!file.type || file.type.startsWith('video/'));
}

/** mm:ss, or h:mm:ss from an hour on; a duration the agent could not read shows a dash. */
export function formatVideoDuration(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds) || seconds < 0) return '—';
  const total = Math.round(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const sec = String(total % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
}

export function parseMinutesInput(value: string): number | null {
  const trimmed = value.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const minutes = Number(trimmed);
  const total = minutes * 60;
  return minutes > 0 && total <= MAX_CUSTOM_FINAL_IMAGE_DURATION_SECONDS ? total : null;
}

export function formatMinutesInput(seconds: number) {
  return String(Math.max(1, Math.round(seconds / 60)));
}

export function parseMillisecondsInput(value: string): number | null {
  const trimmed = value.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const milliseconds = Number(trimmed);
  return milliseconds >= MIN_CUSTOM_START_IMAGE_DURATION_MS &&
    milliseconds <= MAX_CUSTOM_START_IMAGE_DURATION_MS
    ? milliseconds
    : null;
}

function imageErrorKey(error: unknown): TranslationKey {
  const code = error instanceof Error ? error.message : '';
  const errors: Record<string, TranslationKey> = {
    IMAGE_UNSUPPORTED_FORMAT: 'unsupportedImageFormat',
    IMAGE_DAMAGED: 'damagedImage',
    IMAGE_TOO_LARGE: 'imageTooLarge',
    VIDEO_TOO_LARGE: 'imageTooLarge',
    IMAGE_UNAVAILABLE: 'imageUnavailable',
    IMAGE_IMPORT_FAILED: 'imageUploadFailed',
    CONNECTION_FAILED: 'connectionFailed'
  };
  return errors[code] ?? 'imageUploadFailed';
}

function FieldLabel({ label, tooltip }: { label: string; tooltip?: string }) {
  return (
    <div className="field-label">
      <span>{label}</span>
      {tooltip && <HelpTip label={tooltip}>{tooltip}</HelpTip>}
    </div>
  );
}

/**
 * The thumbnail, fetched with a capability ticket rather than the session token.
 *
 * A ticket has to be asked for, so the URL arrives a moment after the row does.
 * Rendering nothing until then is what the component did anyway while the image
 * loaded — there is no new state here, only a slightly earlier one.
 */
function AssetThumbnail({ id, fileName }: { id: string; fileName: string }) {
  const url = useSubresourceUrl(imageContentPath(id));
  if (!url) return null;
  return <img src={url} alt={fileName} />;
}
