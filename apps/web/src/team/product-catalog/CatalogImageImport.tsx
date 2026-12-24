import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import {
  Check,
  Copy,
  ExternalLink,
  Folder,
  Image,
  MoreHorizontal,
  RefreshCw,
  Sparkles,
  Trash2,
  Upload,
  X
} from 'lucide-react';
import {
  CATALOG_IMAGE_LIMITS,
  type CatalogImageEntryState,
  type CatalogImageImportState,
  type CatalogImageDictionaryEntry,
  type CatalogImageLibraryEntry
} from '@video-compressor/shared';
import type { CatalogImageClient } from '../../api/team-catalog-images';
import { DropZone, droppedFiles } from '../../components/DropZone';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons';
import {
  Accordion,
  Button,
  Checkbox,
  DropdownMenu,
  EmptyState,
  FileTrigger,
  HelpTip,
  IconButton,
  Input,
  Modal,
  Pagination,
  Progress,
  Textarea,
  Tooltip,
  type FileTriggerHandle
} from '../../components/ui/index';
import { sizeUnits } from '../../format';
import { fileCountKey, useI18n, type TranslationKey } from '../../i18n';
import { WindowEdge } from '../../lib/window-edge';
import { droppedFolders, sortDropped, type DropKind } from '../../tools/drop-kinds';
import { PageDrop } from '../../tools/PageDrop';
import { FolderPicker, type FolderPickerClient } from '../catalog/FolderPicker';
import { teamErrorMessageFor } from '../errors';
import { SettingsSection } from '../workspace/SettingsSection';
import { useCatalogFeedSpace } from './CatalogFeedAddress';
import { PickedPictures, type PictureTile } from './PickedPictures';
import { CATALOG_IMAGE_PROMPT, recordCatalogImagePrompt } from './catalogImagePrompt';
import { useCatalogImageImport } from './useCatalogImageImport';
import './catalog-image-import.css';

/** What the zone takes. It comes with this window rather than with the first screen. */
const PICTURES: DropKind = {
  icon: Image,
  title: 'pageDropCatalogImages',
  refusal: 'pageDropCatalogImagesRefusal',
  mime: /^image\/(jpeg|png|webp)$/iu,
  name: /\.(png|jpe?g|webp)$/iu,
  count: fileCountKey
};

/** The names of the files a reason is about: the first few, and how many more. */
const someNames = (files: readonly File[]) =>
  files
    .slice(0, 3)
    .map(file => file.name)
    .join(', ') + (files.length > 3 ? ` +${files.length - 3}` : '');

const stageKeys: Record<CatalogImageEntryState | CatalogImageImportState, TranslationKey> = {
  collecting: 'catalogImagesStageCollecting',
  enumerating: 'catalogImagesStageEnumerating',
  sealed: 'catalogImagesStageSealed',
  running: 'catalogImagesStageRunning',
  completed: 'statusCompleted',
  partial: 'catalogImagesStagePartial',
  failed: 'catalogImagesStageFailed',
  cancelled: 'catalogImagesStageCancelled',
  expired: 'catalogImagesStageExpired',
  awaiting_reconciliation: 'catalogImagesStageUncertain',
  waiting_source: 'catalogImagesStageWaiting',
  staged: 'catalogImagesStageStaged',
  validating: 'catalogImagesStageValidating',
  deduplicating: 'catalogImagesStageDeduplicating',
  publishing: 'catalogImagesStagePublishing',
  verifying_origin: 'catalogImagesStageVerifying',
  verifying_public: 'catalogImagesStageVerifyingPublic',
  committing: 'catalogImagesStageCommitting',
  ready: 'catalogImagesStageReady',
  reused: 'catalogImagesStageReused'
};

type Surface = 'upload' | 'help' | 'storage' | 'history' | 'status';
const surfaceTitles: Record<Surface, TranslationKey> = {
  upload: 'productCatalogImagesAddFiles',
  help: 'catalogImagesHelpTitle',
  storage: 'catalogImagesStorageHeading',
  history: 'catalogImagesRecentImports',
  status: 'catalogImagesImportStatus'
};
/** How many of the chosen pictures are drawn at a time. */
const PICKED_PAGE = 24;

/** Existing controls and the workspace's single Realtime owner serve both sources. */
export function CatalogImageImport({
  teamId,
  client,
  folderClient,
  legacySources,
  onPool,
  legacy,
  legacySourceCount,
  section: Section = SettingsSection,
  onBusyChange
}: {
  teamId: string;
  client: CatalogImageClient;
  folderClient?: FolderPickerClient;
  legacySources?: () => Promise<readonly string[]>;
  onPool: (count: number | null) => void;
  legacy?: ReactNode;
  /**
   * How many Google Drive sources the legacy reader found: 'loading' while it reads, null when
   * it could not. Left out, the legacy sources are always offered.
   */
  legacySourceCount?: number | null | 'loading';
  section?: typeof SettingsSection;
  onBusyChange?: (busy: boolean) => void;
}) {
  const { t, language } = useI18n();
  // 057: a folder of an R2 space is one of the space's own; nothing here names Google there.
  const r2Space = useCatalogFeedSpace(teamId);
  const chooseFolder = r2Space ? 'catalogImagesChooseSpaceFolder' : 'catalogImagesChooseDrive';
  const state = useCatalogImageImport(teamId, client);
  useEffect(() => {
    onBusyChange?.(state.busy);
  }, [state.busy, onBusyChange]);
  const [statusChecked, setStatusChecked] = useState(false);
  const checkStatus = async () => {
    setStatusChecked(false);
    if (await state.refresh()) setStatusChecked(true);
  };
  const promptTitleId = useId();
  const [pickingFolder, setPickingFolder] = useState(false);
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const [manualPrompt, setManualPrompt] = useState(false);
  const [revoking, setRevoking] = useState<CatalogImageDictionaryEntry | null>(null);
  const [shownFiles, setShownFiles] = useState(PICKED_PAGE);
  /** What was dropped and does not fit, said beside what was taken. */
  const [skipped, setSkipped] = useState<string | null>(null);
  const picker = useRef<FileTriggerHandle>(null);
  const windowBody = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const [shownEntries, setShownEntries] = useState(10);
  const [fileDetailsOpen, setFileDetailsOpen] = useState<boolean | null>(null);
  const [surface, setSurface] = useState<Surface | null>(null);
  const lastSurface = useRef(surface);
  useEffect(() => {
    // The window stays and its contents change: the pressed button may be gone, and the focus
    // must not fall out of the window with it.
    if (lastSurface.current && surface && lastSurface.current !== surface)
      windowBody.current?.focus({ preventScroll: true });
    // The window closed and what had opened it is gone: on to the line that says what goes on.
    if (lastSurface.current && !surface && document.activeElement === document.body)
      ['.catalog-image-status', '.catalog-image-actions']
        .map(place => content.current?.querySelector<HTMLElement>(`${place} button:enabled`))
        .find(Boolean)
        ?.focus({ preventScroll: true });
    lastSurface.current = surface;
  }, [surface]);
  const [menuOpen, setMenuOpen] = useState(false);
  // Open from the start: a space that still has Drive sources must see them, not an empty
  // gallery that reads as "your pictures are gone".
  const [legacyOpen, setLegacyOpen] = useState(true);
  const [helpFromUpload, setHelpFromUpload] = useState(false);
  const closeSurface = () => {
    const back = surface === 'help' && helpFromUpload;
    // What was left out belongs to that drop, not to the next time the window opens.
    if (!back) {
      setSkipped(null);
      state.forgetChoiceError();
    }
    setSurface(back ? 'upload' : null);
  };
  const [bulkConfirm, setBulkConfirm] = useState<{
    kind: 'remove' | 'revoke';
    entries: CatalogImageLibraryEntry[];
  } | null>(null);
  const openStorage = () => {
    setSurface('storage');
    if (!state.busy) void state.loadAllLibrary();
  };
  const menuAnchor = useRef<HTMLSpanElement>(null);
  // Decimal steps: the storage's limit is 100 000 000 bytes and is called 100 MB.
  const sizeLabel = (bytes: number) => {
    const step = bytes >= 1_000_000_000 ? 3 : bytes >= 1_000_000 ? 2 : bytes >= 1000 ? 1 : 0;
    return `${new Intl.NumberFormat(language === 'uk' ? 'uk-UA' : 'en-GB', {
      maximumFractionDigits: 2
    }).format(bytes / 1000 ** step)} ${sizeUnits(language)[step]}`;
  };
  const storageUse =
    state.storage &&
    t('catalogImagesStorageUse', {
      used: sizeLabel(state.storage.usedBytes),
      limit: sizeLabel(state.storage.limitBytes)
    });
  const storageFull = Boolean(
    state.storage &&
    (state.storage.usedBytes >= state.storage.limitBytes ||
      state.storage.totalImages >= state.storage.limitImages)
  );
  const storageLine = state.storage && (
    <>
      <Tooltip label={t('catalogImagesOwnerLimit')} asChild>
        <span className="catalog-image-storage-line" tabIndex={0}>
          {storageUse}
        </span>
      </Tooltip>
      <Progress
        size="sm"
        value={
          state.storage.limitBytes > 0
            ? (state.storage.usedBytes / state.storage.limitBytes) * 100
            : 100
        }
        color={storageFull ? 'error' : 'secondary'}
        label={t('catalogImagesStorageHeading')}
        valueText={storageUse ?? undefined}
      />
    </>
  );
  const [galleryQuery, setGalleryQuery] = useState('');
  const [galleryPage, setGalleryPage] = useState(1);
  const [libraryQuery, setLibraryQuery] = useState('');
  const [libraryPage, setLibraryPage] = useState(1);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const PAGE_SIZE = 24;
  const GALLERY_PAGE_SIZE = 12;
  const imageLabel = (entry: CatalogImageDictionaryEntry) =>
    entry.classification.mode === 'matched'
      ? `${entry.classification.garment} / ${entry.classification.color}`
      : t('catalogImagesRandomMode');
  const matches = (entry: CatalogImageDictionaryEntry, query: string) =>
    imageLabel(entry).toLocaleLowerCase().includes(query.trim().toLocaleLowerCase());
  const galleryFound = (state.dictionary?.items ?? []).filter(entry =>
    matches(entry, galleryQuery)
  );
  const libraryFound = (state.library?.items ?? []).filter(entry => matches(entry, libraryQuery));
  const galleryPages = Math.max(1, Math.ceil(galleryFound.length / GALLERY_PAGE_SIZE));
  const libraryPages = Math.max(1, Math.ceil(libraryFound.length / PAGE_SIZE));
  const visibleGalleryPage = Math.min(galleryPage, galleryPages);
  const visibleLibraryPage = Math.min(libraryPage, libraryPages);
  const galleryShown = galleryFound.slice(
    (visibleGalleryPage - 1) * GALLERY_PAGE_SIZE,
    visibleGalleryPage * GALLERY_PAGE_SIZE
  );
  const libraryShown = libraryFound.slice(
    (visibleLibraryPage - 1) * PAGE_SIZE,
    visibleLibraryPage * PAGE_SIZE
  );
  const selectable = (entry: CatalogImageLibraryEntry) =>
    entry.publicationState === 'ready' && !state.pendingRevocations.has(entry.publicationId);
  const foundIds = libraryFound.filter(selectable).map(entry => entry.id);
  const toggleSelected = (id: string, checked: boolean) =>
    setSelected(previous => {
      const next = new Set(previous);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  const selectedEntries = (state.library?.items ?? []).filter(
    // One whose deletion is still under way cannot be chosen, nor hold back the others.
    entry => selected.has(entry.id) && selectable(entry)
  );
  const selectedBytes = selectedEntries.reduce((sum, entry) => sum + entry.sizeBytes, 0);
  useEffect(() => {
    setSelected(new Set());
    setGalleryQuery('');
    setLibraryQuery('');
    setGalleryPage(1);
    setLibraryPage(1);
  }, [teamId]);
  const copyFlow = useRef<string | null>(null);
  const enabled = Boolean(
    state.capabilities?.enabled && state.capabilities.importEnabled && state.capabilities.canManage
  );
  // R2 is the whole surface for a space that never had Drive sources. The legacy accordion
  // stays only while Drive sources exist, could not be read, or R2 uploads are not available.
  const r2Ready = Boolean(state.capabilities?.enabled && state.capabilities.importEnabled);
  const legacyHidden = r2Ready && (legacySourceCount === 'loading' || legacySourceCount === 0);
  const hasLegacySources =
    state.capabilities?.mode === 'legacy' &&
    typeof legacySourceCount === 'number' &&
    legacySourceCount > 0;
  useEffect(() => {
    if (state.capabilities?.mode === 'v2')
      onPool(state.readError !== null || !state.inventory ? null : state.inventory.total);
  }, [onPool, state.capabilities?.mode, state.inventory, state.readError]);
  useEffect(() => {
    setShownEntries(10);
    setFileDetailsOpen(null);
  }, [state.job?.id]);

  const copyPrompt = async () => {
    const flow = crypto.randomUUID();
    copyFlow.current = flow;
    recordCatalogImagePrompt('requested', flow);
    try {
      if (!navigator.clipboard?.writeText) throw new Error('CLIPBOARD_UNAVAILABLE');
      await navigator.clipboard.writeText(CATALOG_IMAGE_PROMPT);
      setCopyState('copied');
      recordCatalogImagePrompt('succeeded', flow);
    } catch {
      setCopyState('failed');
      recordCatalogImagePrompt('failed', flow);
    }
  };
  const openPrompt = () => {
    setManualPrompt(true);
    recordCatalogImagePrompt('manual_fallback', copyFlow.current ?? crypto.randomUUID());
  };
  const uncertain =
    state.job?.state === 'awaiting_reconciliation' ||
    Boolean(state.imports?.items.some(item => item.state === 'awaiting_reconciliation'));
  const jobDone =
    state.job &&
    ['completed', 'partial', 'failed', 'cancelled', 'expired'].includes(state.job.state);
  const preparing = state.inputDelivery.phase === 'preparing';
  const currentInput = state.job?.id === state.inputDelivery.jobId;
  const transferring =
    currentInput && state.busy && !jobDone && state.inputDelivery.phase === 'uploading';
  const sentShare =
    transferring && state.totalBytes > 0
      ? (state.uploadedBytes / state.totalBytes) * 100
      : undefined;
  const inputDelivered = currentInput && state.inputDelivery.phase === 'delivered';
  const statusJob =
    preparing || (state.inputDelivery.phase === 'attention' && !state.inputDelivery.jobId)
      ? null
      : state.job;
  const ready = statusJob ? statusJob.counts.ready + statusJob.counts.reused : 0;
  const readyLabel = t('catalogImagesReadyProgress', {
    ready,
    total: statusJob?.counts.total ?? 0
  });
  /** What the summary above has not said yet; nothing is said about a zero. */
  const countsLine =
    statusJob &&
    (
      [
        ['catalogImagesCountReused', statusJob.counts.reused],
        ['catalogImagesCountRandom', statusJob.counts.unclassified],
        ['catalogImagesCountExpired', statusJob.counts.expired]
      ] as const
    )
      .filter(([, count]) => count > 0)
      .map(([key, count]) => t(key, { count }))
      .join(' · ');
  // Once it is over, what did not fit comes first; while it runs the rows keep their places.
  const detailEntries = !statusJob
    ? []
    : jobDone
      ? [...statusJob.entries].sort((a, b) => Number(!a.errorCode) - Number(!b.errorCode))
      : statusJob.entries;
  const statusDetailsOpen =
    fileDetailsOpen ?? Boolean(statusJob && statusJob.counts.failed + statusJob.counts.expired > 0);
  /** The files of this very import, still at hand: its window then shows them, not their names. */
  const sentFiles =
    state.sent && (statusJob ? state.sent.jobId === statusJob.id : !state.inputDelivery.jobId)
      ? state.sent.files
      : [];
  const sentTile = ({ key, file }: { key: string; file: File }): PictureTile => {
    const entries = statusJob?.entries ?? [];
    const entry =
      entries.find(item => item.clientFileKey === key) ??
      entries.find(item => item.displayName === file.name && item.declaredSize === file.size);
    const bytes = state.sentBytes.get(key) ?? 0;
    const mark: PictureTile['mark'] =
      entry?.errorCode || entry?.state === 'failed' || entry?.state === 'expired'
        ? 'failed'
        : statusJob?.state === 'completed' || entry?.state === 'ready' || entry?.state === 'reused'
          ? 'ready'
          : jobDone || !statusJob
            ? 'waiting'
            : bytes >= file.size || (entry && entry.state !== 'waiting_source')
              ? 'checking'
              : bytes > 0
                ? 'sending'
                : 'waiting';
    return {
      key,
      file,
      mark,
      sent: (bytes / file.size) * 100,
      says: entry && t(stageKeys[entry.state])
    };
  };
  /** What did not fit, each reason said once with the files it is about. */
  const refusals = new Map<string, string[]>();
  for (const entry of statusJob?.entries ?? []) {
    if (!entry.errorCode && entry.state !== 'expired' && entry.state !== 'failed') continue;
    const reason = entry.errorCode
      ? teamErrorMessageFor({ code: entry.errorCode }, t)
      : t(stageKeys[entry.state]);
    refusals.set(reason, [...(refusals.get(reason) ?? []), entry.displayName]);
  }
  const startUpload = (sources?: () => Promise<readonly string[]>) => {
    setFileDetailsOpen(null);
    setSkipped(null);
    setSurface('status');
    void state.start(sources);
  };
  const empty = state.dictionary?.items.length === 0 && !state.loading && state.readError === null;
  /** Pictures kept on Drive can be brought in from the window: then «Add» stays the way in. */
  const migrates =
    enabled &&
    !legacyHidden &&
    state.capabilities?.mode === 'legacy' &&
    legacySources !== undefined;
  const migrateHint = t(r2Space ? 'catalogImagesMigrateSpaceHint' : 'catalogImagesMigrateHint');
  const invites = empty && enabled && !hasLegacySources && !migrates && !state.inventory?.total;
  /** Nothing is kept yet: nothing to manage either. */
  const manages =
    state.capabilities?.canManage === true &&
    !(invites && state.storageError === null && !state.storage?.totalImages);
  /**
   * Dropped or picked, by one rule: a file that does not fit is left out and said with its
   * reason, and the rest is taken. True when anything was.
   */
  const queue = (files: File[], folders: ReadonlySet<string> = new Set()) => {
    const pictures = sortDropped(PICTURES, files, folders).files;
    const empty = pictures.filter(file => !file.size);
    const large = pictures.filter(file => file.size > CATALOG_IMAGE_LIMITS.maxBytes);
    const fit = pictures.filter(file => !empty.includes(file) && !large.includes(file));
    const reasons = [
      empty.length && t('catalogImagesSkippedEmpty', { names: someNames(empty) }),
      large.length &&
        t('catalogImagesSkippedLarge', {
          size: sizeLabel(CATALOG_IMAGE_LIMITS.maxBytes),
          names: someNames(large)
        }),
      pictures.length < files.length && t(PICTURES.refusal)
    ].filter(Boolean);
    setSkipped(
      reasons.length > 0
        ? t('pageDropSkipped', { count: files.length - fit.length, reason: reasons.join('. ') })
        : null
    );
    state.forgetChoiceError();
    state.queueFiles(fit);
    setSurface('upload');
    return fit.length > 0;
  };
  /** The zone's drop and the screen's. All of another kind: the page says so itself. */
  const takeDropped = (data: DataTransfer) => {
    const files = droppedFiles(data.files);
    const folders = droppedFolders(data);
    return sortDropped(PICTURES, files, folders).any && (queue(files, folders) || undefined);
  };
  /** Chosen and not sent yet: kept when its window closes, so the screen has to say so. */
  const chosen = state.folder !== null || state.files.length > 0;
  useEffect(() => {
    // The zone's button that opened the files is gone with the first of them.
    if (surface === 'upload' && chosen && document.activeElement === document.body)
      windowBody.current
        ?.closest('.ui-modal')
        ?.querySelector<HTMLElement>('.catalog-image-send')
        ?.focus({ preventScroll: true });
  }, [surface, chosen]);
  /** What the server has not been given yet lives in this page alone. */
  const delivering = preparing || transferring;
  /** The one zone of the product: the empty screen's own, and the window's. */
  const intake = (spacious: boolean) => (
    <DropZone
      tool={PICTURES}
      spacious={spacious}
      disabled={state.busy}
      importing={false}
      title={t('catalogImagesDrop')}
      formats={t('catalogImagesQuickFormats')}
      chooseLabel={t('catalogImagesChooseFiles')}
      chooseFiles={() => picker.current?.open()}
      takeDrop={takeDropped}
      secondaryAction={
        // A folder goes instead of files: with files chosen it would take them away.
        folderClient && state.files.length === 0
          ? { label: t(chooseFolder), run: () => setPickingFolder(true) }
          : undefined
      }
      t={t}
    />
  );
  const footer =
    surface === 'upload' ? (
      <>
        <Button
          variant="ghost"
          className="catalog-image-footer-aside"
          onClick={() => {
            setHelpFromUpload(true);
            setSurface('help');
          }}
        >
          <Sparkles size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
          {t('catalogImagesHelpTitle')}
        </Button>
        {/* Nothing to send yet: the zone's own button is the step. */}
        {enabled && (state.folder || state.files.length > 0) && (
          <Button
            type="button"
            variant="primary"
            className="catalog-image-send"
            loading={state.busy}
            disabled={state.busy}
            onClick={() => startUpload()}
          >
            <Upload size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
            {t(
              state.job && !jobDone && state.job.sourceKind === 'local'
                ? 'catalogImagesContinueUpload'
                : 'catalogImagesUpload'
            )}
          </Button>
        )}
      </>
    ) : surface === 'help' ? (
      <>
        {helpFromUpload && (
          <Button variant="ghost" onClick={() => setSurface('upload')}>
            {t('catalogImagesBackToUpload')}
          </Button>
        )}
        <Button type="button" variant="primary" onClick={() => void copyPrompt()}>
          <Copy size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
          {t('catalogImagesCopyPrompt')}
        </Button>
      </>
    ) : surface === 'status' && !statusJob && !state.busy ? (
      <Button variant="secondary" onClick={() => setSurface('upload')}>
        {t('catalogImagesBackToUpload')}
      </Button>
    ) : surface === 'status' &&
      statusJob &&
      state.capabilities?.canManage &&
      (!jobDone ||
        statusJob.state === 'failed' ||
        statusJob.counts.failed + statusJob.counts.expired > 0) ? (
      <>
        {!jobDone && (
          // Aside and quiet: it stands in the window where «Upload» has just been pressed.
          <Button
            type="button"
            variant="ghost"
            className="catalog-image-footer-aside"
            onClick={() => void state.cancel()}
          >
            {t('catalogImagesCancel')}
          </Button>
        )}
        {(statusJob.counts.failed > 0 ||
          statusJob.counts.expired > 0 ||
          statusJob.state === 'failed' ||
          statusJob.state === 'awaiting_reconciliation') && (
          <Button
            type="button"
            variant="secondary"
            disabled={state.busy}
            onClick={() =>
              void (statusJob?.state === 'awaiting_reconciliation'
                ? state.refresh()
                : state.retry())
            }
          >
            {t(
              statusJob.state === 'awaiting_reconciliation'
                ? 'catalogPublicationCheck'
                : 'catalogImagesRetry'
            )}
          </Button>
        )}
        {jobDone && enabled && !state.busy && (
          <Button variant="secondary" onClick={() => setSurface('upload')}>
            {t('productCatalogImagesAddFiles')}
          </Button>
        )}
      </>
    ) : surface === 'status' && statusJob && jobDone && enabled && !state.busy ? (
      <Button variant="secondary" onClick={() => setSurface('upload')}>
        {t('productCatalogImagesAddFiles')}
      </Button>
    ) : undefined;
  const revocationLabel = t(
    revoking && 'publicationState' in revoking
      ? 'catalogImagesDeletePicture'
      : 'catalogImagesRevokePicture'
  );

  return (
    <>
      <Section
        icon={Image}
        titleId="catalog-r2-images-title"
        title={t('catalogImagesTitle')}
        aside={
          state.inventory && state.readError === null && !(empty && !state.inventory.total)
            ? t('productCatalogImagesPool', { count: state.inventory.total })
            : undefined
        }
        className="product-catalog-pool"
      >
        <div ref={content} className="catalog-image-content">
          <div className="catalog-image-toolbar">
            {(state.storage || state.storageError === null) && (
              <div className="catalog-image-storage">
                {state.storage ? (
                  <>{storageLine}</>
                ) : (
                  <p role="status">{t('catalogImagesStorageLoading')}</p>
                )}
              </div>
            )}
            <div className="catalog-image-actions">
              {manages && (
                <Button
                  variant={storageFull ? 'primary' : 'secondary'}
                  aria-label={t('catalogImagesManage')}
                  onClick={openStorage}
                >
                  {t('catalogImagesManageShort')}
                </Button>
              )}
              {/* An empty screen is itself the way in: one main action, not two. */}
              {enabled && !invites && (
                <Button
                  variant={storageFull ? 'secondary' : 'primary'}
                  disabled={state.busy}
                  onClick={() => setSurface('upload')}
                >
                  {t('productCatalogImagesAddFiles')}
                </Button>
              )}
              <span ref={menuAnchor} className="catalog-image-menu">
                <IconButton
                  label={t('catalogImagesActions')}
                  title=""
                  variant="ghost"
                  onClick={() => setMenuOpen(true)}
                >
                  <MoreHorizontal />
                </IconButton>
                <DropdownMenu
                  open={menuOpen}
                  onClose={() => setMenuOpen(false)}
                  anchor={menuAnchor}
                  label={t('catalogImagesActions')}
                  items={[
                    {
                      id: 'help',
                      label: t('catalogImagesHelpTitle'),
                      onSelect: () => {
                        setHelpFromUpload(false);
                        setSurface('help');
                      }
                    },
                    // A manager has the button beside this menu.
                    ...(manages
                      ? []
                      : [
                          {
                            id: 'storage',
                            label: t('catalogImagesStorageHeading'),
                            onSelect: openStorage
                          }
                        ]),
                    {
                      id: 'history',
                      label: t('catalogImagesRecentImports'),
                      onSelect: () => setSurface('history')
                    },
                    {
                      id: 'refresh',
                      label: t('catalogImagesRefresh'),
                      disabled: state.loading || state.busy,
                      onSelect: () => void state.refresh()
                    }
                  ]}
                />
              </span>
            </div>
          </div>
          {state.loading && <p role="status">{t('catalogImagesLoading')}</p>}
          {state.capabilities && !state.capabilities.enabled && (
            <p className="team-inline-note">{t('catalogImagesSetupRequired')}</p>
          )}
          {state.capabilities?.enabled && !state.capabilities.importEnabled && (
            <p className="team-inline-note">{t('catalogImagesImportsPaused')}</p>
          )}
          {state.capabilities?.mode === 'legacy' && legacy && (
            // Accordion keeps the legacy reader mounted so its pool summary
            // and diagnostic readback remain available while controls are hidden.
            // A space with no Drive sources, where R2 uploads work, sees R2 alone: the
            // wrapper hides the accordion without unmounting the reader.
            <div hidden={legacyHidden} data-testid="catalog-images-legacy">
              <Accordion
                openIds={new Set(legacyOpen ? ['legacy-sources'] : [])}
                onToggle={() => setLegacyOpen(open => !open)}
                items={[
                  { id: 'legacy-sources', title: t('catalogImagesLegacySources'), content: legacy }
                ]}
              />
            </div>
          )}
          {state.error !== null && (
            <div className="catalog-image-status" role="alert">
              <span>{teamErrorMessageFor(state.error, t)}</span>
              <Button
                variant="ghost"
                disabled={state.busy || state.loading}
                onClick={() => void checkStatus()}
              >
                {t('catalogImagesRefresh')}
              </Button>
            </div>
          )}
          {state.storageError !== null && state.storageError !== state.error && (
            <div className="catalog-image-status" role="alert">
              <span>
                {t(state.storage ? 'catalogImagesStorageStale' : 'catalogImagesStorageUnavailable')}
              </span>
              <Button variant="ghost" onClick={openStorage}>
                {t('catalogImagesStorageHeading')}
              </Button>
            </div>
          )}
          {state.libraryError !== null && state.libraryError !== state.error && (
            <div className="catalog-image-status" role="alert">
              <span>{t('catalogImagesLibraryUnavailable')}</span>
              <Button variant="ghost" onClick={openStorage}>
                {t('catalogImagesStorageHeading')}
              </Button>
            </div>
          )}
          {storageFull && (
            <div className="catalog-image-status" role="status">
              <span>{t('catalogImagesCapacityFull')}</span>
            </div>
          )}
          {state.library?.items.some(entry => entry.publicationState === 'purge_unknown') && (
            <div className="catalog-image-status" role="status">
              <span>{t('catalogImagesLibraryUnknown')}</span>
              <Button
                variant="secondary"
                disabled={state.loading || state.refreshing}
                loading={state.refreshing}
                onClick={() => void checkStatus()}
              >
                {t('catalogPublicationCheck')}
              </Button>
            </div>
          )}
          {(state.pendingRevocations.size > 0 ||
            (state.storage?.pendingDeletionBytes ?? 0) > 0) && (
            <div className="catalog-image-status" role="status">
              <span>{t('catalogImagesLibraryDeleting')}</span>
              <Button variant="ghost" onClick={openStorage}>
                {t('teamExplorerDetails')}
              </Button>
            </div>
          )}
          {state.revocationRequested && (
            <p role="status" className="catalog-image-status">
              {t('catalogImagesRevocationQueued')}
            </p>
          )}
          {statusChecked && !state.refreshing && state.error === null && (
            <p className="field-hint" role="status">
              {t(uncertain ? 'catalogImagesStillUnconfirmed' : 'catalogImagesStatusUpdated')}
            </p>
          )}
          {state.imports?.items
            .filter(item => item.state === 'awaiting_reconciliation' && item.id !== state.job?.id)
            .map(item => (
              <div key={item.id} className="catalog-image-status" role="status">
                <span>
                  {t('catalogImagesStageUncertain')} · {item.counts.ready + item.counts.reused}/
                  {item.counts.total}
                </span>
                <Button
                  variant="secondary"
                  disabled={state.loading || state.refreshing}
                  loading={state.refreshing}
                  onClick={() => void checkStatus()}
                >
                  {t('catalogPublicationCheck')}
                </Button>
                <Button
                  variant="ghost"
                  disabled={state.busy}
                  onClick={() => {
                    void state.selectJob(item.id);
                    setSurface('status');
                  }}
                >
                  {t('teamExplorerDetails')}
                </Button>
              </div>
            ))}
          {chosen && !state.busy && surface === null && (
            <div className="catalog-image-status" role="status">
              <span>
                {state.folder
                  ? t('catalogImagesSelectedFolder', { name: state.folder.name })
                  : t('catalogImagesChosen', { count: state.files.length })}
              </span>
              <Button variant="secondary" onClick={() => setSurface('upload')}>
                {t('jobResume')}
              </Button>
            </div>
          )}
          {delivering && (
            <div className="catalog-image-status">
              <span role="status">
                {t(preparing ? 'catalogImagesStageCollecting' : 'catalogImagesUploadingFiles')} ·{' '}
                {t('catalogImagesKeepOpen')}
              </span>
              <Button variant="ghost" onClick={() => setSurface('status')}>
                {t('teamExplorerDetails')}
              </Button>
              <Progress
                size="sm"
                className="catalog-image-status-progress"
                label={t('catalogImagesUploadingFiles')}
                value={sentShare}
              />
            </div>
          )}
          {state.job && !delivering && (
            <div className="catalog-image-status" role="status">
              <span>
                {t(stageKeys[state.job.state])} · {state.job.counts.ready + state.job.counts.reused}
                /{state.job.counts.total}
              </span>
              {state.job.state === 'awaiting_reconciliation' && (
                <Button
                  variant="secondary"
                  disabled={state.loading || state.refreshing}
                  loading={state.refreshing}
                  onClick={() => void checkStatus()}
                >
                  {t('catalogPublicationCheck')}
                </Button>
              )}
              {state.waitingUploads > 0 && <span>{t('catalogImagesWaitingCapacity')}</span>}
              {state.capabilities?.canManage &&
                state.job.state !== 'awaiting_reconciliation' &&
                (state.job.state === 'failed' ||
                  state.job.counts.failed > 0 ||
                  state.job.counts.expired > 0) && (
                  <Button
                    variant="secondary"
                    disabled={state.busy}
                    onClick={() => void state.retry()}
                  >
                    {t('catalogImagesRetry')}
                  </Button>
                )}
              <Button variant="ghost" onClick={() => setSurface('status')}>
                {t('teamExplorerDetails')}
              </Button>
            </div>
          )}
          {empty &&
            (invites ? (
              <div className="drop-host catalog-image-invitation">
                <section className="add-files-section">{intake(true)}</section>
              </div>
            ) : (
              <EmptyState
                icon={<Image size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />}
                title={t(
                  hasLegacySources
                    ? 'catalogImagesGalleryEmptyWithDrive'
                    : 'catalogImagesGalleryEmpty'
                )}
              />
            ))}
          {state.dictionary && state.dictionary.items.length > 0 && (
            <>
              <div className="catalog-image-search">
                <Input
                  aria-label={t('catalogImagesSearch')}
                  placeholder={t('catalogImagesSearch')}
                  value={galleryQuery}
                  onChange={event => {
                    setGalleryQuery(event.target.value);
                    setGalleryPage(1);
                  }}
                />
                {(galleryQuery.trim() || state.dictionary.hasMore) && (
                  <p className="field-hint">
                    {t('catalogImagesSearchCoverage', {
                      loaded: state.dictionary.items.length,
                      total: state.dictionary.total,
                      found: galleryFound.length
                    })}
                  </p>
                )}
              </div>
              <ul className="catalog-image-gallery">
                {galleryShown.map(entry => (
                  <GalleryPicture
                    key={entry.id}
                    entry={entry}
                    busy={state.busy || state.readError !== null}
                    canManage={Boolean(state.capabilities?.canManage)}
                    onRemove={() => void state.removePicture(entry)}
                    onRevoke={() => setRevoking(entry)}
                  />
                ))}
              </ul>
              {galleryFound.length === 0 && <p>{t('catalogImagesNoMatches')}</p>}
              <Pagination
                className="catalog-image-pagination"
                page={visibleGalleryPage}
                pageCount={galleryPages}
                onChange={setGalleryPage}
                label={t('catalogImagesPages')}
                previousLabel={t('catalogImagesPrevious')}
                nextLabel={t('catalogImagesNext')}
              />
            </>
          )}
          {state.dictionary?.hasMore && (
            <Button
              variant="link"
              disabled={state.loading || state.refreshing}
              loading={state.refreshing}
              onClick={() => void state.morePictures()}
            >
              {t('catalogImagesLoadMore')}
            </Button>
          )}
        </div>
      </Section>
      <FileTrigger
        ref={picker}
        label={t('catalogImagesChooseFiles')}
        acceptedFileTypes={['.png', '.jpg', '.jpeg', '.webp']}
        onSelect={queue}
      />
      {/* The empty screen has the zone itself; with pictures on it the page still takes files. */}
      {enabled && !invites && <PageDrop tool={PICTURES} disabled={state.busy} take={takeDropped} />}
      {/* One window for everything about the pictures: it keeps its size and its place, and only
          what is inside it changes. */}
      {surface !== null && (
        <Modal
          nested
          size="lg"
          className="catalog-image-window"
          title={t(surfaceTitles[surface])}
          knowledgePlace={surface === 'upload' ? 'catalog-images' : undefined}
          initialFocus={
            surface !== 'upload' ? undefined : chosen ? '.catalog-image-send' : '.drop-zone button'
          }
          closeOnBackdrop={!delivering && !(surface === 'upload' && chosen)}
          onClose={closeSurface}
          headerAction={
            <div className="catalog-image-window-actions">
              {surface === 'storage' && (
                <IconButton
                  label={t('catalogImagesRefresh')}
                  title={t('catalogImagesRefresh')}
                  variant="ghost"
                  disabled={state.loading || state.busy || state.libraryLoading}
                  onClick={() => void checkStatus()}
                >
                  <RefreshCw size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
                </IconButton>
              )}
              <IconButton label={t('teamClose')} title="" variant="ghost" onClick={closeSurface}>
                <X size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
              </IconButton>
            </div>
          }
          footer={footer}
        >
          <div ref={windowBody} className="catalog-image-dialog drop-host" tabIndex={-1}>
            {surface === 'upload' && (
              <>
                {state.error !== null && (
                  <p role="alert" className="team-inline-error">
                    {teamErrorMessageFor(state.error, t)}
                  </p>
                )}
                {uncertain && (
                  <div className="catalog-image-status" role="status">
                    <span>
                      {t(
                        statusChecked
                          ? 'catalogImagesStillUnconfirmed'
                          : 'catalogImagesStageUncertain'
                      )}
                    </span>
                    <Button
                      color="neutral"
                      disabled={state.loading || state.refreshing}
                      loading={state.refreshing}
                      onClick={() => void checkStatus()}
                    >
                      {t('catalogPublicationCheck')}
                    </Button>
                  </div>
                )}
                {enabled && (
                  <section className="add-files-section" data-crossfade="off">
                    {intake(state.files.length === 0)}
                  </section>
                )}
                {skipped && (
                  <p role="status" className="catalog-image-skipped">
                    {skipped}
                  </p>
                )}
                {state.folder && (
                  <p className="catalog-image-folder">
                    <Folder size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
                    {t('catalogImagesSelectedFolder', { name: state.folder.name })}
                    <IconButton
                      size="sm"
                      variant="ghost"
                      title=""
                      label={t('productCatalogImagesRemove', { name: state.folder.name })}
                      disabled={state.busy}
                      onClick={() => {
                        windowBody.current?.focus({ preventScroll: true });
                        state.clearFolder();
                      }}
                    >
                      <X size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
                    </IconButton>
                  </p>
                )}
              </>
            )}
            {surface === 'status' && (
              <>
                <div className="catalog-image-progress-summary" role="status" aria-live="polite">
                  <strong>
                    {t(
                      preparing
                        ? 'catalogImagesStageCollecting'
                        : transferring
                          ? 'catalogImagesUploadingFiles'
                          : statusJob
                            ? stageKeys[statusJob.state]
                            : 'catalogImagesNeedsAttention'
                    )}
                  </strong>
                  {statusJob && <p className="catalog-image-progress-count">{readyLabel}</p>}
                  {(preparing || statusJob) && (
                    <Progress
                      label={t(
                        preparing
                          ? 'catalogImagesStageCollecting'
                          : transferring
                            ? 'catalogImagesUploadingFiles'
                            : 'catalogImagesStageReady'
                      )}
                      valueText={preparing || !statusJob || transferring ? undefined : readyLabel}
                      value={
                        preparing
                          ? undefined
                          : transferring
                            ? sentShare
                            : statusJob && statusJob.counts.total > 0
                              ? (ready / statusJob.counts.total) * 100
                              : undefined
                      }
                      color={jobDone && statusJob?.state === 'completed' ? 'success' : 'primary'}
                    />
                  )}
                  {transferring && (
                    <>
                      {/* It changes with every piece sent: seen, not read out each time. */}
                      <p aria-live="off">
                        {t('catalogImagesTransferSize', {
                          loaded: sizeLabel(state.uploadedBytes),
                          total: sizeLabel(state.totalBytes)
                        })}
                      </p>
                      <p className="field-hint">{t('catalogImagesKeepOpen')}</p>
                    </>
                  )}
                  {state.waitingUploads > 0 && <p>{t('catalogImagesWaitingCapacity')}</p>}
                  {inputDelivered && !jobDone && (
                    <p className="field-hint">{t('catalogImagesBackgroundProcessing')}</p>
                  )}
                  {statusJob && statusJob.counts.failed + statusJob.counts.expired > 0 && (
                    <p>
                      {t('catalogImagesUnfinishedCount', {
                        count: statusJob.counts.failed + statusJob.counts.expired
                      })}
                    </p>
                  )}
                </div>
                {state.error !== null && (
                  <div className="catalog-image-confirm-warning" role="alert">
                    <p>{teamErrorMessageFor(state.error, t)}</p>
                    <Button
                      variant="secondary"
                      loading={state.refreshing}
                      disabled={state.loading || state.refreshing || state.busy}
                      onClick={() => void checkStatus()}
                    >
                      {t('catalogPublicationCheck')}
                    </Button>
                  </div>
                )}
                {statusJob && (
                  <section aria-label={t('catalogImagesImportStatus')}>
                    {statusJob.errorCode && (
                      <p role="alert" className="team-inline-error">
                        {teamErrorMessageFor({ code: statusJob.errorCode }, t)}
                      </p>
                    )}
                    {statusJob.hasMoreSources && enabled && jobDone && (
                      <Button
                        type="button"
                        variant="secondary"
                        disabled={state.busy}
                        onClick={() => void state.continueImport()}
                      >
                        {t('catalogImagesContinueImport')}
                      </Button>
                    )}
                    {statusJob.sourceKind === 'local' &&
                      !state.busy &&
                      !inputDelivered &&
                      !jobDone &&
                      statusJob.entries.some(entry => entry.state === 'waiting_source') && (
                        <>
                          <p className="team-inline-note">{t('catalogImagesReselect')}</p>
                          <Button color="neutral" onClick={() => setSurface('upload')}>
                            {t('catalogImagesContinueUpload')}
                          </Button>
                        </>
                      )}
                    {sentFiles.length > 0 ? (
                      <>
                        {refusals.size > 0 && (
                          <ul
                            className="catalog-image-job-list"
                            aria-label={t('catalogImagesFileDetails')}
                          >
                            {[...refusals].map(([reason, names]) => (
                              <li key={reason}>
                                <span className="catalog-image-job-name">{names.join(', ')}</span>
                                <p role="alert" className="team-inline-error">
                                  {reason}
                                </p>
                              </li>
                            ))}
                          </ul>
                        )}
                        {statusJob.hasMore && statusJob.counts.failed > 0 && (
                          <Button
                            type="button"
                            variant="link"
                            onClick={() => void state.moreEntries()}
                          >
                            {t('catalogImagesShowMore')}
                          </Button>
                        )}
                      </>
                    ) : (
                      <Accordion
                        openIds={new Set(statusDetailsOpen ? ['files'] : [])}
                        onToggle={() => setFileDetailsOpen(!statusDetailsOpen)}
                        items={[
                          {
                            id: 'files',
                            title: t('catalogImagesFileDetails'),
                            content: (
                              <>
                                {countsLine && <p>{countsLine}</p>}
                                <ul className="catalog-image-job-list">
                                  {detailEntries.slice(0, shownEntries).map(entry => (
                                    <li key={entry.id}>
                                      <span className="catalog-image-job-name">
                                        {entry.displayName}
                                      </span>
                                      {!entry.errorCode && (
                                        <small>
                                          {t(stageKeys[entry.state])} ·{' '}
                                          {entry.classification.mode === 'matched'
                                            ? `${entry.classification.garment} / ${entry.classification.color}`
                                            : t('catalogImagesRandomMode')}
                                        </small>
                                      )}
                                      {entry.errorCode && (
                                        <p role="alert" className="team-inline-error">
                                          {teamErrorMessageFor({ code: entry.errorCode }, t)}
                                        </p>
                                      )}
                                    </li>
                                  ))}
                                </ul>
                                {(shownEntries < statusJob.entries.length || statusJob.hasMore) && (
                                  <Button
                                    type="button"
                                    variant="link"
                                    onClick={() => {
                                      setShownEntries(count => count + 50);
                                      if (
                                        statusJob.hasMore &&
                                        shownEntries + 50 > statusJob.entries.length
                                      )
                                        void state.moreEntries();
                                    }}
                                  >
                                    {t('catalogImagesShowMore')}
                                  </Button>
                                )}
                              </>
                            )
                          }
                        ]}
                      />
                    )}
                  </section>
                )}
              </>
            )}
            {(surface === 'upload' || (surface === 'status' && sentFiles.length > 0)) && (
              <PickedPictures
                tiles={surface === 'upload' ? state.files : sentFiles.map(sentTile)}
                shown={shownFiles}
                scene={surface}
                label={
                  surface === 'upload'
                    ? t('catalogImagesQueued', { count: state.files.length })
                    : t('catalogImagesImportStatus')
                }
                busy={state.busy}
                page={windowBody}
                onRemove={surface === 'upload' ? state.removeFile : undefined}
              />
            )}
            {(surface === 'upload' || surface === 'status') &&
              shownFiles < (surface === 'upload' ? state.files : sentFiles).length && (
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => setShownFiles(count => count + PICKED_PAGE)}
                >
                  {t('catalogImagesShowMore')}
                </Button>
              )}
            {surface === 'upload' && (
              <>
                {state.waitingUploads > 0 && (
                  <p role="status">{t('catalogImagesWaitingCapacity')}</p>
                )}
                {migrates && (
                  <div className="catalog-image-migrate">
                    <Button
                      type="button"
                      variant="secondary"
                      disabled={state.busy}
                      onClick={() => startUpload(legacySources)}
                    >
                      {t('catalogImagesMigrateExisting')}
                    </Button>
                    <HelpTip label={migrateHint}>{migrateHint}</HelpTip>
                  </div>
                )}
              </>
            )}
            {surface === 'help' && (
              <div className="catalog-image-help prose">
                {Boolean(state.inventory?.total) && state.inventory && (
                  <p>
                    {t('catalogImagesInventory', {
                      matched: state.inventory.total - state.inventory.unclassified,
                      random: state.inventory.unclassified
                    })}
                  </p>
                )}
                <p>{t('catalogImagesOptimizationNotice')}</p>
                <p>{t('catalogImagesFormatHint')}</p>
                <p>{t('catalogImagesRemoveHint')}</p>
                <p className="field-hint">{t('catalogImagesHelpClothing')}</p>
                <p className="field-hint">{t('catalogImagesHelpRandom')}</p>
                <p className="field-hint">{t('catalogImagesHelpMix')}</p>
                <p className="field-hint">{t('catalogImagesHelpNames')}</p>
                {copyState === 'copied' && (
                  <p role="status">
                    <Check size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
                    {t('catalogImagesPromptCopied')}
                  </p>
                )}
                {copyState === 'failed' && (
                  <div role="status">
                    <p>{t('catalogImagesPromptCopyFailed')}</p>
                    <Button type="button" variant="link" onClick={openPrompt}>
                      {t('catalogImagesOpenPrompt')}
                    </Button>
                  </div>
                )}
              </div>
            )}
            {surface === 'storage' && (
              <>
                {state.capabilities && (
                  <section
                    className="catalog-image-manager-summary"
                    aria-label={t('catalogImagesStorageHeading')}
                  >
                    {state.storage ? (
                      <>
                        {storageLine}
                        <p className="field-hint">
                          {t('catalogImagesStorageCount', {
                            count: state.storage.totalImages,
                            limit: state.storage.limitImages
                          })}
                        </p>
                        {(state.storage.reservedBytes > 0 ||
                          state.storage.pendingDeletionBytes > 0 ||
                          state.storage.retainedBytes > 0) && (
                          <p className="field-hint">
                            {t('catalogImagesStorageBreakdown', {
                              processing: sizeLabel(state.storage.reservedBytes),
                              deleting: sizeLabel(state.storage.pendingDeletionBytes),
                              retained: sizeLabel(state.storage.retainedBytes)
                            })}
                          </p>
                        )}
                        {state.storage.otherTeamBytes > 0 && (
                          <p className="field-hint">
                            {t('catalogImagesStorageSpaces', {
                              team: sizeLabel(state.storage.teamBytes),
                              other: sizeLabel(state.storage.otherTeamBytes)
                            })}
                          </p>
                        )}
                        {(state.storage.usedBytes >= state.storage.limitBytes ||
                          state.storage.totalImages >= state.storage.limitImages) && (
                          <p className="team-inline-note">{t('catalogImagesCapacityFull')}</p>
                        )}
                      </>
                    ) : state.storageError === null ? (
                      <p role="status">{t('catalogImagesStorageLoading')}</p>
                    ) : null}
                    {state.storageError !== null && (
                      <p role="alert" className="team-inline-error">
                        {t(
                          state.storage
                            ? 'catalogImagesStorageStale'
                            : 'catalogImagesStorageUnavailable'
                        )}
                      </p>
                    )}
                  </section>
                )}
                {state.capabilities?.canManage && (
                  <section aria-label={t('catalogImagesLibraryHeading')}>
                    {state.libraryError !== null && (
                      <p role="alert" className="team-inline-error">
                        {t('catalogImagesLibraryUnavailable')}
                      </p>
                    )}
                    {!state.library && state.libraryError === null && (
                      <p role="status">{t('catalogImagesLoading')}</p>
                    )}
                    {state.library?.items.length === 0 && <p>{t('catalogImagesLibraryEmpty')}</p>}
                    {state.library && state.library.items.length > 0 && (
                      <>
                        {state.libraryLoading ? (
                          <p role="status">
                            {t('catalogImagesLoadingLibrary', {
                              loaded: state.library.items.length,
                              total: state.library.total
                            })}
                          </p>
                        ) : !state.library.hasMore &&
                          state.library.items.length === state.library.total &&
                          state.libraryError === null ? (
                          <p className="sr-only" role="status">
                            {t('catalogImagesSearchComplete', {
                              count: state.library.items.length
                            })}
                          </p>
                        ) : null}
                        {!state.libraryLoading &&
                          !state.library.hasMore &&
                          state.library.items.length !== state.library.total && (
                            <p role="status">{t('catalogImagesLibraryIncomplete')}</p>
                          )}
                        <div className="catalog-image-search">
                          <Input
                            aria-label={t('catalogImagesSearchStored')}
                            placeholder={t('catalogImagesSearch')}
                            value={libraryQuery}
                            onChange={event => {
                              setLibraryQuery(event.target.value);
                              setLibraryPage(1);
                            }}
                          />
                          {(libraryQuery.trim() !== '' ||
                            state.library.hasMore ||
                            state.library.items.length !== state.library.total) && (
                            <p className="field-hint">
                              {t('catalogImagesSearchCoverage', {
                                loaded: state.library.items.length,
                                total: state.library.total,
                                found: libraryFound.length
                              })}
                            </p>
                          )}
                        </div>
                        <div className="catalog-image-select-toolbar">
                          <Checkbox
                            label={t('catalogImagesSelectFound', { count: foundIds.length })}
                            checked={foundIds.length > 0 && foundIds.every(id => selected.has(id))}
                            indeterminate={
                              foundIds.some(id => selected.has(id)) &&
                              !foundIds.every(id => selected.has(id))
                            }
                            disabled={
                              state.busy ||
                              state.libraryLoading ||
                              state.libraryError !== null ||
                              foundIds.length === 0
                            }
                            onChange={checked =>
                              setSelected(previous => {
                                const next = new Set(previous);
                                for (const id of foundIds)
                                  if (checked) next.add(id);
                                  else next.delete(id);
                                return next;
                              })
                            }
                          />
                        </div>
                        {selectedEntries.length > 0 && (
                          <div
                            className="catalog-image-selection"
                            role="region"
                            aria-label={t('catalogImagesManage')}
                          >
                            <strong>
                              {t('catalogImagesSelected', {
                                count: selectedEntries.length,
                                size: sizeLabel(selectedBytes)
                              })}
                            </strong>
                            <div className="catalog-image-selection-actions">
                              <Button
                                variant="secondary"
                                disabled={
                                  state.busy ||
                                  state.libraryLoading ||
                                  state.libraryError !== null ||
                                  !selectedEntries.some(entry => entry.active && selectable(entry))
                                }
                                onClick={() =>
                                  setBulkConfirm({
                                    kind: 'remove',
                                    entries: selectedEntries.filter(
                                      entry => entry.active && selectable(entry)
                                    )
                                  })
                                }
                              >
                                {t('catalogImagesRemoveSelected')}
                              </Button>
                              <Button
                                color="error"
                                variant="outline"
                                disabled={
                                  state.busy ||
                                  state.libraryLoading ||
                                  state.libraryError !== null ||
                                  selectedEntries.some(entry => !selectable(entry))
                                }
                                onClick={() =>
                                  setBulkConfirm({ kind: 'revoke', entries: selectedEntries })
                                }
                              >
                                {t('catalogImagesDeleteSelected', {
                                  count: selectedEntries.length
                                })}
                              </Button>
                            </div>
                          </div>
                        )}
                        {state.bulkProgress && (
                          <p role="status">{t('catalogImagesBulkProgress', state.bulkProgress)}</p>
                        )}
                        {state.bulkResult && (
                          <div className="catalog-image-status" role="status">
                            <p>{t('catalogImagesBulkResult', state.bulkResult)}</p>
                            {state.bulkResult.failed > 0 && <p>{t('catalogImagesBulkStopped')}</p>}
                            <Button
                              variant="ghost"
                              disabled={state.busy || state.libraryLoading}
                              onClick={() => {
                                void state.refresh();
                              }}
                            >
                              {t('catalogPublicationCheck')}
                            </Button>
                          </div>
                        )}
                        <ul className="catalog-image-library-list">
                          {libraryShown.map(entry => {
                            const pending =
                              entry.publicationState !== 'ready' ||
                              state.pendingRevocations.has(entry.publicationId);
                            return (
                              <li key={entry.id} className="catalog-image-library-row">
                                <Checkbox
                                  aria-label={t('catalogImagesSelectImage', {
                                    name: imageLabel(entry)
                                  })}
                                  checked={selected.has(entry.id)}
                                  disabled={state.busy || pending || state.libraryError !== null}
                                  onChange={checked => toggleSelected(entry.id, checked)}
                                />
                                {!pending && (
                                  <span className="catalog-image-library-thumb">
                                    <img
                                      src={entry.publicUrl}
                                      alt={
                                        entry.classification.mode === 'matched'
                                          ? `${entry.classification.garment} / ${entry.classification.color}`
                                          : t('catalogImagesRandomMode')
                                      }
                                      loading="lazy"
                                      decoding="async"
                                      referrerPolicy="no-referrer"
                                    />
                                  </span>
                                )}
                                <div className="catalog-image-library-info">
                                  {entry.classification.mode === 'matched' && (
                                    <span className="catalog-image-library-name">
                                      {imageLabel(entry)}
                                    </span>
                                  )}
                                  <div className="catalog-image-library-meta">
                                    <small>{sizeLabel(entry.sizeBytes)}</small>
                                    <small>
                                      {t(
                                        entry.active
                                          ? 'catalogImagesLibraryActive'
                                          : 'catalogImagesLibraryRetained'
                                      )}
                                    </small>
                                    {entry.inUse && <small>{t('catalogImagesLibraryInUse')}</small>}
                                  </div>
                                  {pending ? (
                                    <small role="status">
                                      {t(
                                        entry.publicationState === 'purge_unknown'
                                          ? 'catalogImagesLibraryUnknown'
                                          : 'catalogImagesLibraryDeleting'
                                      )}
                                    </small>
                                  ) : (
                                    <div className="catalog-image-library-actions">
                                      <a
                                        className="catalog-image-open"
                                        href={entry.publicUrl}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        aria-label={t('catalogImagesOpenPicture')}
                                        title={t('catalogImagesOpenPicture')}
                                      >
                                        <ExternalLink
                                          size={ICON_SIZE}
                                          strokeWidth={ICON_STROKE}
                                          aria-hidden="true"
                                        />
                                      </a>
                                      <IconButton
                                        label={t('catalogImagesDeletePicture')}
                                        title={t('catalogImagesDeletePicture')}
                                        variant="ghost"
                                        disabled={state.busy || state.libraryError !== null}
                                        onClick={() => setRevoking(entry)}
                                      >
                                        <Trash2
                                          size={ICON_SIZE}
                                          strokeWidth={ICON_STROKE}
                                          aria-hidden="true"
                                        />
                                      </IconButton>
                                    </div>
                                  )}
                                </div>
                              </li>
                            );
                          })}
                        </ul>
                        {libraryFound.length === 0 && <p>{t('catalogImagesNoMatches')}</p>}
                        <Pagination
                          className="catalog-image-pagination"
                          page={visibleLibraryPage}
                          pageCount={libraryPages}
                          onChange={setLibraryPage}
                          label={t('catalogImagesPages')}
                          previousLabel={t('catalogImagesPrevious')}
                          nextLabel={t('catalogImagesNext')}
                        />
                      </>
                    )}
                    {state.library?.hasMore && (
                      <Button
                        type="button"
                        variant="link"
                        disabled={state.libraryLoading || state.busy}
                        onClick={() => void state.moreLibrary()}
                      >
                        {t('catalogImagesLoadMore')}
                      </Button>
                    )}
                  </section>
                )}
              </>
            )}
            {surface === 'history' && (
              <>
                {state.imports && state.imports.items.length > 0 && (
                  <>
                    <div className="catalog-image-history">
                      {state.imports.items.map(item => (
                        <Button
                          key={item.id}
                          type="button"
                          variant="ghost"
                          aria-pressed={state.job?.id === item.id}
                          disabled={state.busy}
                          onClick={() => {
                            void state.selectJob(item.id);
                            setSurface('status');
                          }}
                        >
                          {t(stageKeys[item.state])} · {item.counts.ready + item.counts.reused}/
                          {item.counts.total}
                        </Button>
                      ))}
                    </div>
                    {state.imports.hasMore && (
                      <Button type="button" variant="link" onClick={() => void state.moreJobs()}>
                        {t('catalogImagesShowMore')}
                      </Button>
                    )}
                  </>
                )}
                {state.imports?.items.length === 0 && (
                  <EmptyState title={t('catalogImagesHistoryEmpty')} />
                )}
              </>
            )}
            <WindowEdge within={windowBody} />
          </div>
        </Modal>
      )}
      {pickingFolder && folderClient && (
        <FolderPicker
          teamId={teamId}
          client={folderClient}
          title={t(chooseFolder)}
          nested
          selectionId="material"
          allowRoot={false}
          onClose={() => setPickingFolder(false)}
          onSelect={folder => {
            setPickingFolder(false);
            if (folder.id === 'root') return;
            setSkipped(null);
            state.chooseFolder(folder);
            setSurface('upload');
          }}
        />
      )}
      {manualPrompt && (
        <Modal labelledBy={promptTitleId} nested size="lg" onClose={() => setManualPrompt(false)}>
          <h3 id={promptTitleId}>{t('catalogImagesCopyPrompt')}</h3>
          <Textarea
            aria-label={t('catalogImagesCopyPrompt')}
            readOnly
            rows={14}
            value={CATALOG_IMAGE_PROMPT}
            onFocus={event => event.currentTarget.select()}
          />
          <Button type="button" variant="secondary" onClick={() => setManualPrompt(false)}>
            {t('teamClose')}
          </Button>
        </Modal>
      )}
      {bulkConfirm && (
        <Modal
          nested
          size="md"
          title={t(
            bulkConfirm.kind === 'remove'
              ? 'catalogImagesBulkRemoveTitle'
              : 'catalogImagesBulkDeleteTitle',
            { count: bulkConfirm.entries.length }
          )}
          busy={state.busy}
          onClose={() => {
            if (!state.busy) setBulkConfirm(null);
          }}
        >
          <div className="catalog-image-dialog">
            {state.bulkProgress && (
              <>
                <p role="status">{t('catalogImagesBulkProgress', state.bulkProgress)}</p>
                <Progress
                  label={t('catalogImagesManage')}
                  value={
                    state.bulkProgress.total > 0
                      ? (state.bulkProgress.done / state.bulkProgress.total) * 100
                      : 0
                  }
                />
              </>
            )}
            <p className="catalog-image-confirm-summary">
              {t('catalogImagesSelectionSize', {
                count: bulkConfirm.entries.length,
                size: sizeLabel(
                  bulkConfirm.entries.reduce((sum, entry) => sum + entry.sizeBytes, 0)
                )
              })}
            </p>
            {bulkConfirm.kind === 'remove' ? (
              <p className="field-hint">{t('catalogImagesBulkRemoveBody')}</p>
            ) : (
              <>
                {bulkConfirm.entries.some(entry => entry.inUse) && (
                  <div className="catalog-image-confirm-warning">
                    <strong>
                      {t('catalogImagesSelectedInUse', {
                        count: bulkConfirm.entries.filter(entry => entry.inUse).length
                      })}
                    </strong>
                    <p>{t('catalogImagesDeleteLinksWarning')}</p>
                  </div>
                )}
                <p className="field-hint">{t('catalogImagesDeleteSpaceHint')}</p>
              </>
            )}
            <div className="settings-section-actions">
              <Button variant="ghost" disabled={state.busy} onClick={() => setBulkConfirm(null)}>
                {t('cancel')}
              </Button>
              <Button
                color={bulkConfirm.kind === 'revoke' ? 'error' : 'success'}
                loading={state.busy}
                onClick={async () => {
                  const action = bulkConfirm;
                  const result = await state.batchChangePictures(action.entries, action.kind);
                  setBulkConfirm(null);
                  // Stopped half way: what was not done stays chosen, to be tried again.
                  const accepted = result?.accepted ?? 0;
                  if (accepted === action.entries.length) return setSelected(new Set());
                  const done = new Set(action.entries.slice(0, accepted).map(entry => entry.id));
                  setSelected(previous => new Set([...previous].filter(id => !done.has(id))));
                }}
              >
                {t(
                  bulkConfirm.kind === 'remove'
                    ? 'catalogImagesRemovePicture'
                    : 'catalogImagesDeleteConfirm'
                )}
              </Button>
            </div>
          </div>
        </Modal>
      )}
      {revoking && (
        <Modal title={revocationLabel} nested size="sm" onClose={() => setRevoking(null)}>
          <div className="catalog-image-dialog">
            <p>{t('catalogImagesRevokeImpact')}</p>
            <p className="field-hint">{t('catalogImagesCleanupCapacity')}</p>
            <div className="settings-section-actions">
              <Button type="button" variant="ghost" onClick={() => setRevoking(null)}>
                {t('teamClose')}
              </Button>
              <Button
                type="button"
                color="error"
                disabled={state.busy}
                onClick={() => {
                  void state.revokePicture(revoking);
                  setRevoking(null);
                }}
              >
                {revocationLabel}
              </Button>
            </div>
          </div>
        </Modal>
      )}
    </>
  );
}

function GalleryPicture({
  entry,
  busy,
  canManage,
  onRemove,
  onRevoke
}: {
  entry: CatalogImageDictionaryEntry;
  busy: boolean;
  canManage: boolean;
  onRemove: () => void;
  onRevoke: () => void;
}) {
  const { t } = useI18n();
  const anchor = useRef<HTMLSpanElement>(null);
  const [open, setOpen] = useState(false);
  const label =
    entry.classification.mode === 'matched'
      ? `${entry.classification.garment} / ${entry.classification.color}`
      : t('catalogImagesRandomMode');
  return (
    <li className="catalog-image-tile">
      <a
        className="catalog-image-preview"
        href={entry.publicUrl}
        target="_blank"
        rel="noopener noreferrer"
        aria-label={`${t('catalogImagesOpenPicture')}: ${label}`}
      >
        <img
          src={entry.publicUrl}
          alt={label}
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
        />
      </a>
      {entry.classification.mode === 'matched' && (
        <span className="catalog-image-caption">{label}</span>
      )}
      {canManage && (
        <span ref={anchor} className="catalog-image-tile-menu">
          <IconButton
            title=""
            label={`${t('catalogImagesActions')}: ${label}`}
            variant="ghost"
            disabled={busy}
            onClick={() => setOpen(true)}
          >
            <MoreHorizontal />
          </IconButton>
          <DropdownMenu
            open={open}
            onClose={() => setOpen(false)}
            anchor={anchor}
            label={label}
            items={[
              {
                id: 'remove',
                label: t('catalogImagesRemovePicture'),
                disabled: busy,
                onSelect: onRemove
              },
              {
                id: 'revoke',
                label: t('catalogImagesRevokePicture'),
                disabled: busy,
                onSelect: onRevoke
              }
            ]}
          />
        </span>
      )}
    </li>
  );
}
