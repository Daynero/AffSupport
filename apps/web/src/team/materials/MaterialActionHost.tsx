import { Suspense, lazy, useRef, useState, type ReactNode } from 'react';
import { startLaunchWith } from '../launches/launchSeed';
import { recordOriginalResultDelivery } from '../library/original-result-analytics';
import type { TeamAnalyticsStorage, TeamPermissions } from '@video-compressor/shared';
import {
  Button,
  Checkbox,
  ConfirmDialog,
  ErrorState,
  FormField,
  Input,
  FileTrigger,
  LoadingState,
  Modal,
  Popover,
  type FileTriggerHandle
} from '../../components/ui/index';
import { useMaterialLink } from './useMaterialLink';
import { useI18n } from '../../i18n';
import { isR2Space, spaceStorageApi } from '../../api/space-storage';
import { DeleteItemsDialog } from '../DeleteItemsDialog';
import { buildTeamRoute, emptyTeamRouteQuery } from '../routes';
import { TeamApiError, teamApi } from '../../api/team';
import { useToasts } from '../../components/toast';
import { teamErrorMessageFor } from '../errors';
import { copyPromised } from '../../two-factor/clipboard';
import { copyCatalogAddress } from '../product-catalog/copyCatalogAddress';
import { FolderPicker, type FolderPickerClient } from '../catalog/FolderPicker';
import { useMaterialActions, type MaterialActionsClient } from '../catalog/useMaterialActions';
import type { ActionHandlers } from './useMaterialActionList';
import type { MaterialRef } from './actions';
import { MaterialNoteDialog, MaterialNotePopover } from './MaterialNote';
import { refreshOpenLinks, useOpenLinks } from './openLinks';
import { selectBaseName, useRenameDraft } from './useRenameDraft';

const MaterialTagMenu = lazy(() =>
  import('../labels/MaterialTagMenu').then(module => ({ default: module.MaterialTagMenu }))
);

const CloseLinksDialog = lazy(() =>
  import('./CloseLinksDialog').then(module => ({ default: module.CloseLinksDialog }))
);

/**
 * The surfaces an action opens, mounted beside the caller rather than inside it.
 *
 * A menu unmounts the moment it closes, so anything it opens has to live
 * somewhere that outlives it. The row menu used to solve this by rendering its
 * rename form and its folder picker *inside itself* — which is why moving a
 * file from a menu once cancelled the move the moment the picker was pressed,
 * and why the fix for that had to be rediscovered locally.
 *
 * Here the host owns them. It returns the handlers the registry needs and the
 * dialogs those handlers open, and a caller renders both: the handlers on the
 * control, the dialogs anywhere.
 */

export interface MaterialActionHostInput {
  teamId: string;
  material: MaterialRef;
  permissions: TeamPermissions;
  browseClient: FolderPickerClient;
  actionsClient?: MaterialActionsClient;
  storageKind?: TeamAnalyticsStorage | null;
  surface?: 'material' | 'catalog_manager';
  /** Where an upload into this folder lands. */
  destinationFolderId?: string | null;
  /** Replaced when an upload's name clashes with this exact material. */
  replaceMaterialId?: string | null;
  onChanged: () => void;
  /** Raised after a video is trashed, so its transcript companion follows. */
  onTrashed?: () => void;
  /** The delete was confirmed and is on its way: a surface that is only a card for it can go. */
  onTrashStarted?: () => void;
  /**
   * This material is a catalog of a space on Soty storage: «trash» deletes it at once and for
   * good (20261227220000), so it is asked first, in those words, and nothing offers an undo.
   */
  spaceCatalog?: boolean;
  /**
   * This material is a catalog and this is its address: the Google sheet of a Drive space, the CSV
   * feed of an R2 space. «Copy link» copies it instead of the file's own link — in the catalog
   * manager the file's Soty link led to a preview of the feed, and on Drive opened the sheet's
   * sharing dialog (production, 2026-12-07).
   */
  catalogAddress?: { url: string; feed: boolean };
  /**
   * Renaming where the name is drawn: a surface that has the row or tile on screen starts the
   * field there and answers true; the dialog below is the way for every place that has not (the
   * viewer, the details pane, search results) and for a surface that answers false.
   */
  inlineRename?: () => boolean;
  /**
   * The row or tile «Tags» and «Note» grow out of, read when they are chosen. Without it, or
   * when it answers null, they open as a dialog, as they do wherever there is no row to point at.
   */
  popoverAnchor?: () => HTMLElement | null;
}

export interface MaterialActionHostResult {
  /** The file operations, ready to hand to `useMaterialActionList`. */
  handlers: ActionHandlers;
  /** Everything those operations put on screen. Render it once, anywhere. */
  dialogs: ReactNode;
  busy: boolean;
}

export function useMaterialActionHost({
  teamId,
  material,
  permissions,
  browseClient,
  actionsClient,
  storageKind = null,
  surface = 'material',
  destinationFolderId = null,
  replaceMaterialId = null,
  onChanged,
  onTrashed,
  onTrashStarted,
  spaceCatalog = false,
  catalogAddress,
  inlineRename,
  popoverAnchor
}: MaterialActionHostInput): MaterialActionHostResult {
  const { t } = useI18n();
  const { push, dismiss } = useToasts();
  const [prompt, setPrompt] = useState<'rename' | 'move' | 'note' | 'tags' | null>(null);
  const [closingLinks, setClosingLinks] = useState(false);
  // «Закрити посилання» is offered by what the server says of this file or folder.
  useOpenLinks(teamId, material.id);
  const anchored = useRef<HTMLElement | null>(null);
  const uploadInput = useRef<FileTriggerHandle>(null);
  const link = useMaterialLink({
    teamId,
    materialId: material.id,
    sizeBytes: material.sizeBytes,
    storageKind,
    surface,
    canShare: permissions.edit
  });

  const actions = useMaterialActions({
    teamId,
    material: {
      id: material.id,
      teamId: material.teamId,
      name: material.name,
      kind: material.kind,
      category: material.category,
      parentFolderId: material.parentFolderId,
      sizeBytes: material.sizeBytes,
      fileExtension: material.fileExtension
    },
    client: actionsClient,
    storageKind,
    surface,
    destinationFolderId,
    onChanged
  });

  /**
   * The video's own words, on the clipboard.
   *
   * The transcript is a file beside the video, and reading it meant finding
   * that file — so the text a person had already paid to make was three
   * screens from the video it belongs to. The action appears only when the
   * companion says the text is there, which is why it can fetch on demand
   * rather than holding every transcript in memory.
   */
  const copyText = async () => {
    try {
      const variants = await teamApi.listVideoTextVariants(teamId, material.id);
      const usable = variants.variants.filter(
        variant => variant.ingestState === 'full' && !variant.truncated && variant.text
      );
      const ready = usable.find(variant => variant.kind === 'original');
      if (!ready?.text) {
        push({ tone: 'error', text: t('materialReasonNotReady') });
        return;
      }
      await navigator.clipboard.writeText(ready.text);
      recordOriginalResultDelivery(ready, 'copied');
      push({ tone: 'success', text: t('creativeLibraryTextCopied') });
    } catch (cause) {
      push({ tone: 'error', text: teamErrorMessageFor(cause, t) });
    }
  };

  /**
   * A folder cannot be put inside itself or inside a folder of its own (090, FR-006). The server
   * of a Soty-storage space moves any row anywhere it is told, so the picker's answer is checked
   * here, against the folder tree the explorer already draws: walk up from the destination and
   * see whether this folder is on the way.
   */
  const landsInsideItself = async (destinationId: string): Promise<boolean> => {
    if (material.kind !== 'folder' || destinationId === 'root') return false;
    const nodes = (await browseClient.listFolderTree?.(teamId).catch(() => null)) ?? [];
    const byKey = new Map<string, (typeof nodes)[number]>();
    for (const node of nodes) {
      byKey.set(node.driveFileId, node);
      byKey.set(node.id, node);
    }
    const own = byKey.get(material.id);
    const ownKeys = new Set([material.id, own?.id, own?.driveFileId]);
    let cursor = byKey.get(destinationId);
    if (!cursor) return ownKeys.has(destinationId);
    for (let steps = 0; cursor && steps < 1000; steps += 1) {
      if (ownKeys.has(cursor.id) || ownKeys.has(cursor.driveFileId)) return true;
      cursor = cursor.parentFolderId ? byKey.get(cursor.parentFolderId) : undefined;
    }
    return false;
  };

  const draft = useRenameDraft({
    material,
    rename: actions.rename,
    onDone: () => setPrompt(null)
  });
  const [confirmR2Trash, setConfirmR2Trash] = useState(false);
  // In a space on Soty storage a catalog is deleted for good, whichever way it was found to be one.
  const spaceR2 = isR2Space(teamId);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const trashNow = (forever = false, permanent = false) => {
    onTrashStarted?.();
    return actions.trash({ forever, permanent }).then(code => {
      if (!code) onTrashed?.();
    });
  };
  /**
   * A catalog with its video in R2 is deleted for good (owner decision 2026-11-11): the
   * copy is removed at once and the catalog cannot be restored. The manager's bulk delete
   * and the catalogs dialog said so; this menu, shared by the explorer and every manager
   * row, sent it to the trash without a word (found 2026-11-12). Asked only for files that
   * can be catalogs, and only when the space reports the option on for this one.
   */
  const trashWithR2Warning = async () => {
    // The catalog manager knows its row is a catalog: no need to ask the server what it is.
    if (spaceCatalog) {
      setConfirmR2Trash(true);
      return;
    }
    if (material.kind === 'file' && material.category !== 'video') {
      const signals = await teamApi.catalogVideoR2
        .listSignals(teamId, { signal: AbortSignal.timeout(5000) })
        .catch(() => []);
      if (signals.some(signal => signal.catalogMaterialId === material.id && signal.enabled)) {
        setConfirmR2Trash(true);
        return;
      }
    }
    // An R2 space asks first: the question carries «Видалити назавжди».
    if (spaceR2) {
      setConfirmDelete(true);
      return;
    }
    await trashNow();
  };

  /** The file's own address in Soty, on its preview: what a member opens from a chat. */
  const copySotyLink = async () => {
    const address =
      window.location.origin +
      buildTeamRoute({
        spaceId: teamId,
        section: 'explorer',
        query: {
          ...emptyTeamRouteQuery(),
          folderId: material.parentFolderId ?? null,
          itemId: material.id,
          open: true
        }
      });
    try {
      await navigator.clipboard.writeText(address);
      push({ tone: 'success', text: t('materialSotyLinkCopied') });
    } catch {
      push({ tone: 'error', text: t('quickCatalogCopyAllFailed') });
    }
  };

  /**
   * A file of an R2 space: its public address, which opens without Soty. The address is asked
   * for after the click, so the clipboard gets a promise and keeps the click's permission.
   */
  const copyShareLink = async () => {
    const address = spaceStorageApi.shareLink(teamId, material.id).then(result => result.url);
    // A file with metadata gets its clean copy first; most are ready before this is worth saying.
    let waiting: number | null = null;
    const slow = window.setTimeout(() => {
      waiting = push({
        tone: 'info',
        text: t('materialShareLinkPreparing'),
        progress: 'indeterminate',
        sticky: true
      });
    }, 1_000);
    const copied = await copyPromised(address);
    // Only the server saw the bytes: a WebM named .mp4 has no link either.
    const refused =
      !copied &&
      (await address.then(
        () => false,
        (cause: unknown) => cause instanceof TeamApiError && cause.code === 'UNSUPPORTED_MEDIA'
      ));
    window.clearTimeout(slow);
    if (waiting !== null) dismiss(waiting);
    if (copied) push({ tone: 'success', text: t('materialShareLinkCopied') });
    else
      push({
        tone: 'error',
        text: t(refused ? 'materialReasonNoLinkForFormat' : 'quickCatalogCopyAllFailed')
      });
    // The link is open once the server gave it, whatever became of the clipboard.
    refreshOpenLinks(teamId);
  };

  /** A catalog's address, as the person means «the link»: what they paste into Meta. */
  const copyAddress = (address: NonNullable<typeof catalogAddress>) =>
    void copyCatalogAddress(address, { push, t }, 'menu');

  const handlers: ActionHandlers = {
    copyLink: () =>
      void (catalogAddress
        ? copyAddress(catalogAddress)
        : isR2Space(teamId)
          ? material.kind === 'file'
            ? copyShareLink()
            : copySotyLink()
          : link.open('get_link')),
    copyText: () => void copyText(),
    share: () => void link.open('share'),
    closeLink: () => setClosingLinks(true),
    download: () => void actions.download(),
    downloadWithMetadata: () => void actions.downloadWithMetadata(),
    rename: () => {
      if (inlineRename?.()) return;
      draft.reset(material.name);
      setPrompt('rename');
    },
    move: () => setPrompt('move'),
    note: () => {
      anchored.current = popoverAnchor?.() ?? null;
      setPrompt('note');
    },
    tags: () => {
      anchored.current = popoverAnchor?.() ?? null;
      setPrompt('tags');
    },
    uploadInto: () => uploadInput.current?.open(),
    trash: () => void trashWithR2Warning(),
    restore: () => void actions.restore(),
    launchQuick: () =>
      startLaunchWith(teamId, 'quick', material.category === 'image' ? 'image' : 'video', [
        { id: material.id, name: material.name }
      ]),
    launchFull: () =>
      startLaunchWith(teamId, 'full', material.category === 'image' ? 'image' : 'video', [
        { id: material.id, name: material.name }
      ]),
    // The Studio's own piece of code, asked for on the press: the Explorer opens without it.
    studioInserts: () =>
      void import('../../studio/seed').then(studio =>
        studio.startStudioWith(teamId, {
          tool: 'inserts',
          video: { id: material.id, name: material.name }
        })
      ),
    reinsert: () =>
      void import('../../studio/seed').then(studio =>
        studio.startStudioWith(teamId, {
          tool: 'reinsert',
          video: { id: material.id, name: material.name }
        })
      )
  };

  /** A popover is closed and focus goes back to the row it grew out of, where the keys are. */
  const closePopover = () => {
    const from = anchored.current;
    setPrompt(null);
    window.setTimeout(() => {
      const keys = from?.closest<HTMLElement>('.team-explorer-content-keys');
      if (keys && (!document.activeElement || document.activeElement === document.body))
        keys.focus({ preventScroll: true });
    }, 0);
  };

  const dialogs = (
    <>
      {/* The inventory's picker, opened through its handle (070, phase 8). */}
      <FileTrigger
        ref={uploadInput}
        label={t('teamFileUpload')}
        allowsMultiple={false}
        onSelect={files => {
          const file = files[0];
          if (file) void actions.upload(file, 'cancel');
        }}
      />
      {!link.visible && !link.error && link.busy && (
        <Modal nested size="sm" title={t('materialLinkTitle')} onClose={link.dismiss}>
          <LoadingState label={t('loading')} />
        </Modal>
      )}
      {link.visible && (
        <Modal nested size="sm" title={t('materialLinkTitle')} onClose={link.dismiss}>
          <FormField label={t('materialLinkUrl')} htmlFor="material-shared-link">
            <Input
              id="material-shared-link"
              value={link.visible.result.url}
              readOnly
              onFocus={event => event.currentTarget.select()}
            />
          </FormField>
          <p className="field-hint">
            {t(
              link.visible.result.public === true
                ? 'materialLinkPublic'
                : link.visible.result.public === false
                  ? 'materialLinkRestricted'
                  : 'materialLinkVisibilityUnknown'
            )}
          </p>
          {!link.error &&
            link.visible.result.visibilityCode &&
            link.visible.result.visibilityCode !== 'CATALOG_LINK_SHARING_UNCERTAIN' && (
              <ErrorState
                className="team-inline-error"
                message={teamErrorMessageFor({ code: link.visible.result.visibilityCode }, t)}
              />
            )}
          {link.error && (
            <>
              <ErrorState className="team-inline-error" message={link.error} />
              {!link.awaitingConfirmation && link.visible.result.sharing !== 'uncertain' && (
                <Button color="neutral" loading={link.busy} onClick={() => void link.check()}>
                  {t('materialLinkCheck')}
                </Button>
              )}
            </>
          )}
          {link.awaitingConfirmation || link.visible.result.sharing === 'uncertain' ? (
            <div className="team-dialog-form">
              <p>
                {t(
                  link.visible.result.public === true
                    ? 'materialLinkReceiptPending'
                    : 'materialLinkPending'
                )}
              </p>
              <Button color="neutral" loading={link.busy} onClick={() => void link.check()}>
                {t('materialLinkCheck')}
              </Button>
            </div>
          ) : link.visible.result.public !== true ? (
            link.visible.mode === 'share' ? (
              <div className="team-dialog-form">
                {link.visible.result.linkProtocol !== 2 ? (
                  <ErrorState message={t('materialLinkUpdateRequired')} />
                ) : !permissions.edit || !link.visible.result.canShare ? (
                  <p className="field-hint">{t('creativeLibraryShareUnavailable')}</p>
                ) : (
                  <>
                    <p>{t('creativeLibrarySharePrompt')}</p>
                    <Checkbox
                      label={t('creativeLibraryShareRemember')}
                      checked={link.remember}
                      disabled={link.busy}
                      onChange={link.setRemember}
                    />
                    <Button color="neutral" loading={link.busy} onClick={() => void link.approve()}>
                      {t('creativeLibraryShareApprove')}
                    </Button>
                  </>
                )}
              </div>
            ) : permissions.edit ? (
              <Button color="neutral" disabled={link.busy} onClick={() => void link.open('share')}>
                {t('materialActionShare')}
              </Button>
            ) : null
          ) : null}
          {link.visible.result.public === null &&
            !link.awaitingConfirmation &&
            link.visible.result.sharing !== 'uncertain' &&
            !link.error && (
              <Button color="neutral" loading={link.busy} onClick={() => void link.check()}>
                {t('materialLinkCheck')}
              </Button>
            )}
          <div className="team-dialog-actions">
            <Button color="neutral" onClick={link.copy}>
              {t('materialActionCopyLink')}
            </Button>
            <Button color="neutral" onClick={link.openUrl}>
              {t('materialActionOpen')}
            </Button>
          </div>
        </Modal>
      )}
      {!link.visible && link.error && (
        <Modal nested size="sm" title={t('materialLinkTitle')} onClose={link.dismiss}>
          <ErrorState message={link.error} />
          <Button color="neutral" loading={link.busy} onClick={() => void link.check()}>
            {t('materialLinkCheck')}
          </Button>
        </Modal>
      )}
      {confirmDelete && (
        <DeleteItemsDialog
          nested
          teamId={teamId}
          names={[material.name]}
          onCancel={() => setConfirmDelete(false)}
          onConfirm={permanent => {
            setConfirmDelete(false);
            void trashNow(false, permanent);
          }}
        />
      )}
      {closingLinks && (
        <Suspense fallback={null}>
          <CloseLinksDialog
            teamId={teamId}
            materials={[material]}
            onClose={() => setClosingLinks(false)}
          />
        </Suspense>
      )}
      {confirmR2Trash && (
        <ConfirmDialog
          nested
          title={t('catalogVideoR2DeleteTitle')}
          body={t(spaceR2 ? 'catalogSpaceDeleteBody' : 'catalogVideoR2DeleteBody', {
            name: material.name
          })}
          confirmLabel={t('catalogVideoR2DeleteConfirm')}
          cancelLabel={t('teamCancel')}
          onCancel={() => setConfirmR2Trash(false)}
          onConfirm={() => {
            setConfirmR2Trash(false);
            void trashNow(spaceR2);
          }}
        />
      )}
      {prompt === 'rename' && (
        <Modal
          nested
          size="sm"
          title={t('teamFileRename')}
          onClose={() => setPrompt(null)}
          busy={actions.busy}
          initialFocus="#material-rename-name"
          footer={
            <>
              <Button color="neutral" variant="ghost" onClick={() => setPrompt(null)}>
                {t('teamCancel')}
              </Button>
              <Button
                type="submit"
                form="material-rename-form"
                color="primary"
                variant="solid"
                loading={actions.busy}
                disabled={draft.clash}
              >
                {t('teamFileRename')}
              </Button>
            </>
          }
        >
          <form
            id="material-rename-form"
            onSubmit={event => {
              event.preventDefault();
              void draft.submit();
            }}
          >
            <FormField
              label={t('teamFileNewName')}
              htmlFor="material-rename-name"
              error={draft.clash ? t('teamExplorerFolderExists') : undefined}
            >
              <Input
                id="material-rename-name"
                invalid={draft.clash}
                value={draft.value}
                onFocus={selectBaseName}
                onChange={event => draft.setValue(event.target.value)}
              />
            </FormField>
          </form>
        </Modal>
      )}
      {prompt === 'note' &&
        (anchored.current ? (
          <MaterialNotePopover
            teamId={teamId}
            materialId={material.id}
            canEdit={permissions.manage_metadata === true}
            anchor={anchored}
            onClose={closePopover}
          />
        ) : (
          <MaterialNoteDialog
            teamId={teamId}
            materialId={material.id}
            name={material.name}
            canEdit={permissions.manage_metadata === true}
            onClose={() => setPrompt(null)}
          />
        ))}
      {prompt === 'tags' &&
        (anchored.current ? (
          <Popover
            open
            onClose={closePopover}
            anchor={anchored}
            placement="bottom-start"
            label={t('materialTagsOf', { name: material.name })}
            className="team-task-label-menu-popover team-row-popover"
          >
            <Suspense fallback={null}>
              <MaterialTagMenu teamId={teamId} targets={[{ id: material.id }]} />
            </Suspense>
          </Popover>
        ) : (
          <Modal
            nested
            size="sm"
            title={t('materialTagsOf', { name: material.name })}
            onClose={() => setPrompt(null)}
            footer={
              <Button color="neutral" variant="ghost" onClick={() => setPrompt(null)}>
                {t('teamClose')}
              </Button>
            }
          >
            <Suspense fallback={<LoadingState label={t('loading')} />}>
              <MaterialTagMenu teamId={teamId} targets={[{ id: material.id }]} />
            </Suspense>
          </Modal>
        ))}
      {prompt === 'move' && (
        <FolderPicker
          teamId={teamId}
          client={browseClient}
          title={t('teamFileMoveTitle', { name: material.name })}
          startFolderId={material.parentFolderId ?? null}
          currentFolderId={material.parentFolderId ?? null}
          allowCreate={isR2Space(teamId)}
          onClose={() => setPrompt(null)}
          onSelect={folder => {
            setPrompt(null);
            void landsInsideItself(folder.id).then(inside => {
              if (inside) push({ tone: 'error', text: t('teamFolderMoveIntoItself') });
              else void actions.move(folder.id);
            });
          }}
        />
      )}
      {actions.conflictFile && (
        <Modal
          nested
          size="sm"
          title={t('teamFileNameConflict')}
          onClose={actions.clearConflict}
          busy={actions.busy}
        >
          <div className="team-dialog-actions">
            <Button color="neutral" variant="ghost" onClick={actions.clearConflict}>
              {t('teamCancel')}
            </Button>
            {permissions.edit && replaceMaterialId && (
              <Button
                color="error"
                variant="soft"
                onClick={() =>
                  void actions.upload(actions.conflictFile as File, 'replace', replaceMaterialId)
                }
              >
                {t('teamFileReplaceExact')}
              </Button>
            )}
            <Button
              color="primary"
              variant="solid"
              onClick={() => void actions.upload(actions.conflictFile as File, 'keep_both')}
            >
              {t('teamFileKeepBoth')}
            </Button>
          </div>
        </Modal>
      )}
    </>
  );

  return { handlers, dialogs, busy: actions.busy || link.busy };
}
