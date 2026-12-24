import { useCallback, useEffect, useRef, useState } from 'react';
import { noteCatalogUi } from '../catalog-updater/analytics';
import { trackMaterialAction } from '../materials/materialActionAnalytics';
import '../catalog-updater/catalog-windows.css';
import { ReasonButton } from '../catalog-updater/CatalogWindow';
import { navigateTo } from '../../lib/navigation';
import { catalogManagerRoute } from '../routes';
import { Copy, ExternalLink, MoreHorizontal, Plus, RefreshCw, Trash2, X } from 'lucide-react';
import type { ProductCatalogSummary, UnfinishedCatalogCreation } from '../../api/team';
import { launchApi, teamApi, type TrashMaterialResult } from '../../api/team';
import { DeleteItemsDialog } from '../DeleteItemsDialog';
import { keptInTrash, keptMessage, type DeletionTold } from '../deletionEffect';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons';
import {
  Button,
  ConfirmDialog,
  DropdownMenu,
  ErrorState,
  IconButton,
  LoadingState,
  Modal,
  uiClasses
} from '../../components/ui/index';
import { useToasts } from '../../components/toast';
import { useI18n, type TranslationKey } from '../../i18n';
import { isR2Space } from '../../api/space-storage';
import { useCatalogFeedSpace } from './CatalogFeedAddress';
import { teamErrorMessageFor } from '../errors';
import { privateCacheActor } from '../private-cache-scope';
import { plannedCatalogName } from './catalogName';
import type { RestitchDurationValue } from '../../components/ui/index';
import { useTeam } from '../TeamContext';
import { useCatalogVideoR2Team } from './useCatalogVideoR2Team';
import type { CatalogVideoR2Client } from '../../api/team-catalog-video-r2';
import {
  CreateProductCatalogDialog,
  forgetSettledPendingCatalogCreation,
  pendingCatalogCreationStorageKey,
  rememberPendingCatalogCreation,
  type CreateProductCatalogClient
} from './CreateProductCatalogDialog';

export interface VideoProductCatalogClient extends CreateProductCatalogClient {
  listProductCatalogs: (teamId: string, videoId: string) => Promise<ProductCatalogSummary[]>;
  trashMaterial: (input: {
    teamId: string;
    materialId: string;
    idempotencyKey: string;
    permanent?: boolean;
    withCatalogs?: readonly string[];
  }) => Promise<TrashMaterialResult>;
  /** R2 spaces: the way back a removed catalog's toast offers. */
  restoreMaterial?: (input: {
    teamId: string;
    materialId: string;
    idempotencyKey: string;
  }) => Promise<unknown>;
  /** 1.4.3: the person's own unfinished creations for the video, from any browser. */
  listUnfinishedProductCatalogCreations?: (
    teamId: string,
    videoId: string
  ) => Promise<UnfinishedCatalogCreation[]>;
}

const defaultClient: VideoProductCatalogClient = {
  ...teamApi,
  readNameTemplates: teamId => launchApi.nameTemplates(teamId)
};

type View =
  | { kind: 'loading' }
  | { kind: 'list' }
  /**
   * `fromList`: the form was opened from the list, so closing it goes back there. Decided when it
   * opens — read from the catalogs after a create, the first catalog made the list non-empty, and
   * "Done" on its result opened a second window instead of closing (024).
   */
  | { kind: 'create'; replaces: ProductCatalogSummary | null; fromList: boolean };

/**
 * `https://www.offer.example/path?sub=2` → `offer.example/path?sub=2`. Two variations are usually
 * the same offer with a different sub-id, so the host alone read the same on every row; the rest
 * of the link is what tells them apart, cut with an ellipsis where it runs long.
 */
function shortLink(link: string): string {
  return link.replace(/^https?:\/\/(www\.)?/iu, '');
}

/**
 * Whether this browser started a catalog for the video that has not finished yet (1.4.3). Such a
 * creation is not a catalog the server lists, so without this the list showed only the finished
 * ones and a reopened creation looked lost.
 */
function hasRunningCreation(teamId: string, videoId: string): boolean {
  const actor = privateCacheActor();
  if (!actor) return false;
  try {
    const key = localStorage.getItem(pendingCatalogCreationStorageKey(actor, teamId, videoId));
    return Boolean(key && /^product-catalog:[0-9a-f-]{36}$/iu.test(key));
  } catch {
    return false;
  }
}

/** What an unfinished creation is doing, in the words its row shows. */
function creationStatus(creation: UnfinishedCatalogCreation): TranslationKey {
  if (creation.setState === 'cancel_requested') return 'productCatalogCreationCanceling';
  if (creation.agentSilent) return 'productCatalogCreationAgentSilent';
  if (creation.setState === 'unknown' || creation.unknownCount > 0)
    return 'productCatalogCreationAttention';
  if (
    creation.restitch &&
    creation.requestedCount !== null &&
    creation.registeredCount < creation.requestedCount
  )
    return creation.workingCount > 0
      ? 'productCatalogCreationStitching'
      : 'productCatalogCreationWaitingComputer';
  return 'productCatalogCreationAssembling';
}

/**
 * A creation can be canceled while its videos are still being made — and when every video is
 * ready but the catalog was not assembled and the attempt stopped (`interrupted`): the server
 * cancels that too (service_cancel_initial_catalog_video keeps the ready videos), and without it
 * the row had «Показати прогрес» and nothing else (beta 2026-11-26). A ready set the server is
 * assembling right now is left alone.
 */
function creationCancelable(creation: UnfinishedCatalogCreation): boolean {
  if (!creation.restitch || creation.setState === null) return false;
  if (creation.setState === 'ready') return creation.intentState === 'interrupted';
  return !['cancel_requested', 'canceled'].includes(creation.setState);
}

function durationOf(creation: UnfinishedCatalogCreation): RestitchDurationValue | undefined {
  const value = creation.duration;
  return value && typeof value.finalDurationMode === 'string'
    ? (value as unknown as RestitchDurationValue)
    : undefined;
}

/**
 * Where the window opens: on the list when there is a catalog or a creation still running,
 * straight on the form when there is nothing to list.
 */
function openView(loaded: {
  found: ProductCatalogSummary[];
  open: UnfinishedCatalogCreation[] | null;
}): View {
  return loaded.found.length > 0 || (loaded.open?.length ?? 0) > 0
    ? { kind: 'list' }
    : { kind: 'create', replaces: null, fromList: false };
}

/** While a creation is unfinished its row re-reads the server this often. */
const UNFINISHED_REFRESH_MS = 15_000;

/**
 * A video's catalogs (022; variations in 024, US15).
 *
 * One video runs on several ad accounts, each with its own link, so it has several catalogs —
 * `IN 40_v1_catalog`, `IN 40_v2_catalog` — named the way the owner names them on Meta. They open
 * as one list where each row copies its name, copies its link and opens the sheet in one press;
 * re-creating and removing are in the row's menu, and a new variation is on the same screen.
 * Removing moves the sheet to the trash, where it can be restored as the same variation, so
 * trying a link costs nothing to take back.
 *
 * A video with no catalog opens straight on the form: there is nothing to list.
 */
export function ProductCatalogMenuDialog({
  teamId,
  video,
  client = defaultClient,
  videoR2Client,
  onClose,
  onChanged
}: {
  teamId: string;
  video: { id: string; name: string; parentFolderId?: string | null };
  client?: VideoProductCatalogClient;
  /** 050: where the R2 option of each catalog is read; the space's own API by default. */
  videoR2Client?: CatalogVideoR2Client;
  onClose: () => void;
  onChanged?: () => void;
  /**
   * The way to the catalog manager (070, T057): every catalog of the space, with its
   * updates. From the manager itself it is the way back.
   */
  onOpenManager?: () => void;
}) {
  const { t } = useI18n();
  const { push } = useToasts();
  const { can } = useTeam();
  const feed = useCatalogFeedSpace(teamId);
  const [catalogs, setCatalogs] = useState<ProductCatalogSummary[]>([]);
  // null: the server could not say; the list then falls back to this browser's memory.
  const [unfinished, setUnfinished] = useState<UnfinishedCatalogCreation[] | null>(null);
  const [confirmCancel, setConfirmCancel] = useState<UnfinishedCatalogCreation | null>(null);
  const cancelIds = useRef(new Map<string, string>());
  const [view, setView] = useState<View>({ kind: 'loading' });
  const [loadError, setLoadError] = useState(false);
  // 050: a catalog with its video in R2 is deleted for good, so it asks first.
  const videoR2 = useCatalogVideoR2Team(teamId, videoR2Client);
  const [confirmRemove, setConfirmRemove] = useState<ProductCatalogSummary | null>(null);
  // A space on Soty storage asks first too, in the one delete window (20270221110000).
  const spaceR2 = isR2Space(teamId);

  const load = useCallback(async () => {
    setLoadError(false);
    try {
      const found = await Promise.race([
        client.listProductCatalogs(teamId, video.id),
        new Promise<ProductCatalogSummary[]>((_, reject) =>
          window.setTimeout(() => reject(new Error('CATALOG_LIST_TIMEOUT')), 8_000)
        )
      ]);
      setCatalogs(found);
      // A creation still running is shown beside the finished catalogs. Its list is a
      // convenience: when it fails, the catalogs still open.
      let open: UnfinishedCatalogCreation[] | null = null;
      if (client.listUnfinishedProductCatalogCreations && client.createProductCatalogVideo) {
        try {
          open = await client.listUnfinishedProductCatalogCreations(teamId, video.id);
        } catch {
          open = null;
        }
      }
      setUnfinished(open);
      return { found, open };
    } catch {
      setLoadError(true);
      return null;
    }
  }, [client, teamId, video.id]);

  /** Where the window opens, once a memory of this browser the server no longer backs is gone. */
  const settle = (loaded: {
    found: ProductCatalogSummary[];
    open: UnfinishedCatalogCreation[] | null;
  }): View => {
    const actor = privateCacheActor();
    if (actor && loaded.open !== null && loaded.found.length === 0 && loaded.open.length === 0) {
      try {
        forgetSettledPendingCatalogCreation(
          pendingCatalogCreationStorageKey(actor, teamId, video.id)
        );
      } catch {
        /* Storage may be unavailable; the form then reads the same nothing. */
      }
    }
    return openView(loaded);
  };
  const settleRef = useRef(settle);
  settleRef.current = settle;

  useEffect(() => {
    let active = true;
    void load().then(loaded => {
      if (active && loaded) setView(settleRef.current(loaded));
    });
    return () => {
      active = false;
    };
  }, [load]);

  // An unfinished creation moves on its own; its row follows the server while the list is open.
  const watching = view.kind === 'list' && (unfinished?.length ?? 0) > 0;
  useEffect(() => {
    if (!watching) return;
    const timer = window.setInterval(() => void load(), UNFINISHED_REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [watching, load]);

  const creationName = (creation: UnfinishedCatalogCreation) =>
    plannedCatalogName(video.name, creation.variant, creation.nameTemplate);

  /** Reopen the creation dialog on a creation the server listed, with the person's inputs. */
  const showProgress = (creation: UnfinishedCatalogCreation) => {
    const actor = privateCacheActor();
    if (actor) {
      try {
        const duration = durationOf(creation);
        rememberPendingCatalogCreation(pendingCatalogCreationStorageKey(actor, teamId, video.id), {
          key: creation.idempotencyKey,
          link: creation.sourceLink ?? '',
          count: creation.productCount === null ? '' : String(creation.productCount),
          restitch: creation.restitch,
          copyVideoToR2: creation.copyVideoToR2,
          variationCount: String(creation.variationCount ?? 1),
          ...(duration ? { duration } : {}),
          name: creationName(creation)
        });
      } catch {
        push({ tone: 'error', text: t('catalogPublicationStorageError') });
        return;
      }
    }
    const replaces = creation.replacesMaterialId
      ? (catalogs.find(catalog => catalog.id === creation.replacesMaterialId) ?? null)
      : null;
    setView({ kind: 'create', replaces, fromList: true });
  };

  const cancelCreation = async (creation: UnfinishedCatalogCreation) => {
    const key = creation.idempotencyKey;
    // The same cancel request on a retry, so a lost answer cannot cancel twice.
    const requestId = cancelIds.current.get(key) ?? crypto.randomUUID();
    cancelIds.current.set(key, requestId);
    setUnfinished(current =>
      current
        ? current.map(item =>
            item.idempotencyKey === key ? { ...item, setState: 'cancel_requested' } : item
          )
        : current
    );
    try {
      await (client.cancelProductCatalogVideo ?? teamApi.cancelProductCatalogVideo)(
        teamId,
        key,
        requestId
      );
      push({
        tone: 'success',
        text: t('productCatalogCreationCanceled', { name: creationName(creation) })
      });
    } catch (cause) {
      push({ tone: 'error', text: teamErrorMessageFor(cause, t) });
    } finally {
      void load();
    }
  };

  const copy = async (text: string, done: TranslationKey) => {
    try {
      await navigator.clipboard.writeText(text);
      // A name copied is not an address copied.
      if (done !== 'productCatalogNameCopied')
        noteCatalogUi('copy_link', { source: 'video_catalogs' });
      push({ tone: 'success', text: t(done) });
    } catch {
      if (done !== 'productCatalogNameCopied')
        noteCatalogUi('copy_link', { source: 'video_catalogs' }, 'UNKNOWN');
      push({ tone: 'error', text: t('teamToastLinkCopyFailed') });
    }
  };

  const restore = async (catalog: ProductCatalogSummary) => {
    try {
      await client.restoreMaterial?.({
        teamId,
        materialId: catalog.id,
        idempotencyKey: `catalog-restore:${crypto.randomUUID()}`
      });
      push({ tone: 'success', text: t('teamToastRestored') });
      onChanged?.();
    } catch (cause) {
      push({ tone: 'error', text: teamErrorMessageFor(cause, t) });
    } finally {
      void load();
    }
  };

  const remove = async (catalog: ProductCatalogSummary, permanent = false, told?: DeletionTold) => {
    // Off the list at once; back on it only if the trash refused.
    setCatalogs(current => current.filter(item => item.id !== catalog.id));
    try {
      const result = await client.trashMaterial({
        teamId,
        materialId: catalog.id,
        idempotencyKey: `catalog-remove:${crypto.randomUUID()}`,
        ...(permanent ? { permanent: true, withCatalogs: told?.withCatalogs } : {})
      });
      trackMaterialAction({ action: 'trash', surface: 'inline', count: 1, teamId });
      if (permanent && keptInTrash(result.deletion))
        push({ tone: 'info', text: keptMessage(t, result.deletion, told?.standing) });
      else if (permanent) push({ tone: 'success', text: t('teamToastDeletedForever') });
      else
        push({
          tone: 'success',
          text: t('productCatalogRemoved', { name: catalog.name }),
          ...(spaceR2 && client.restoreMaterial
            ? { action: { label: t('teamUndo'), run: () => void restore(catalog) } }
            : {})
        });
      onChanged?.();
    } catch (cause) {
      push({ tone: 'error', text: teamErrorMessageFor(cause, t) });
      void load();
    }
  };

  const closeButton = (
    <IconButton variant="ghost" size="sm" label={t('catalogUpdaterClose')} onClick={onClose}>
      <X size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
    </IconButton>
  );
  if (view.kind === 'loading')
    return (
      /* The list's own size and anatomy while it loads (070, T058; from 024 T133): it used to
         open as a small window with a spinner and then grow into the list, or say only
         «Повторити» when the read failed. */
      <Modal
        title={t('productCatalogListTitle')}
        onClose={onClose}
        headerAction={closeButton}
        size="md"
        className="catalog-window"
      >
        <div className="team-dialog-form product-catalog-dialog">
          {loadError ? (
            <ErrorState
              message={t('productCatalogListLoadFailed')}
              retryLabel={t('tryAgain')}
              onRetry={() =>
                void load().then(loaded => {
                  if (loaded) setView(settle(loaded));
                })
              }
            />
          ) : (
            <LoadingState count={3} label={t('loading')} />
          )}
        </div>
      </Modal>
    );

  if (view.kind === 'create') {
    const backToList = view.fromList;
    return (
      <CreateProductCatalogDialog
        teamId={teamId}
        video={video}
        replaces={view.replaces}
        // A variation sits beside finished catalogs. «Показати прогрес» on a
        // video's first, unfinished creation opens from the list too, and was
        // titled «Нова варіація каталогу» (1.4.3).
        variation={view.fromList && catalogs.length > 0}
        initialCount={catalogs.at(-1)?.productCount}
        client={client}
        onClose={() => {
          if (!backToList) {
            onClose();
            return;
          }
          void load();
          setView({ kind: 'list' });
        }}
        onCreated={() => {
          onChanged?.();
          void load();
        }}
      />
    );
  }

  const mayMake = can('upload');
  // The server's list when it answered; this browser's memory only when it could not.
  const running =
    unfinished === null &&
    Boolean(client.createProductCatalogVideo) &&
    hasRunningCreation(teamId, video.id);
  return (
    <Modal
      title={t('productCatalogListTitle')}
      onClose={onClose}
      headerAction={closeButton}
      size="md"
      className="catalog-window"
      footer={
        mayMake ? (
          <ReasonButton
            type="button"
            variant="primary"
            reason={t('productCatalogListHint')}
            onClick={() => setView({ kind: 'create', replaces: null, fromList: true })}
          >
            <Plus size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
            {t('productCatalogNewVariation')}
          </ReasonButton>
        ) : undefined
      }
    >
      <div className="team-dialog-form product-catalog-dialog">
        <p className="product-catalog-dialog-name">{video.name}</p>
        <ul className="product-catalog-list">
          {running && (
            <li className="product-catalog-row">
              <div
                className="product-catalog-row-text"
                role="status"
                aria-describedby="product-catalog-running-hint"
                title={t('productCatalogCreationRunningHint')}
              >
                <strong>{t('productCatalogCreationRunning')}</strong>
                <span id="product-catalog-running-hint" className="sr-only">
                  {t('productCatalogCreationRunningHint')}
                </span>
              </div>
              <div className="product-catalog-row-actions">
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  onClick={() => setView({ kind: 'create', replaces: null, fromList: true })}
                >
                  {t('productCatalogCreationShow')}
                </Button>
              </div>
            </li>
          )}
          {unfinished?.map(creation => (
            <UnfinishedCreationRow
              key={creation.idempotencyKey}
              creation={creation}
              name={creationName(creation)}
              mayCancel={mayMake && creationCancelable(creation)}
              onShow={() => showProgress(creation)}
              onCancel={() => setConfirmCancel(creation)}
            />
          ))}
          {catalogs.map(catalog => (
            <CatalogRow
              key={catalog.id}
              catalog={catalog}
              feed={feed}
              mayChange={mayMake}
              onCopyName={() => void copy(catalog.name, 'productCatalogNameCopied')}
              onCopyLink={() =>
                void copy(catalog.sheetUrl, feed ? 'catalogFeedCopied' : 'productCatalogLinkCopied')
              }
              onRecreate={() => setView({ kind: 'create', replaces: catalog, fromList: true })}
              onOpenInManager={() => {
                navigateTo(catalogManagerRoute(teamId, catalog.id));
                onClose();
              }}
              onRemove={() =>
                spaceR2 || videoR2.row(catalog.id).enabled
                  ? setConfirmRemove(catalog)
                  : void remove(catalog)
              }
            />
          ))}
        </ul>
      </div>
      {confirmCancel && (
        <ConfirmDialog
          nested
          title={t('productCatalogCreationCancelTitle')}
          body={t('productCatalogCreationCancelBody', { name: creationName(confirmCancel) })}
          confirmLabel={t('productCatalogCreationCancelConfirm')}
          cancelLabel={t('productCatalogCreationKeep')}
          onCancel={() => setConfirmCancel(null)}
          onConfirm={() => {
            const creation = confirmCancel;
            setConfirmCancel(null);
            void cancelCreation(creation);
          }}
        />
      )}
      {confirmRemove && spaceR2 && (
        <DeleteItemsDialog
          nested
          teamId={teamId}
          ids={[confirmRemove.id]}
          names={[confirmRemove.name]}
          onCancel={() => setConfirmRemove(null)}
          onConfirm={(permanent, told) => {
            const catalog = confirmRemove;
            setConfirmRemove(null);
            void remove(catalog, permanent, told);
          }}
        />
      )}
      {confirmRemove && !spaceR2 && (
        <ConfirmDialog
          nested
          title={t('catalogVideoR2DeleteTitle')}
          body={t('catalogVideoR2DeleteBody', { name: confirmRemove.name })}
          confirmLabel={t('catalogVideoR2DeleteConfirm')}
          cancelLabel={t('teamCancel')}
          onCancel={() => setConfirmRemove(null)}
          onConfirm={() => {
            const catalog = confirmRemove;
            setConfirmRemove(null);
            void remove(catalog);
          }}
        />
      )}
    </Modal>
  );
}

/** One of the person's creations for the video that has not finished. */
function UnfinishedCreationRow({
  creation,
  name,
  mayCancel,
  onShow,
  onCancel
}: {
  creation: UnfinishedCatalogCreation;
  name: string;
  mayCancel: boolean;
  onShow: () => void;
  onCancel: () => void;
}) {
  const { t } = useI18n();
  const progress =
    creation.restitch && creation.requestedCount
      ? t('catalogVideoCreationProgress', {
          ready: creation.registeredCount,
          total: creation.requestedCount
        })
      : null;
  return (
    <li className="product-catalog-row">
      <div className="product-catalog-row-text" role="status">
        <strong title={name}>{name}</strong>
        <small>
          {t(creationStatus(creation))}
          {progress ? ` · ${progress}` : ''}
        </small>
      </div>
      <div className="product-catalog-row-actions">
        <Button
          type="button"
          size="sm"
          variant="secondary"
          aria-label={t('productCatalogCreationShowOf', { name })}
          onClick={onShow}
        >
          {t('productCatalogCreationShow')}
        </Button>
        {mayCancel && (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            aria-label={t('productCatalogCreationCancelOf', { name })}
            onClick={onCancel}
          >
            {t('productCatalogCreationCancel')}
          </Button>
        )}
      </div>
    </li>
  );
}

function CatalogRow({
  catalog,
  feed = false,
  mayChange,
  onCopyName,
  onCopyLink,
  onRecreate,
  onRemove,
  onOpenInManager
}: {
  catalog: ProductCatalogSummary;
  /** 057: the catalog of an R2 space is a feed; its link is the feed's address. */
  feed?: boolean;
  mayChange: boolean;
  onCopyName: () => void;
  onCopyLink: () => void;
  onRecreate: () => void;
  onRemove: () => void;
  onOpenInManager: () => void;
}) {
  const { t } = useI18n();
  const [menuOpen, setMenuOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  return (
    <li className="product-catalog-row">
      <div className="product-catalog-row-text">
        <strong title={catalog.name}>{catalog.name}</strong>
        <small>
          {t('productCatalogProducts', { count: catalog.productCount })} ·{' '}
          <span title={catalog.sourceLink}>{shortLink(catalog.sourceLink)}</span>
        </small>
      </div>
      <div className="product-catalog-row-actions">
        <Button
          type="button"
          size="sm"
          variant="ghost"
          aria-label={t('productCatalogCopyNameOf', { name: catalog.name })}
          onClick={onCopyName}
        >
          <Copy size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
          {t('productCatalogCopyName')}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          aria-label={t(feed ? 'catalogFeedCopyOf' : 'productCatalogCopyLinkOf', {
            name: catalog.name
          })}
          onClick={onCopyLink}
        >
          {t(feed ? 'catalogFeedCopy' : 'productCatalogCopyLinkShort')}
        </Button>
        <a
          className={`${uiClasses('button', { color: 'neutral', variant: 'ghost', size: 'sm' })} product-catalog-row-open`}
          href={catalog.sheetUrl}
          target="_blank"
          rel="noopener noreferrer"
          aria-label={t(feed ? 'catalogFeedOpenOf' : 'productCatalogOpenOf', {
            name: catalog.name
          })}
          title={feed ? t('catalogFeedOpenOf', { name: catalog.name }) : t('productCatalogOpen')}
        >
          <ExternalLink size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
        </a>
        <>
          <IconButton
            title=""
            ref={trigger}
            size="sm"
            variant="ghost"
            label={t('productCatalogActionsFor', { name: catalog.name })}
            onClick={() => setMenuOpen(true)}
          >
            <MoreHorizontal size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
          </IconButton>
          <DropdownMenu
            open={menuOpen}
            onClose={() => setMenuOpen(false)}
            anchor={trigger}
            label={t('productCatalogActionsFor', { name: catalog.name })}
            items={[
              {
                id: 'manager',
                label: t('catalogMenuOpenInManager'),
                icon: (
                  <ExternalLink size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
                ),
                onSelect: onOpenInManager
              },
              ...(mayChange
                ? [
                    {
                      id: 'recreate',
                      label: t('productCatalogRecreate'),
                      icon: (
                        <RefreshCw size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
                      ),
                      onSelect: onRecreate
                    },
                    {
                      id: 'remove',
                      label: t('productCatalogRemove'),
                      destructive: true,
                      icon: (
                        <Trash2 size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
                      ),
                      onSelect: onRemove
                    }
                  ]
                : [])
            ]}
          />
        </>
      </div>
    </li>
  );
}
