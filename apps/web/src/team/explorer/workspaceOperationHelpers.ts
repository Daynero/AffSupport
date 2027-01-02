import type { LocalOperationStage, LocalOperationState } from '@video-compressor/shared';
import type { TranslationKey, useI18n } from '../../i18n';
import type { ToastInput } from '../../components/toast';
import type { JournalGroup } from './workspaceOperationJournal';
import type { LocalManifest } from './localManifest';
import { keepBothFileCandidates, keepBothFileName, renamedFile } from './folderClash';
import type {
  WorkspaceOperationGroup,
  WorkspaceUploadRequest
} from './WorkspaceOperationsProvider';

/*
 * The pure parts of the space's upload groups, out of `WorkspaceOperationsProvider` (070,
 * SC-004: no file in team/explorer over 800 lines): a journalled group read back into a live
 * one, a small semaphore for parallel transfers, an error's code, a finished group's state, and
 * the words for each stage.
 */

export function fromJournal(group: JournalGroup): WorkspaceOperationGroup {
  return {
    id: group.id,
    teamId: group.teamId,
    createdAt: group.createdAt,
    destination: { ...group.destination },
    state: group.state,
    stage: group.stage,
    attempt: group.attempt,
    confirmedBytes: 0,
    totalBytes: group.items
      .filter(item => item.kind === 'file' && item.state !== 'succeeded')
      .reduce((total, item) => total + item.sizeBytes, 0),
    progress: 'indeterminate',
    items: group.items.map(item => ({
      clientItemKey: item.clientItemKey,
      relativePath: item.relativePath,
      idempotencyKey: item.idempotencyKey,
      state: item.state,
      errorCode: item.errorCode,
      operationId: item.operationId,
      resultMaterialId: item.resultMaterialId,
      resultFolderId: item.resultFolderId
    }))
  };
}

export class Semaphore {
  private active = 0;
  private readonly waiting: Array<() => void> = [];
  constructor(private readonly limit: number) {}

  async use<T>(work: () => Promise<T>): Promise<T> {
    if (this.active >= this.limit) await new Promise<void>(resolve => this.waiting.push(resolve));
    else this.active += 1;
    try {
      return await work();
    } finally {
      const next = this.waiting.shift();
      if (next) next();
      else this.active -= 1;
    }
  }
}

export function errorCode(cause: unknown): string {
  if (cause && typeof cause === 'object' && 'code' in cause && typeof cause.code === 'string')
    return cause.code;
  return 'DRIVE_UNAVAILABLE';
}

export function terminalState(
  group: WorkspaceOperationGroup,
  issueCount: number
): LocalOperationState {
  const succeeded = group.items.filter(item => item.state === 'succeeded').length;
  // A name the person passed over is their answer, not a fault; a file skipped for a reason
  // (its folder failed, its name was refused) carries an error code and still counts.
  const failed = group.items.some(
    item => item.state === 'failed' || (item.state === 'skipped' && Boolean(item.errorCode))
  );
  if (!failed && issueCount === 0) return 'succeeded';
  return succeeded > 0 ? 'partial' : 'failed';
}

export const STAGE_LABEL: Record<LocalOperationStage, TranslationKey> = {
  preparing: 'teamWorkspaceStagePreparing',
  creating_folders: 'teamWorkspaceStageFolders',
  transferring: 'teamWorkspaceStageTransfer',
  moving: 'teamWorkspaceStageMoving',
  updating_catalog: 'teamWorkspaceStageCatalog',
  done: 'teamOperationSucceeded'
};

/**
 * What an upload group's toast says. A group whose videos are cut before they go up shows two
 * lines (owner, 2026-12-04): the cutting and the sending, each counted per video and each
 * moving while its work runs — the local app says nothing until a cut is done, so the line
 * moves without a made-up percentage. A toast that read "0%" while the videos were being cut
 * looked hung.
 */
export function workspaceToastInput(
  group: WorkspaceOperationGroup,
  t: ReturnType<typeof useI18n>['t'],
  controller?: AbortController
): ToastInput {
  const cancel = controller
    ? () => controller.abort(Object.assign(new Error('CANCELED'), { code: 'CANCELED' }))
    : null;
  const confirmed = group.items.filter(item => item.state === 'succeeded').length;
  const total = group.items.length;
  // Confirmed items, not bytes: a large file fully sent is not yet a file in the space.
  const sent =
    group.stage === 'transferring'
      ? Math.min(99, Math.floor((confirmed * 100) / Math.max(1, total)))
      : null;
  // A running upload stays on screen and can be stopped (owner, 2026-12-04): thirty files
  // dropped by mistake used to leave nothing to do but wait and delete them afterwards.
  // What is going up, by name (beta, 2026-12-05): «Операція виконується» over «Підтверджено 0 з
  // 1 елементів» did not say which file, and a second drop looked like the first one again.
  const only = total === 1 ? group.items[0]!.relativePath.split('/').pop() : undefined;
  const base = {
    tone: 'info' as const,
    sticky: true,
    text: only ? t('teamUploadingFile', { name: only }) : t('teamUploadingFiles', { count: total }),
    ...(cancel ? { dismissible: false, action: { label: t('teamCancel'), run: cancel } } : {})
  };
  const running = group.items.some(item => item.state === 'running');
  const cut = group.preparation;
  // Said only when everything that is going up waits: one file held back is not the upload's state.
  const waits =
    (group.waiting ?? 0) > 0 &&
    group.waiting! >= group.items.filter(item => item.state === 'running').length;
  // A toast is updated by merging, so each shape names what the other one set, as gone.
  if (!cut || sent === null)
    return {
      ...base,
      tracks: undefined,
      stageLabel: t(waits ? 'studioUploadWaits' : STAGE_LABEL[group.stage]),
      detail: t('teamWorkspaceItemsProgress', { done: confirmed, total }),
      // Nothing confirmed yet while files are on their way: the bar moves instead of a still 0%.
      progress:
        sent === 0 && running ? 'indeterminate' : (sent ?? group.progress ?? 'indeterminate')
    };
  const cutDone = cut.done >= cut.total;
  // Bytes on their way say the line is moving even before the first file is confirmed.
  const moving = (group.confirmedBytes ?? 0) > 0 && confirmed < total;
  return {
    ...base,
    stageLabel: undefined,
    detail: undefined,
    progress: undefined,
    tracks: [
      {
        id: 'prepare',
        label: t(cut.label),
        color: 'secondary',
        value: cutDone
          ? 100
          : cut.done > 0
            ? Math.round((cut.done * 100) / cut.total)
            : cut.running > 0
              ? 'indeterminate'
              : 0,
        active: !cutDone && cut.running > 0,
        detail: t('teamUploadPreparedCount', { done: cut.done, total: cut.total })
      },
      {
        id: 'transfer',
        label: t(waits ? 'studioUploadWaits' : 'teamWorkspaceStageTransfer'),
        color: 'info',
        value: sent > 0 ? sent : moving ? 'indeterminate' : 0,
        active: moving,
        detail:
          confirmed === 0 && !moving && !cutDone
            ? t('teamUploadTransferAfterTrim')
            : t('teamUploadPreparedCount', { done: confirmed, total })
      }
    ]
  };
}

type FileEntry = Extract<LocalManifest['entries'][number], { kind: 'file' }>;

/**
 * Makes each file ready before it goes up (the stitching cut off), counting the cuts for the
 * toast and re-sizing the bytes to send: the cut file is what goes up, not the original.
 */
export function filePreparer({
  request,
  files,
  group,
  fileSizes,
  update,
  signal
}: {
  request: WorkspaceUploadRequest;
  files: readonly FileEntry[];
  group: WorkspaceOperationGroup;
  fileSizes: Map<string, number>;
  update: () => void;
  signal: AbortSignal;
}): (entry: FileEntry) => Promise<FileEntry['source']> {
  const cuts = request.preparation;
  const toCut =
    request.prepareFile && cuts
      ? files.filter(
          entry =>
            cuts.applies(entry.source) &&
            group.items.find(item => item.clientItemKey === entry.clientItemKey)?.state !==
              'succeeded'
        )
      : [];
  group.preparation =
    cuts && toCut.length > 0
      ? { label: cuts.label, total: toCut.length, done: 0, running: 0 }
      : undefined;
  return async entry => {
    if (!request.prepareFile) return entry.source;
    const counted = group.preparation && toCut.includes(entry) ? group.preparation : null;
    if (counted) {
      counted.running += 1;
      update();
    }
    try {
      const source = await request.prepareFile(entry.source, signal);
      const before = fileSizes.get(entry.clientItemKey) ?? source.size;
      if (source.size !== before) {
        fileSizes.set(entry.clientItemKey, source.size);
        group.totalBytes = Math.max(0, (group.totalBytes ?? 0) + source.size - before);
      }
      return source;
    } finally {
      if (counted) {
        counted.running -= 1;
        counted.done += 1;
        update();
      }
    }
  };
}

/**
 * The file a "keep both" sends into Soty storage: renamed to the first free "name (n).ext"
 * there (owner, 2026-12-04). Drive names the second copy itself; Soty storage does not.
 */
export async function keptBesideInR2<Source extends FileEntry['source']>(
  source: Source,
  folderId: string | null,
  find?: (folderId: string | null, names: readonly string[]) => Promise<ReadonlyMap<string, string>>
): Promise<Source | File> {
  if (!find || !(source instanceof File)) return source;
  const candidates = keepBothFileCandidates(source.name);
  const taken = new Set((await find(folderId, [source.name, ...candidates])).keys());
  return renamedFile(source, keepBothFileName(source.name, taken));
}
