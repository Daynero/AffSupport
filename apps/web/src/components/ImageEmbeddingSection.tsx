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
  finalImageDurationRange,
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
  RestitchDurationControl,
  Select,
  Spinner,
  Switch,
  type FileTriggerHandle,
  type RestitchDurationValue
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
  fitElsewhere = false,
  durationRange = false,
  duration,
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
  /** The stitcher draws the fit choice in its own first row. */
  fitElsewhere?: boolean;
  /** The agent takes an arbitrary from–to range; without it a random length is a centre ±5. */
  durationRange?: boolean;
  /** The stitcher keeps its final length in its own settings. */
  duration?: FinalDurationBinding;
  t: Translate;
}) {
  const [customStartMs, setCustomStartMs] = useState(() => String(settings.customStartDurationMs));
  useEffect(() => {
    setCustomStartMs(String(settings.customStartDurationMs));
  }, [settings.customStartDurationMs]);
  const parsedCustomStartMs = parseMillisecondsInput(customStartMs);
  const customStartMsValid = parsedCustomStartMs !== null;
  const endVideoMode = videoTail && settings.endKind === 'video';
  const startDurationValid =
    !settings.startImages.length || settings.startDurationMode !== 'custom' || customStartMsValid;
  // In the video mode a stale explicit picture choice is not consulted at all: the shared pool
  // answers for an empty own list (FR-024).
  const selectionError = imageEmbeddingSelectionError(
    endVideoMode ? { ...settings, selectedEndImageId: null } : settings
  );
  useEffect(() => {
    onValidityChange(!settings.enabled || (startDurationValid && !selectionError));
  }, [settings.enabled, startDurationValid, selectionError, onValidityChange]);
  const finalDuration = duration ?? compressorDuration(settings, durationRange, update);
  const tail =
    videoTail && uploadEndVideos && removeEndVideo
      ? {
          videos: settings.endVideos ?? [],
          active: endVideoMode,
          activate: () => update({ endKind: 'video' }),
          upload: uploadEndVideos,
          remove: removeEndVideo
        }
      : undefined;
  const endEnabled = settings.endEnabled !== false;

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
          {(optional || !fitElsewhere) && (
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
              {!fitElsewhere && (
                <EmbeddingFitField settings={settings} disabled={disabled} update={update} t={t} />
              )}
            </div>
          )}
          <div className="embedding-tail-row">
            <ImageColumn
              slot="start"
              title={t('embeddingStartTitle')}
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
                {explicitChoiceAllowed && (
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
              title={t('endKindLabel')}
              description={t('endImageDescription')}
              slotEnabled={endEnabled}
              onToggleSlot={() => update({ endEnabled: !endEnabled })}
              heading={
                tail && (
                  <SegmentedControl
                    label={t('endKindLabel')}
                    size="sm"
                    value={endVideoMode ? 'video' : 'image'}
                    disabled={disabled || !endEnabled}
                    options={[
                      { value: 'image', label: t('endKindImage') },
                      { value: 'video', label: t('endKindVideo') }
                    ]}
                    onChange={kind => update({ endKind: kind })}
                  />
                )
              }
              assets={settings.endImages}
              videoTail={tail}
              disabled={disabled}
              uploadImages={uploadImages}
              removeImage={removeImage}
              disabledIds={disabledIds}
              onToggleImage={toggleImage}
              footer={endVideoMode && <p className="embedding-hint">{t('endVideoRule')}</p>}
              t={t}
            >
              <div className="embedding-column-fields">
                {explicitChoiceAllowed && !endVideoMode && (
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
              </div>
            </ImageColumn>
            <section
              className="image-column embedding-duration-group"
              aria-label={t('finalDurationTitle')}
            >
              <div className="image-column-heading">
                <h3>{t('finalDurationTitle')}</h3>
              </div>
              <Collapse open={endEnabled}>
                <RestitchDurationControl
                  value={onScale(finalDuration.value)}
                  disabled={disabled}
                  labels={{
                    duration: t('finalDurationTitle'),
                    range: t('durationRandom'),
                    exact: t('durationExact'),
                    unit: t('minutesUnit')
                  }}
                  onChange={finalDuration.onChange}
                />
              </Collapse>
            </section>
          </div>

          {!endVideoMode && !settings.startImages.length && !settings.endImages.length && (
            <Alert className="embedding-empty-warning" color="warning" variant="soft" live="alert">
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
  heading,
  footer,
  t
}: {
  heading?: React.ReactNode;
  footer?: React.ReactNode;
  videoTail?: VideoTailProps;
  slotEnabled: boolean;
  onToggleSlot: () => void;
  slot: ImageSlot;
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
        {heading}
      </div>
      <Collapse open={slotEnabled}>
        <div className="image-column-body">
          {children}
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
          {footer}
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
  /** A dropped video means the person wants a video end. */
  activate: () => void;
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
      if (videos.length && videoTail) {
        // The mode follows a video that arrived: a refused file must not take the picture away.
        let active = videoTail.active;
        for (const video of videos) {
          await videoTail.upload([video]);
          if (!active) videoTail.activate();
          active = true;
        }
      }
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
    VIDEO_TOO_LARGE: 'endVideoTooLarge',
    VIDEO_UNSUPPORTED_FORMAT: 'endVideoUnsupported',
    VIDEO_DAMAGED: 'endVideoUnsupported',
    VIDEO_UNAVAILABLE: 'endVideoGone',
    VIDEO_MISSING: 'endVideoGone',
    VIDEO_IMPORT_FAILED: 'endVideoUploadFailed',
    TOOL_UNAVAILABLE: 'errorToolUnavailable',
    IMAGE_UNAVAILABLE: 'imageUnavailable',
    IMAGE_IMPORT_FAILED: 'imageUploadFailed',
    CONNECTION_FAILED: 'connectionFailed'
  };
  return errors[code] ?? 'imageUploadFailed';
}

export interface FinalDurationBinding {
  value: RestitchDurationValue;
  onChange: (value: RestitchDurationValue) => void;
}

/** The compressor's own final length; an older agent gets the centre of a range only. */
export function compressorDuration(
  settings: ImageEmbeddingSettings,
  durationRange: boolean,
  update: (patch: ImageEmbeddingSettingsPatch) => void
): FinalDurationBinding {
  return {
    value: {
      finalDurationMode: settings.finalDurationMode,
      customFinalDurationSeconds: settings.customFinalDurationSeconds,
      finalDurationRangeSeconds: durationRange
        ? (settings.finalDurationRangeSeconds ?? undefined)
        : undefined
    },
    onChange: next =>
      update({
        finalDurationMode: next.finalDurationMode,
        customFinalDurationSeconds:
          next.customFinalDurationSeconds ?? settings.customFinalDurationSeconds,
        ...(durationRange
          ? { finalDurationRangeSeconds: next.finalDurationRangeSeconds ?? null }
          : {})
      })
  };
}

/** An older build allowed any number of minutes; the slider's scale ends at an hour. */
export function onScale(value: RestitchDurationValue): RestitchDurationValue {
  const seconds = value.customFinalDurationSeconds;
  return seconds && seconds > 3600 ? { ...value, customFinalDurationSeconds: 3600 } : value;
}

/** The shortest and longest final part this choice can produce, in seconds. */
export function finalDurationBounds(value: RestitchDurationValue): readonly [number, number] {
  const { finalDurationMode: mode, customFinalDurationSeconds: custom } = value;
  if (mode === 'custom') return [custom ?? 0, custom ?? 0];
  if (mode === 'random-centered' && value.finalDurationRangeSeconds)
    return value.finalDurationRangeSeconds;
  return finalImageDurationRange(mode, custom ?? undefined);
}

/** «video · 40–50 min», for the folded settings header. */
export function finalDurationSummary(t: Translate, video: boolean, value: RestitchDurationValue) {
  const [from, to] = finalDurationBounds(value).map(seconds => Math.round(seconds / 60));
  const minutes = from === to ? `${from}` : `${from}–${to}`;
  const kind = t(video ? 'endKindVideo' : 'endKindImage').toLocaleLowerCase();
  return `${kind} · ${minutes} ${t('minutesUnit')}`;
}

export function EmbeddingFitField({
  settings,
  disabled,
  update,
  t
}: {
  settings: ImageEmbeddingSettings;
  disabled: boolean;
  update: (patch: ImageEmbeddingSettingsPatch) => void;
  t: Translate;
}) {
  return (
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
            icon: <Minimize2 size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
          },
          {
            value: 'stretch',
            label: t('fitStretch'),
            icon: <UnfoldVertical size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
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
