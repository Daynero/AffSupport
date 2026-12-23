import { ChevronDown, FolderOpen, Monitor, Upload, X } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import {
  CATALOG_VARIANT_COUNT_MAX,
  CATALOG_VIDEO_R2_LIMITS,
  balanceCopies,
  dragCopies,
  evenCopies,
  maxCopiesFor,
  setCopies,
  classifyMaterial,
  launchAutoCreativeLabel,
  launchCreativeAlias,
  normalizeLaunchSub,
  removeCreative,
  type LaunchCreative,
  type LaunchCreativeKind,
  type LaunchSourceSnapshot,
  type LaunchDraft
} from '@video-compressor/shared';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons.js';
import { MaterialPreview } from '../preview/MaterialPreview.js';
import { TaskAttachmentPicker } from '../tasks/TaskAttachmentPicker.js';
import { isR2Space, spaceMaterialOf } from '../../api/space-storage.js';
import {
  Button,
  DropdownMenu,
  FileTrigger,
  FormField,
  IconButton,
  type FileTriggerHandle
} from '../../components/ui/index.js';
import { creativeSelectKey, useI18n } from '../../i18n.js';
import { useCreativePictures } from './creativePictures.js';
import { privateCacheEpoch, usePrivateCacheEpoch } from '../private-cache-scope.js';
import { teamErrorMessageFor } from '../errors.js';
import { useOptionalToasts } from '../../components/toast.js';
import {
  LaunchCreativeLabelField,
  LaunchCreativeRow,
  LaunchCreativeShareRow,
  LaunchCreativeThumbnail
} from './LaunchCreativeList.js';
import { MaterialTagChips } from '../labels/MaterialTagChips';
import {
  addPickedCreatives,
  creativesPatch,
  draftCreatives,
  type PickedCreative
} from './launchCreatives.js';
import {
  useCreativeUploads,
  type CreativePickError,
  type CreativeUploads
} from './useCreativeUploads.js';

function kindOf(category: string | null | undefined): LaunchCreativeKind | null {
  return category === 'video' || category === 'image' ? category : null;
}

/**
 * One drop target and one source menu. A catalog Launch collects any number of
 * creatives of one kind (videos or images); "other" keeps one creative. Full
 * media is opened only on an explicit preview.
 */
export function LaunchCreativePicker({
  teamId,
  config,
  sources,
  onChange,
  disabled,
  onBusyChange,
  uploads,
  submitted = false,
  compact = false
}: {
  teamId: string;
  config: LaunchDraft;
  sources?: LaunchSourceSnapshot | null;
  onChange: (patch: LaunchDraft) => void;
  disabled: boolean;
  onBusyChange?: (busy: boolean) => void;
  /** Uploads owned outside the form, which outlive it; without them the form owns its own. */
  uploads?: CreativeUploads;
  submitted?: boolean;
  compact?: boolean;
}) {
  const { t, language } = useI18n();
  const id = useId();
  const fileInput = useRef<FileTriggerHandle>(null);
  const menuAnchor = useRef<HTMLButtonElement>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const menuWasOpen = useRef(false);
  const [previewId, setPreviewId] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [error, setError] = useState<CreativePickError | null>(null);
  const [names, setNames] = useState<Record<string, string>>({});
  const [touchedAliases, setTouchedAliases] = useState<Set<string>>(new Set());
  const catalogMode = config.method === 'catalog';
  const videoTooLarge = (kind: LaunchCreativeKind | null, bytes?: number | null) =>
    catalogMode &&
    isR2Space(teamId) &&
    kind === 'video' &&
    typeof bytes === 'number' &&
    bytes > CATALOG_VIDEO_R2_LIMITS.maxObjectBytes;
  const creatives = draftCreatives(config);
  const kind: LaunchCreativeKind | null =
    config.creativeKind ??
    (creatives.length > 0 ? (sources?.materialType ?? (catalogMode ? 'video' : null)) : null);
  const epoch = usePrivateCacheEpoch();
  const scope = `${epoch}:${teamId}:${config.materialId ?? ''}:${config.method}:${disabled}`;
  const authority = useRef({ scope, revision: 0 });
  if (authority.current.scope !== scope) {
    authority.current = { scope, revision: authority.current.revision + 1 };
  }
  const mounted = useRef(true);
  // The latest draft, so a long upload adds to what is there when it finishes.
  const latest = useRef(config);
  latest.current = config;
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    setPreviewId(null);
    setMenuOpen(false);
    setDragging(false);
    setError(null);
  }, [scope]);
  const pictures = useCreativePictures(
    teamId,
    creatives.map(creative => creative.materialId),
    kind
  );
  const thumbnailFor = pictures.picture;
  const currentRevision = authority.current.revision;
  const allowed = (revision: number, actorEpoch = epoch) =>
    mounted.current &&
    !disabled &&
    revision === authority.current.revision &&
    actorEpoch === privateCacheEpoch();

  /** Every picked file must be of one kind, and of the kind already chosen. */
  const admissible = (
    picked: ReadonlyArray<{ kind: LaunchCreativeKind | null; sizeBytes?: number | null }>
  ) => {
    if (picked.some(item => videoTooLarge(item.kind, item.sizeBytes)))
      return { ok: false as const, error: { kind: 'oversize' as const } };
    const kinds = new Set(picked.map(item => item.kind));
    if (kinds.has(null)) return { ok: false as const, error: { kind: 'selection' as const } };
    if (kinds.size > 1 || (kind && creatives.length > 0 && !kinds.has(kind)))
      return { ok: false as const, error: { kind: 'mixed' as const } };
    if (!catalogMode && picked.length !== 1)
      return { ok: false as const, error: { kind: 'selection' as const } };
    if (catalogMode && creatives.length + picked.length > CATALOG_VARIANT_COUNT_MAX)
      return { ok: false as const, error: { kind: 'limit' as const } };
    return { ok: true as const, kind: [...kinds][0] as LaunchCreativeKind };
  };

  const add = (picked: PickedCreative[]) => {
    const { patch, refusal } = addPickedCreatives(latest.current, picked);
    if (patch) onChange(patch);
    return refusal;
  };
  const own = useCreativeUploads({ teamId, scope, ready: true, onArrived: add, onBusyChange });
  const transfer = uploads ?? own;
  const busy = transfer.transferring || transfer.held;

  const clearErrors = () => {
    setError(null);
    transfer.clearError();
  };

  const upload = (files: File[]) => {
    if (!allowed(currentRevision) || busy) return;
    const classified = files.map(file => ({
      file,
      sizeBytes: file.size,
      kind: kindOf(
        classifyMaterial({
          kind: 'file',
          mimeType: file.type,
          fileExtension: file.name.split('.').pop()
        }).category
      )
    }));
    const verdict = admissible(classified);
    if (!verdict.ok) {
      setError(verdict.error);
      return;
    }
    setMenuOpen(false);
    clearErrors();
    transfer.start(classified.map(({ file, kind: fileKind }) => ({ file, kind: fileKind! })));
  };

  const remove = (index: number) => {
    const draft = latest.current;
    const current = draftCreatives(draft);
    const next = removeCreative(current, index, draft.catalog?.productCount ?? current.length);
    clearErrors();
    onChange(creativesPatch(draft, next, next.length ? kind : null));
  };

  const toasts = useOptionalToasts();
  /** Every creative at once (owner, 25.11): one by one was fourteen presses of «×». Undoable. */
  const removeAll = () => {
    const draft = latest.current;
    const before = draftCreatives(draft);
    if (before.length === 0) return;
    clearErrors();
    onChange(creativesPatch(draft, [], null));
    toasts?.push({
      tone: 'info',
      text: t('launchCreativesRemovedAll', { count: before.length }),
      action: {
        label: t('teamUndo'),
        run: () => {
          if (draftCreatives(latest.current).length > 0) return;
          onChange(creativesPatch(latest.current, before, kind));
        }
      }
    });
  };

  const rename = (index: number, value: string) => {
    const draft = latest.current;
    const alias = value.replace(/\p{Zs}+/gu, '_');
    const current = draftCreatives(draft);
    setTouchedAliases(previous => new Set([...previous, current[index]!.materialId]));
    if (!catalogMode || current.length === 0) {
      onChange({ creativeAlias: alias });
      return;
    }
    const next = current.map((creative, at) => (at === index ? { ...creative, alias } : creative));
    onChange(creativesPatch(draft, next, kind));
  };

  const unavailable = disabled || busy;
  const selectionError = submitted && creatives.length === 0 ? t('launchesRequired') : undefined;
  const accept = catalogMode
    ? creatives.length > 0 && kind
      ? `${kind}/*`
      : 'video/*,image/*'
    : 'video/*,image/*';
  const shownError = error ?? transfer.error;
  const errorText =
    shownError === null
      ? null
      : shownError.kind === 'upload'
        ? teamErrorMessageFor(shownError.cause, t)
        : shownError.kind === 'mixed'
          ? t('launchCreativesMixed')
          : shownError.kind === 'duplicate'
            ? t('launchCreativeDuplicate')
            : shownError.kind === 'limit'
              ? t('launchCreativesLimit')
              : shownError.kind === 'oversize'
                ? t('launchCreativeVideoSizeLimit')
                : t('launchesOneFile');
  const previewed = creatives.find(creative => creative.materialId === previewId);
  const n = config.catalog?.productCount ?? creatives.length;
  const shareMax = maxCopiesFor(n, creatives.length);
  const evenSplit = evenCopies(n, creatives.length);
  const isEven = creatives.every((creative, index) => creative.copies === evenSplit[index]);
  const share = (next: LaunchCreative[]) => onChange(creativesPatch(latest.current, next, kind));
  const singleInvalid =
    creatives[0] !== undefined &&
    (submitted || touchedAliases.has(creatives[0].materialId)) &&
    !normalizeLaunchSub(creatives[0].alias);
  // One compact drop strip: it says it takes dropped files and opens the source menu.
  const compactDrop = catalogMode || creatives.length === 0;
  return (
    <FormField
      label={t(creatives.length > 1 ? 'launchesCreatives' : 'launchesCreative')}
      error={selectionError}
      className={compact ? 'launch-creative-picker-compact' : undefined}
    >
      <div
        // A compact row (quick catalogs) holds the creatives and the strip that takes more on one
        // line, as wide as the link above it (owner, 2026-12-05: «зону додавання в один ряд з крео»).
        className={
          compact
            ? 'launch-creative-picker-line flex min-w-0 items-center gap-2'
            : 'flex min-w-0 max-w-xl flex-col gap-2'
        }
        onDragOver={event => {
          if (event.dataTransfer.types?.includes('Files')) {
            event.preventDefault();
            event.dataTransfer.dropEffect = unavailable ? 'none' : 'copy';
            if (!unavailable) setDragging(true);
          }
        }}
        onDragLeave={event => {
          if (
            !(event.relatedTarget instanceof Node) ||
            !event.currentTarget.contains(event.relatedTarget)
          )
            setDragging(false);
        }}
        onDrop={event => {
          event.preventDefault();
          setDragging(false);
          if (!unavailable && event.dataTransfer.files.length)
            upload(Array.from(event.dataTransfer.files));
        }}
      >
        {compact && creatives.length > 0 && (
          // 079 US1.2: the chosen creatives stand in the row as thumbnails; more than fit scroll
          // sideways and the row keeps its height. A thumbnail opens the preview.
          <ul className="launch-creative-tiles" aria-label={t('launchesCreatives')}>
            {creatives.map((creative, index) => (
              <li key={creative.materialId} className="launch-creative-tile">
                <LaunchCreativeThumbnail
                  thumbnailUrl={thumbnailFor(creative.materialId)}
                  spriteUrl={pictures.sprite(creative.materialId)}
                  kind={kind}
                  disabled={false}
                  label={t('launchResultPreviewCreative', { name: creative.alias })}
                  onPreview={() => setPreviewId(creative.materialId)}
                />
                <span className="launch-creative-tile-name" title={creative.alias}>
                  {creative.alias}
                </span>
                <MaterialTagChips teamId={teamId} materialId={creative.materialId} limit={1} />
                {!unavailable && (
                  <IconButton
                    size="xs"
                    className="launch-creative-tile-remove"
                    label={t('launchCreativeRemoveOf', { name: creative.alias })}
                    onClick={() => remove(index)}
                  >
                    <X size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
                  </IconButton>
                )}
              </li>
            ))}
          </ul>
        )}
        {!compact && catalogMode && creatives.length > 0 && (
          <ul
            className="m-0 flex max-h-96 list-none flex-col gap-2 overflow-y-auto p-0"
            aria-label={t('launchesCreative')}
          >
            {creatives.map((creative, index) => (
              <LaunchCreativeShareRow
                key={creative.materialId}
                alias={creative.alias}
                kind={kind}
                thumbnailUrl={thumbnailFor(creative.materialId)}
                spriteUrl={pictures.sprite(creative.materialId)}
                copies={creative.copies}
                max={shareMax}
                shared={creatives.length > 1}
                disabled={unavailable}
                onPreview={() => setPreviewId(creative.materialId)}
                onDrag={value => share(dragCopies(draftCreatives(latest.current), index, value, n))}
                onType={value => share(setCopies(draftCreatives(latest.current), index, value, n))}
                onRemove={() => remove(index)}
                tags={<MaterialTagChips teamId={teamId} materialId={creative.materialId} />}
              />
            ))}
          </ul>
        )}
        <div
          className={
            compactDrop
              ? `launch-creative-drop flex min-h-10 min-w-0 items-center gap-2 rounded-md border border-dashed px-3 text-caption text-ink-muted ${
                  dragging ? 'border-secondary-border bg-secondary-soft' : 'border-neutral-border'
                }`
              : 'launch-creative-field'
          }
          data-dragging={dragging || undefined}
          data-busy={busy || undefined}
          data-disabled={(compactDrop && unavailable) || undefined}
          aria-busy={busy}
          // The whole drop zone opens «Обрати», not only its button (next QA 2026-11-21).
          // A pointer convenience: the button inside stays the one control for the
          // keyboard and for assistive technology, so the zone takes no role of its own.
          onPointerDownCapture={() => {
            menuWasOpen.current = menuOpen;
          }}
          onClick={event => {
            if (!compactDrop || unavailable || busy) return;
            // React bubbles events of a portalled child through its parent: a click inside the
            // creative picker dialog (opened from this zone) is not a press on the zone, and
            // used to reopen the source menu over the dialog.
            if (!(event.target instanceof Node) || !event.currentTarget.contains(event.target))
              return;
            if (event.target instanceof Element && event.target.closest('button, input, a')) return;
            // A press on the zone while the menu is up closes it, as the button does.
            if (!menuWasOpen.current) setMenuOpen(true);
          }}
        >
          {!compactDrop && creatives[0] && (
            <LaunchCreativeRow
              inputId={`${id}-alias-0`}
              alias={creatives[0].alias}
              kind={kind}
              thumbnailUrl={thumbnailFor(creatives[0].materialId)}
              spriteUrl={pictures.sprite(creatives[0].materialId)}
              disabled={unavailable}
              invalid={singleInvalid}
              onPreview={() => setPreviewId(creatives[0]!.materialId)}
              onRename={value => rename(0, value)}
              tags={<MaterialTagChips teamId={teamId} materialId={creatives[0].materialId} />}
            />
          )}
          {compactDrop && (
            <>
              <Upload size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
              <span className="launch-creative-drop-hint min-w-0 truncate">
                {busy
                  ? t('launchCreativeUploading')
                  : t(
                      !creatives.length
                        ? 'launchCreativeDropHint'
                        : // On one line beside the chips the long hint was cut to «Перетягніть ще фай…».
                          compact
                          ? 'launchCreativeDropMoreShort'
                          : 'launchCreativeDropMore'
                    )}
              </span>
            </>
          )}
          {!compact && catalogMode && creatives.length > 1 && (
            <Button
              size="sm"
              variant="ghost"
              className="ml-auto shrink-0"
              disabled={unavailable || isEven}
              onClick={() => share(balanceCopies(draftCreatives(latest.current), n))}
            >
              {t('launchDistributionBalance')}
            </Button>
          )}
          {!compact && catalogMode && creatives.length > 1 && (
            <Button
              size="sm"
              variant="ghost"
              color="error"
              className="shrink-0"
              disabled={unavailable}
              onClick={removeAll}
            >
              {t('launchCreativesRemoveAll')}
            </Button>
          )}
          <TaskAttachmentPicker
            key={`${epoch}:${teamId}:${catalogMode}`}
            teamId={teamId}
            title={t(catalogMode ? 'launchesSelectCreatives' : 'launchesSelectCreative')}
            confirmLabel={count =>
              catalogMode && count > 0
                ? t(creativeSelectKey(language, count), { count })
                : t('launchesSelectCreative')
            }
            single={!catalogMode}
            hideRestitchOutputs
            // A video and a picture cannot share a Launch: once one kind is ticked the other
            // is shown unavailable, not accepted and then refused with the whole choice.
            unavailableWith={(material, chosen) => {
              if (
                videoTooLarge(
                  kindOf(material.category),
                  material.sizeBytes ?? spaceMaterialOf(teamId, material.id)?.sizeBytes
                )
              )
                return t('launchCreativeVideoSizeLimit');
              if (!catalogMode || chosen.length === 0) return null;
              const first = kindOf(chosen[0]!.category);
              const own = kindOf(material.category);
              return first && own && first !== own ? t('launchCreativesMixed') : null;
            }}
            attachedMaterialIds={new Set(catalogMode ? creatives.map(c => c.materialId) : [])}
            accept={material => {
              if (material.kind !== 'file') return false;
              const category = kindOf(material.category);
              if (!category) return false;
              return !(catalogMode && creatives.length > 0 && kind && category !== kind);
            }}
            onAdd={items => {
              if (!allowed(currentRevision) || busy) return;
              const picked = items.map(item => ({
                id: item.id,
                name: item.name,
                kind: kindOf(item.category),
                sizeBytes: item.sizeBytes ?? spaceMaterialOf(teamId, item.id)?.sizeBytes
              }));
              // The browser's filter is fixed when it opens, so the set is checked again here.
              const verdict = admissible(picked);
              if (!verdict.ok) {
                setError(verdict.error);
                return;
              }
              clearErrors();
              setNames(previous => ({
                ...previous,
                ...Object.fromEntries(items.map(item => [item.id, item.name]))
              }));
              const refusal = add(
                picked.map(item => ({ id: item.id, name: item.name, kind: verdict.kind }))
              );
              if (refusal) setError({ kind: refusal });
            }}
            trigger={open => (
              <>
                <Button
                  ref={menuAnchor}
                  variant="ghost"
                  size={compactDrop ? 'sm' : 'md'}
                  className={
                    compactDrop
                      ? catalogMode && creatives.length > 1
                        ? 'shrink-0'
                        : 'ml-auto shrink-0'
                      : 'launch-creative-replace'
                  }
                  disabled={
                    unavailable || (catalogMode && creatives.length >= CATALOG_VARIANT_COUNT_MAX)
                  }
                  loading={busy}
                  aria-label={
                    compactDrop
                      ? t(
                          busy
                            ? 'launchCreativeUploading'
                            : creatives.length
                              ? 'launchCreativeAdd'
                              : 'launchCreativeChooseOrDrop'
                        )
                      : undefined
                  }
                  aria-haspopup="menu"
                  aria-expanded={menuOpen && !unavailable}
                  onClick={() => setMenuOpen(value => !value)}
                >
                  <span>
                    {compactDrop ? t('launchCreativeChoose') : t('launchCreativeReplace')}
                  </span>
                  <ChevronDown size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
                </Button>
                <DropdownMenu
                  open={menuOpen && !unavailable}
                  onClose={() => setMenuOpen(false)}
                  anchor={menuAnchor}
                  placement="bottom-start"
                  label={t('launchesSelectCreative')}
                  items={[
                    {
                      id: 'computer',
                      label: t('launchCreativeComputer'),
                      icon: <Monitor size={ICON_SIZE} strokeWidth={ICON_STROKE} />,
                      onSelect: () => {
                        if (allowed(currentRevision) && !busy) fileInput.current?.open();
                      }
                    },
                    {
                      id: 'workspace',
                      label: t('launchCreativeWorkspace'),
                      icon: <FolderOpen size={ICON_SIZE} strokeWidth={ICON_STROKE} />,
                      onSelect: () => {
                        if (allowed(currentRevision) && !busy) open();
                      }
                    }
                  ]}
                />
              </>
            )}
          />
          {/* The inventory's way into the file system (070, T080): opened from the menu item
              through the ref; an unavailable picker never opens it (the item checks first). */}
          <FileTrigger
            ref={fileInput}
            acceptedFileTypes={accept.split(',')}
            allowsMultiple={catalogMode}
            label={t('launchCreativeComputer')}
            onSelect={files => {
              if (!unavailable) upload(files);
            }}
          />
        </div>
        {!compact && catalogMode && creatives.length > 1 && (
          <LaunchCreativeLabelField
            value={config.creativeLabel}
            automatic={launchAutoCreativeLabel({ creativeAlias: creatives[0]!.alias, creatives })}
            disabled={unavailable}
            onChange={creativeLabel => onChange({ creativeLabel })}
          />
        )}
      </div>
      {errorText && (
        <p role="alert" className="ui-field-error">
          {errorText}
        </p>
      )}
      {previewed && !disabled && (
        <MaterialPreview
          key={`${teamId}:${previewed.materialId}`}
          teamId={teamId}
          material={{
            id: previewed.materialId,
            name:
              names[previewed.materialId] ??
              transfer.names[previewed.materialId] ??
              previewed.alias ??
              t('launchesCreative'),
            category: kind
          }}
          onClose={() => setPreviewId(null)}
        />
      )}
    </FormField>
  );
}
