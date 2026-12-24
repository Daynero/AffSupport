import { taskAttempt, taskFlowFor } from './diagnostics';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  TEAM_TASK_NOTE_MAX,
  teamTaskDate,
  canOfferTaskDetachUndo,
  type TaskCleanupReceipt
} from '@video-compressor/shared';
import type {
  TeamTaskAgentTag,
  TeamTaskAttachmentSummary,
  TeamTaskLabel,
  TeamTaskLabelRef,
  TeamTaskPatch,
  TeamTaskSummary
} from '@video-compressor/shared';
import {
  beginWorkspaceOperation,
  type WorkspaceOperationFlow
} from '../workspace/operationAnalytics';
import { teamApi, type TeamAssigneeSummary } from '../../api/team';
import { Modal } from '../../components/Modal';
import { InvitationPanel, type InvitationPanelClient } from '../members/InvitationPanel';
import { useAttachmentFolders, type AttachmentFoldersClient } from './useAttachmentFolders';
import { folderPathLabel } from '../explorer/folderPath';
import {
  Badge,
  Button,
  ConfirmDialog,
  DropdownMenu,
  ErrorState,
  FormField,
  IconButton,
  Input,
  Progress,
  Select
} from '../../components/ui/index';
import { useI18n } from '../../i18n';
import { ArrowRight, MoreHorizontal, Trash2 } from 'lucide-react';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons';
import {
  attachTaskMaterialsInChunks,
  TaskAttachmentPicker,
  type TaskAttachmentCandidate,
  type TaskAttachmentPickerClient
} from './TaskAttachmentPicker';
import { TaskAttachmentTile, type TaskAttachmentPreviewClient } from './TaskAttachmentTile';
import { SelectionLaunch } from '../explorer/SelectionLaunch';
import type { SelectedMaterial } from '../explorer/ExplorerSelection';
import { useTeam } from '../TeamContext';
import { buildTeamRoute } from '../routes';
import { navigateTo } from '../../lib/navigation';
import { useRestitchDelivery } from '../restitch/useRestitchDelivery';
import { RestitchDeliveryNotices } from '../restitch/RestitchDeliveryNotices';
import { TaskProgressScale } from './TaskProgressScale';
import { askBeforeUnload } from './askBeforeUnload';
import { useTaskAutosave } from './useTaskAutosave';
import {
  dropUnsentTaskEdit,
  keepUnsentTaskEdit,
  sameTaskField,
  unsentEditIsStale,
  unsentTaskEdit
} from './unsentTaskEdits';
import { TaskStatusControl } from './TaskStatusControl';
import { TaskAgentTagsEditor, type TaskAgentTagsClient } from './TaskAgentTags';
import { TaskLabelsEditor, type TaskLabelsEditorClient } from './TaskLabelsEditor';
import { TaskDateField } from './TaskDateField';
import { useToasts } from '../../components/toast';
import { uploadTeamFile } from '../catalog/material-actions-client';
import { classifyMaterial } from '@video-compressor/shared';
import { teamErrorMessageFor } from '../errors';
import { Alert, Collapse, PermissionState, Skeleton } from '../../components/ui/index';
import { TaskNoteEditor } from './TaskNoteEditor';
import { TaskWork, type TaskWorkClient } from './TaskWork';
import { LabeledSkeleton } from '../../components/LabeledSkeleton';
import { ProductCatalogMenuDialog } from '../product-catalog/ProductCatalogMenuDialog';
import { useOptionalSpaceAgentQueue } from '../processing/AgentQueueProvider';
import { MaterialProcessFlow } from '../processing/MaterialProcessFlow';
import {
  compressJobs,
  TeamCompressorDialog,
  type CompressPlanItem
} from '../explorer/TeamCompressorDialog';
import { attachResultToTask } from '../explorer/useAgentQueue';
import { onTaskAttachmentsChanged } from './taskAttachmentEvents';
import { spaceRouteFor } from '../SpaceSettingsLink';
import { trackTaskWrite } from './taskAnalytics';

export interface TaskEditorClient
  extends
    Partial<InvitationPanelClient>,
    TaskAttachmentPickerClient,
    TaskAttachmentPreviewClient,
    TaskAgentTagsClient,
    TaskLabelsEditorClient,
    Partial<TaskWorkClient> {
  getTask(input: {
    teamId: string;
    taskId: string;
    attachmentCursor?: number | null;
    attachmentPageSize?: number;
  }): Promise<{ task: TeamTaskSummary; attachments: TeamTaskAttachmentSummary[] }>;
  updateTask(teamId: string, taskId: string, patch: TeamTaskPatch): Promise<TeamTaskSummary>;

  beginTaskUpload?: typeof teamApi.beginTaskUpload;
  detachTaskMaterialSafely?: typeof teamApi.detachTaskMaterialSafely;
  undoTaskMaterialDetach?: typeof teamApi.undoTaskMaterialDetach;
  listTaskAttachmentCleanup?: typeof teamApi.listTaskAttachmentCleanup;
  detachTaskMaterial(teamId: string, taskId: string, materialId: string): Promise<boolean>;
  /** The space's one folder for dropped files; made on first use (011). */
  ensureTaskDropFolder?: (
    teamId: string
  ) => Promise<{ folderId: string; materialId: string; name: string; created: boolean }>;
  uploadFile?: (input: {
    teamId: string;
    destinationFolderId: string | null;
    file: File;
    conflictMode: 'cancel' | 'keep_both';
    replaceMaterialId: string | null;
    versionOfMaterialId: string | null;
    idempotencyKey?: string;
    onProgress?: (sentBytes: number, totalBytes: number) => void;
  }) => Promise<{ materialId: string | null }>;
}

const defaultClient: TaskEditorClient = { ...teamApi, uploadFile: uploadTeamFile };
const TASK_PROGRESS_MAX = 10_000;
/** PostgreSQL versions retain sub-millisecond precision; Date.parse alone loses it. */
function compareTaskVersions(left: string, right: string): number {
  const milliseconds = Date.parse(left) - Date.parse(right);
  if (Number.isFinite(milliseconds) && milliseconds !== 0) return milliseconds;
  const fraction = (value: string) =>
    (value.match(/\.(\d+)(?:Z|[+-]\d{2}:\d{2})$/)?.[1] ?? '').padEnd(9, '0');
  const a = fraction(left),
    b = fraction(right);
  return a === b ? 0 : a > b ? 1 : -1;
}

/** The assignee list's last line, which invites rather than assigns. */
const INVITE_OPTION = '__invite__';

function uniqueAttachments(
  current: TeamTaskAttachmentSummary[],
  incoming: TeamTaskAttachmentSummary[]
) {
  const byId = new Map(current.map(item => [item.id, item]));
  for (const item of incoming) byId.set(item.id, item);
  /*
   * A draft tile stands in for a file until the server's own row for it arrives (024). The two
   * have different ids, so merging by id alone kept both: one file attached read "3 attachments"
   * with a copy stuck on "Attaching…". The real row replaces the draft for the same file.
   */
  const real = new Set(
    [...byId.values()].filter(item => !item.id.startsWith('draft:')).map(item => item.materialId)
  );
  return [...byId.values()]
    .filter(item => !item.id.startsWith('draft:') || !real.has(item.materialId))
    .sort((left, right) => left.position - right.position);
}

/**
 * What a drop actually holds: loose files, and folders to walk into.
 *
 * `webkitGetAsEntry()` is only valid while the drop event is being handled,
 * which is why this is read synchronously and the walking happens after.
 * Without it a folder is indistinguishable from a zero-byte file.
 */
function droppedEntries(data: DataTransfer): {
  files: File[];
  folders: FileSystemDirectoryEntry[];
} {
  const files: File[] = [];
  const folders: FileSystemDirectoryEntry[] = [];
  const items = Array.from(data.items ?? []);
  for (const item of items) {
    const entry = item.webkitGetAsEntry ? item.webkitGetAsEntry() : null;
    if (entry?.isDirectory) {
      folders.push(entry as FileSystemDirectoryEntry);
      continue;
    }
    const file = item.getAsFile?.() ?? null;
    if (file) files.push(file);
  }
  // A browser that hands over no items at all still hands over files.
  if (items.length === 0) files.push(...Array.from(data.files));
  return { files, folders };
}

/** One directory's children, read to the end — the API pages them. */
function readEntries(reader: FileSystemDirectoryReader): Promise<FileSystemEntry[]> {
  return new Promise((resolve, reject) => {
    const all: FileSystemEntry[] = [];
    const step = () =>
      reader.readEntries(batch => {
        if (batch.length === 0) {
          resolve(all);
          return;
        }
        all.push(...batch);
        step();
      }, reject);
    step();
  });
}

function entryFile(entry: FileSystemFileEntry): Promise<File | null> {
  return new Promise(resolve => entry.file(resolve, () => resolve(null)));
}

/** A drop of files, rather than a row being dragged from the explorer. */
function canDrop(event: { dataTransfer: DataTransfer | null }): boolean {
  return Boolean(event.dataTransfer && Array.from(event.dataTransfer.types).includes('Files'));
}

/** What a write carries together with the version it was typed over; the scale goes without one. */
const GUARDED_FIELDS = ['title', 'note', 'status', 'assigneeId', 'dateOn'] as const;
const isGuarded = (patch: TeamTaskPatch) => GUARDED_FIELDS.some(field => field in patch);

function draftAttachment(
  taskId: string,
  material: TaskAttachmentCandidate,
  position: number
): TeamTaskAttachmentSummary {
  return {
    id: `draft:${material.id}`,
    taskId,
    materialId: material.id,
    name: material.name,
    category: material.category,
    availability: 'ready',
    previewState:
      material.previewState === 'unavailable'
        ? 'unavailable'
        : material.previewState === 'pending'
          ? 'pending'
          : 'ready',
    position,
    // A draft has no Drive revision to hand: the material came from the picker,
    // which lists summaries. It is the key to the re-stitch cache, so a
    // download from a draft attachment inspects the file itself, once.
    driveVersion: null
  };
}

export function TaskEditor({
  teamId,
  task: initialTask,
  members,
  canEdit,
  client = defaultClient,
  labels = [],
  onClose,
  onEdit,
  onReopen,
  onChanged,
  onTagsChange,
  onLabelsChange,
  onLabelCreated,
  onDelete
}: {
  teamId: string;
  task: TeamTaskSummary;
  members: TeamAssigneeSummary[];
  canEdit: boolean;
  client?: TaskEditorClient;
  /** The space's tag dictionary (018), for the picker. */
  labels?: readonly TeamTaskLabel[];
  onClose: () => void;
  /** The person changed something: said at once, not when it is saved. */
  onEdit?: () => void;
  /** Back to this task, from the message that its last words were not saved. */
  onReopen?: () => void;
  onChanged: (task: TeamTaskSummary) => void;
  /** The tags changed (017) — written at once, unlike the staged form. */
  onTagsChange?: (tags: TeamTaskAgentTag[]) => void;
  /** The team's own tags changed (018), also written at once. */
  onLabelsChange?: (labels: TeamTaskLabelRef[]) => void;
  /** Raised when a tag is created from inside this task (024). */
  onLabelCreated?: () => void;
  /** Deletes the task; absent when the viewer may not. */
  onDelete?: (task: TeamTaskSummary) => Promise<void>;
}) {
  const { t } = useI18n();
  const { push, update } = useToasts();
  const { can, revision, activeTeam } = useTeam();
  /**
   * A re-stitched download of an attached video, from this editor. The same
   * delivery the explorer runs — one at a time, the folder remembered per
   * space, the preparation record shared — so a video reached through a task
   * costs no more than the same video reached through the file list.
   */
  const restitch = useRestitchDelivery(teamId);
  /*
   * A space with no re-stitch defaults is not a failure: the notice offers the
   * way in, and the settings live over the file list. Leaving the editor for
   * them loses nothing — the delivery remembers what was asked for and the
   * shell resumes it once the settings close.
   */
  const openRestitchSettings = () => {
    // Over the task, not instead of it (024, FR-079): the settings ride on the
    // address the task is on, and closing them comes back here.
    navigateTo(spaceRouteFor(teamId, { kind: 'settings', tab: 'restitch' }));
  };
  /*
   * "Show on Drive": the explorer opens the attachment's folder with the file selected. The folder
   * comes from the catalogue search, which knows every file's parent; a file it cannot find is
   * searched for across the space instead, so the button never leads nowhere.
   */
  /** Where an attachment lives, from the catalogue; `undefined` when it cannot be found. */
  const findParentFolder = async (
    attachment: TeamTaskAttachmentSummary
  ): Promise<string | null | undefined> => {
    const stem = attachment.name.replace(/\.[^.]+$/u, '');
    let parentFolderId: string | null | undefined;
    for (const query of [attachment.name, stem]) {
      try {
        // The picker's client already knows how to search the space; reaching
        // past it to `teamApi` made this the one call in the editor a test
        // could not stand in for.
        const search = client.searchCatalog ?? teamApi.searchCatalog;
        const found = await search(teamId, { query, page: 1, pageSize: 100 });
        const hit = found.items.find(item => item.id === attachment.materialId);
        if (hit) {
          parentFolderId = hit.parentFolderId ?? null;
          break;
        }
      } catch {
        break;
      }
    }
    return parentFolderId;
  };
  const revealAttachment = async (attachment: TeamTaskAttachmentSummary) => {
    const parentFolderId = await findParentFolder(attachment);
    // Not `onClose()`: closing the editor writes its own address first, and the
    // reveal's would land on top of it — so Back came out at the task list
    // rather than at the task somebody was in the middle of. Changing the
    // address is enough to close the dialog, and leaves the task one Back away.
    navigateTo(
      buildTeamRoute({
        spaceId: teamId,
        section: 'explorer',
        query:
          parentFolderId === undefined
            ? { q: attachment.name, scope: 'space', back: task.id }
            : { folderId: parentFolderId, itemId: attachment.materialId, back: task.id }
      })
    );
  };
  const deliverRestitched = (attachment: TeamTaskAttachmentSummary) => {
    void restitch
      .deliver({
        materialId: attachment.materialId,
        fileName: attachment.name,
        driveVersion: attachment.driveVersion
      })
      .catch(() => {
        // The delivery reports its own outcome through the notices below.
      });
  };
  const [task, setTask] = useState(initialTask);
  const taskRef = useRef(task);
  taskRef.current = task;
  const confirmedTask = useRef(initialTask);
  /**
   * Every field writes itself (024).
   *
   * The version the write expects is the newest one this editor has seen, held
   * in a ref rather than read from state: two changes a keystroke apart would
   * otherwise both quote the version before the first, and the second would be
   * refused as a conflict with the reader's own edit. It is the whole task at
   * that version: what is typed is measured against it.
   */
  const versionBase = useRef(initialTask);
  const pendingConflictChoice = useRef<ReturnType<typeof taskAttempt> | null>(null);
  useEffect(
    () => () => {
      pendingConflictChoice.current?.finish('cancelled');
      pendingConflictChoice.current = null;
    },
    []
  );
  const [refreshReceipt, setRefreshReceipt] = useState<ReturnType<typeof taskAttempt> | null>(null);
  useEffect(() => {
    if (!refreshReceipt) return;
    const visible = () => {
      if (document.visibilityState === 'visible') refreshReceipt.finish('success');
    };
    visible();
    document.addEventListener('visibilitychange', visible);
    return () => {
      document.removeEventListener('visibilitychange', visible);
      refreshReceipt.finish('cancelled');
    };
  }, [refreshReceipt]);
  // Relation writes commit separately from the task row. A read already in
  // flight must not replace an account/tag change made after it started.
  const relationRevision = useRef({ agents: 0, labels: 0 });
  const readRevision = useRef(0);
  // Left before the server took it: it comes back into the fields, and is sent again.
  // Without the right to edit, only the words come back: to be read and copied, not sent.
  const [unsent] = useState(() => unsentTaskEdit(initialTask.id));
  const [seed] = useState(() => {
    if (canEdit) return { ...initialTask, ...unsent?.patch };
    const { title = initialTask.title, note = initialTask.note } = unsent?.patch ?? {};
    return { ...initialTask, title, note };
  });
  const [title, setTitle] = useState(seed.title);
  const opensInTitle = useRef(initialTask.title === t('teamTaskUntitled'));
  const [note, setNote] = useState(seed.note ?? '');
  const [status, setStatus] = useState(seed.status);
  const [assigneeId, setAssigneeId] = useState(seed.assigneeId ?? '');
  // Who made it (089): named from the space's members, and not shown when they are who has it.
  const editorAuthor =
    initialTask.createdBy && initialTask.createdBy !== assigneeId
      ? (members.find(member => member.userId === initialTask.createdBy)?.displayName ?? null)
      : null;
  /** The day the task is for; null is "the day it was created". */
  const [dateOn, setDateOn] = useState<string | null>(seed.dateOn);
  const [progressMax, setProgressMax] = useState(seed.progressMax);
  const [progressMaxInput, setProgressMaxInput] = useState(String(seed.progressMax));
  const [progressValue, setProgressValue] = useState(seed.progressValue);
  const [detachDelivered, setDetachDelivered] = useState<WorkspaceOperationFlow | null>(null);
  useEffect(() => {
    if (document.visibilityState === 'visible') detachDelivered?.visible();
  }, [detachDelivered]);
  const detaching = useRef(new Set<string>());
  const [pendingDetaches, setPendingDetaches] = useState(0);
  const cleanupFlows = useRef(new Map<string, WorkspaceOperationFlow>());
  const [cleanupReceipts, setCleanupReceipts] = useState<TaskCleanupReceipt[]>([]);
  const [cleanupReadFailed, setCleanupReadFailed] = useState(false);
  useEffect(() => {
    if (document.visibilityState !== 'visible') return;
    for (const receipt of cleanupReceipts) {
      let flow = cleanupFlows.current.get(receipt.id);
      if (!flow) {
        flow = beginWorkspaceOperation('task_cleanup', receipt.id, 1, undefined, true);
        cleanupFlows.current.set(receipt.id, flow);
      }
      if (
        receipt.state === 'trashed' ||
        receipt.state === 'retained' ||
        receipt.state === 'cancelled'
      )
        flow.visible();
      else flow.stage(receipt.state === 'claimed' ? 'running' : 'accepted');
    }
  }, [cleanupReceipts]);
  useEffect(() => {
    let live = true;
    if (!client.listTaskAttachmentCleanup) return;
    void client
      .listTaskAttachmentCleanup(teamId, task.id)
      .then(receipts => {
        if (live) {
          setCleanupReceipts(receipts);
          setCleanupReadFailed(false);
        }
      })
      .catch(() => {
        if (live) setCleanupReadFailed(true);
      });
    return () => {
      live = false;
    };
  }, [client, teamId, task.id, revision]);
  const [persistedAttachments, setPersistedAttachments] = useState<TeamTaskAttachmentSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  /**
   * Reading the task failed. A failed write is the autosave's to say, and an upload reports
   * through its own tile and toast.
   */
  const [error, setError] = useState<'read' | null>(null);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [editorMenuOpen, setEditorMenuOpen] = useState(false);
  const editorMenuTrigger = useRef<HTMLButtonElement>(null);
  /**
   * The video whose product catalog is open over this task, if any.
   *
   * Mounted here rather than inside the tile because a popover unmounts the
   * moment it closes, and because this is the point of the whole thing: the
   * dialog opens *over* the task, the task keeps its state, and nobody has to
   * go to the explorer and come back.
   */
  const [catalogFor, setCatalogFor] = useState<{
    id: string;
    name: string;
    parentFolderId?: string | null;
  } | null>(null);
  /*
   * The rest of "Make", from the task (024, FR-076). Each opens over the editor
   * and hands its run to the space's queue carrying this task, so what comes
   * out lands back here — even if the editor has closed by then.
   */
  const spaceQueue = useOptionalSpaceAgentQueue()?.queue ?? null;
  const [compressing, setCompressing] = useState<CompressPlanItem | null>(null);
  const [processing, setProcessing] = useState<{
    material: { id: string; name: string; category: TeamTaskAttachmentSummary['category'] };
    folderId: string | null;
  } | null>(null);
  /** Bumped when a catalog is made here, so the tile's companions re-read. */
  const [companionsRevision, setCompanionsRevision] = useState(0);
  const { push: pushToast } = useToasts();
  /** The invite dialog, opened from the assignee field and closed back to it. */
  const [inviting, setInviting] = useState(false);
  const [deleting, setDeleting] = useState(false);
  // The space's default for a new task's Maximum. When the field differs from
  // it, someone who may change the space's settings is offered to make the
  // current value the default for every task anyone creates here.
  const [defaultMax, setDefaultMax] = useState<number | null>(null);
  const [savingDefaultMax, setSavingDefaultMax] = useState(false);

  useEffect(() => {
    let active = true;
    void teamApi
      .getTaskProgressMaxDefault(teamId)
      .then(value => {
        if (active) setDefaultMax(value);
      })
      .catch(() => {
        if (active) setDefaultMax(null);
      });
    return () => {
      active = false;
    };
  }, [teamId]);

  // Keep the confirmed server copy separate from the version used by pending
  // typing. A remote update may refresh untouched fields, but must not silently
  // rebase a pending write over a teammate's change and bypass SOURCE_CHANGED.
  const draft = useRef({
    title,
    note,
    status,
    assigneeId,
    dateOn,
    progressMax,
    progressMaxInput,
    progressValue
  });
  draft.current = {
    title,
    note,
    status,
    assigneeId,
    dateOn,
    progressMax,
    progressMaxInput,
    progressValue
  };
  const hasLocalEdits = (previous: TeamTaskSummary) => {
    const current = draft.current;
    return (
      current.title !== previous.title ||
      current.note !== (previous.note ?? '') ||
      current.status !== previous.status ||
      current.assigneeId !== (previous.assigneeId ?? '') ||
      current.dateOn !== previous.dateOn ||
      current.progressMax !== previous.progressMax ||
      current.progressMaxInput !== String(previous.progressMax) ||
      current.progressValue !== previous.progressValue
    );
  };
  /** What nobody touched here takes the newer words; what is not saved yet stays as it is. */
  const hydrateTask = (next: TeamTaskSummary, previous = confirmedTask.current) => {
    const held = autosave.unsaved();
    const taken =
      <T,>(field: keyof TeamTaskPatch, before: T, after: T) =>
      (current: T): T =>
        field in held || !sameTaskField(current, before) || sameTaskField(after, before)
          ? current
          : after;
    setTitle(taken('title', previous.title, next.title));
    setNote(taken('note', previous.note ?? '', next.note ?? ''));
    setStatus(taken('status', previous.status, next.status));
    setAssigneeId(taken('assigneeId', previous.assigneeId ?? '', next.assigneeId ?? ''));
    setDateOn(taken('dateOn', previous.dateOn, next.dateOn));
    setProgressMax(taken('progressMax', previous.progressMax, next.progressMax));
    setProgressMaxInput(
      taken('progressMax', String(previous.progressMax), String(next.progressMax))
    );
    setProgressValue(taken('progressValue', previous.progressValue, next.progressValue));
  };

  /** Whether `next` says something else than `over` in a field that is typed in or not saved. */
  const clashes = (next: TeamTaskSummary, over: TeamTaskSummary, seen: TeamTaskSummary) => {
    const held = autosave.unsaved();
    return GUARDED_FIELDS.some(field => {
      const here = field in held ? held[field] : draft.current[field];
      return (
        (field in held || !sameTaskField(here, seen[field])) &&
        !sameTaskField(here, next[field]) &&
        !sameTaskField(next[field], over[field])
      );
    });
  };

  /*
   * A newer copy of the task, from wherever it came. The version and the fields move together: the
   * version alone let a sentence typed over the old words go over a teammate's as if it had seen
   * them. So what is untouched takes the new words, and where somebody else wrote in the very field
   * something is typed in the version stays, for the server to refuse and the person to choose.
   */
  const receive = (next: TeamTaskSummary, previous = confirmedTask.current) => {
    if (!clashes(next, versionBase.current, previous)) versionBase.current = next;
    hydrateTask(next, previous);
    confirmedTask.current = next;
  };

  useEffect(() => {
    const previous = confirmedTask.current;
    if (
      initialTask.id !== previous.id ||
      compareTaskVersions(initialTask.updatedAt, previous.updatedAt) <= 0
    )
      return;
    const dirty = hasLocalEdits(previous);
    const receipt = taskAttempt(
      dirty ? 'task_editor_preserve_draft' : 'task_editor_refresh',
      taskFlowFor(initialTask)
    );
    receipt.accepted();
    setRefreshReceipt(receipt);
    receive(initialTask);
    setTask(initialTask);
  }, [initialTask]);

  const load = useCallback(
    async ({
      hydrate = false,
      resetAttachmentDraft = false,
      quiet = false
    }: { hydrate?: boolean; resetAttachmentDraft?: boolean; quiet?: boolean } = {}) => {
      // A quiet read is a re-read behind an unchanged screen: the settle loop
      // below runs several of them, and each one flashing "Loading…" over a
      // dialog somebody is typing in would be worse than the stale word it is
      // replacing.
      if (!quiet) setLoading(true);
      const request = ++readRevision.current;
      const relations = { ...relationRevision.current };
      try {
        const value = await client.getTask({ teamId, taskId: task.id, attachmentPageSize: 50 });
        if (
          request !== readRevision.current ||
          compareTaskVersions(value.task.updatedAt, confirmedTask.current.updatedAt) < 0
        )
          return;
        const previous = confirmedTask.current;
        const dirty = hasLocalEdits(previous);
        receive(value.task);
        setTask(current => ({
          ...value.task,
          agents:
            relations.agents === relationRevision.current.agents
              ? value.task.agents
              : current.agents,
          labels:
            relations.labels === relationRevision.current.labels
              ? value.task.labels
              : current.labels
        }));
        if (hydrate) {
          const receipt = taskAttempt(
            dirty ? 'task_editor_preserve_draft' : 'task_editor_refresh',
            taskFlowFor(value.task)
          );
          receipt.accepted();
          setRefreshReceipt(receipt);
        }
        if (resetAttachmentDraft) {
          setPersistedAttachments(value.attachments);
        } else {
          setPersistedAttachments(current => uniqueAttachments(current, value.attachments));
        }
        setError(null);
      } catch {
        if (request === readRevision.current) setError('read');
      } finally {
        // Only the latest read ends the loading: a superseded one used to take the
        // skeleton away while the read that mattered was still out, and the list
        // stood empty for a moment before the files arrived.
        if (!quiet && request === readRevision.current) setLoading(false);
      }
    },
    [client, task.id, teamId]
  );

  useEffect(() => {
    void load({ hydrate: true, resetAttachmentDraft: true });
    return () => {
      readRevision.current += 1;
    };
  }, [load]);

  // A result made from this task arrived (or was taken off again).
  useEffect(
    () =>
      onTaskAttachmentsChanged(task.id, () => {
        void load({ quiet: true, resetAttachmentDraft: true });
        setCompanionsRevision(value => value + 1);
      }),
    [load, task.id]
  );

  // Everything on screen is on the task. There is no third state between
  // "attached" and "not attached" any more, which is what a staged attachment
  // was: a tile that looked exactly like the real thing and vanished if the
  // dialog was closed the wrong way.
  const visibleAttachments = persistedAttachments;
  const visibleMaterialIds = useMemo(
    () => new Set(visibleAttachments.map(attachment => attachment.materialId)),
    [visibleAttachments]
  );
  /**
   * The server keeps working after an upload lands.
   *
   * A .zip is stored as an archive and only *becomes* a landing once the
   * inspection has looked inside it; a picture gets its thumbnail a moment
   * later. The tile that appeared at upload time knows none of that, so it sat
   * there saying "Archive · preview unavailable" for a landing the space had
   * already recognised — and only a reopened dialog ever showed otherwise.
   * This re-reads, quietly and a few times, while anything is still unsettled.
   */
  const unsettled = visibleAttachments.some(
    attachment =>
      !attachment.id.startsWith('draft:') &&
      (attachment.previewState === 'pending' || attachment.category === 'archive')
  );
  const settleAttempts = useRef(0);
  useEffect(() => {
    if (!unsettled) {
      settleAttempts.current = 0;
      return;
    }
    if (settleAttempts.current >= 6) return;
    const timer = window.setTimeout(() => {
      settleAttempts.current += 1;
      void load({ quiet: true });
    }, 4000);
    return () => window.clearTimeout(timer);
  }, [load, unsettled, persistedAttachments]);

  const attachmentCount = persistedAttachments.length;
  const attachmentFolders = useAttachmentFolders({
    teamId,
    taskId: task.id,
    materialKey: persistedAttachments
      .filter(item => !item.id.startsWith('draft:'))
      .map(item => item.materialId)
      .join(','),
    rootLabel: t('teamExplorerRootLabel'),
    client: client as AttachmentFoldersClient
  });
  /* The files appear once, whole: their folder lines come from a second read, and a tile that
     grew a line after it landed shoved the whole dialog. The skeleton stays until both are in;
     later changes (an upload, a detach) never bring it back. */
  const [attachmentsShown, setAttachmentsShown] = useState(false);
  const attachmentsReady = !loading && attachmentFolders.settled;
  useEffect(() => {
    if (attachmentsReady) setAttachmentsShown(true);
  }, [attachmentsReady]);
  const holdAttachments = !attachmentsShown && !attachmentsReady;
  /* While they load, the card already said how many there are: as many placeholder tiles of the
     same shape, so nothing moves when the real ones replace them. */
  const pendingTiles = holdAttachments ? task.attachmentCount : 0;
  const shownCount = holdAttachments ? task.attachmentCount : attachmentCount;
  /* The task's videos (or its pictures, when it has no video) as one launch, quick or detailed —
     the explorer selection's own «Створити запуск» (bug 1.8.1: a task's materials could not be
     launched). One file is launched from its own tile; this is for several. */
  const launchable = useMemo<SelectedMaterial[]>(
    () =>
      persistedAttachments
        .filter(
          item =>
            !item.id.startsWith('draft:') &&
            item.availability === 'ready' &&
            (item.category === 'video' || item.category === 'image')
        )
        .map(item => ({
          id: item.materialId,
          teamId,
          name: item.name,
          kind: item.kind ?? 'file',
          category: item.category
        })),
    [persistedAttachments, teamId]
  );
  /* Where a file picked a moment ago lives, until the task's own folders are read again. */
  const [pickedFrom, setPickedFrom] = useState<ReadonlyMap<string, string | null>>(() => new Map());
  const pathOfAttachment = (materialId: string): string | null =>
    attachmentFolders.pathOf(materialId) ??
    (pickedFrom.has(materialId)
      ? folderPathLabel(
          pickedFrom.get(materialId),
          attachmentFolders.folders,
          t('teamExplorerRootLabel')
        )
      : null);
  /* Paths only where they tell files apart: on a task whose files all share one folder the
     same line under every tile says nothing. A path not known yet is no second folder: counted
     as one, every added file gave each tile a line for a second and took it back, and the whole
     dialog grew and shrank (owner, 2026-12-22). */
  const pathsDiffer =
    new Set(
      persistedAttachments
        .map(item => pathOfAttachment(item.materialId))
        .filter(path => path !== null)
    ).size > 1 ||
    new Set(persistedAttachments.map(item => item.name)).size < persistedAttachments.length;

  const loadMore = async () => {
    const cursor = persistedAttachments.at(-1)?.position;
    if (cursor === undefined) return;
    setLoadingMore(true);
    try {
      const value = await client.getTask({
        teamId,
        taskId: task.id,
        attachmentCursor: cursor,
        attachmentPageSize: 50
      });
      setPersistedAttachments(current => uniqueAttachments(current, value.attachments));
      setError(null);
    } catch {
      setError('read');
    } finally {
      setLoadingMore(false);
    }
  };

  /**
   * Picked or dragged in — attached, now.
   *
   * It used to be staged: the tile appeared, the task did not have the file,
   * and the two only agreed if the dialog was closed through Save. Dropping an
   * upload attached immediately in the same dialog, so picking and dropping
   * meant different things and only one of them survived a close.
   */
  const addAttachments = async (materials: TaskAttachmentCandidate[]) => {
    const known = new Set(persistedAttachments.map(attachment => attachment.materialId));
    const additions = materials.filter(material => !known.has(material.id));
    if (additions.length === 0) return;
    onEdit?.();
    const position = Math.max(-1, ...persistedAttachments.map(item => item.position));
    // On screen first: the wait is the server's, and a tile that appears when
    // the request returns makes a good connection feel like a slow one.
    const optimistic = additions.map((material, index) =>
      draftAttachment(task.id, material, position + index + 1)
    );
    setPickedFrom(current => {
      const next = new Map(current);
      for (const { id, parentFolderId } of additions)
        if (parentFolderId !== undefined) next.set(id, parentFolderId);
      return next;
    });
    setPersistedAttachments(current => uniqueAttachments(current, optimistic));
    try {
      const result = await attachTaskMaterialsInChunks({
        client,
        teamId,
        taskId: task.id,
        materialIds: additions.map(material => material.id)
      });
      if (result.rejected.length > 0) throw new Error('ATTACHMENT_REJECTED');
      await load({ quiet: true });
      onChanged({ ...task, attachmentCount: known.size + additions.length });
    } catch (cause) {
      setPersistedAttachments(current =>
        current.filter(item => !optimistic.some(added => added.id === item.id))
      );
      push({ tone: 'error', text: teamErrorMessageFor(cause, t) });
    }
  };

  /**
   * Files dropped on the attachment area.
   *
   * They go to one folder in the space's root — the same one for every task,
   * made on first use — because "which folder does this screenshot belong in?"
   * is a question with no useful answer, and the task's own list is what gives
   * the file its meaning. Each upload is attached the moment it lands, so a
   * long drop fills the grid as it goes rather than at the end.
   */
  const [dropping, setDropping] = useState(false);
  /**
   * What is in flight, in order, with how far each has got.
   *
   * A tile per file, not a number in a corner: a video takes half a minute
   * through the relay, and for that half minute the only honest answer to
   * "is this working?" is the file's own name with a bar under it. The count
   * alone left a person watching a dialog that looked idle.
   */
  const [uploads, setUploads] = useState<
    { id: string; name: string; sent: number; total: number }[]
  >([]);
  const dropDepth = useRef(0);

  /** How many files one drop may carry: a mis-drop of a home folder is not a task. */
  const MAX_DROPPED_FILES = 200;

  /* Until the last file is in and linked the page asks before it unloads, whichever task is open
     by then: it is this page that links it. */
  const uploadDropped = (files: File[], folders: FileSystemDirectoryEntry[] = []) =>
    askBeforeUnload(copyDropped(files, folders));

  const copyDropped = async (files: File[], folders: FileSystemDirectoryEntry[]): Promise<void> => {
    if ((files.length === 0 && folders.length === 0) || !canEdit || !can('upload')) return;
    // Before the first byte: a new task left while its file is on the way is not an empty draft.
    onEdit?.();
    /*
     * The seam is for tests; the real screens hand this editor the shared
     * `teamApi`, which is a different object from `defaultClient` — so a drop
     * did nothing at all on every screen that passes its own client. The
     * fallback is the production path, not a nicety.
     */
    const ensureFolder = client.ensureTaskDropFolder ?? teamApi.ensureTaskDropFolder;
    const sendFile = client.uploadFile ?? uploadTeamFile;

    let root: { materialId: string };
    try {
      root = await ensureFolder(teamId);
    } catch (cause) {
      push({ tone: 'error', text: teamErrorMessageFor(cause, t) });
      return;
    }

    /**
     * Sends one file into a folder. Its tile stands until `attach` is done: gone with the last
     * byte, it left its cell empty until the server had written the link.
     */
    const sendOne = async (
      file: File,
      destinationMaterialId: string,
      attach?: (materialId: string) => Promise<void>
    ): Promise<void> => {
      const tracking = {
        id: `${Date.now()}:${file.name}:${Math.random().toString(36).slice(2, 8)}`,
        name: file.name,
        sent: 0,
        total: file.size
      };
      setUploads(current => [...current, tracking]);
      const notice = push({
        tone: 'info',
        sticky: true,
        text: t('teamTaskAttachmentUploading', { name: file.name })
      });
      try {
        const idempotencyKey = crypto.randomUUID();
        await client.beginTaskUpload?.(teamId, task.id, idempotencyKey);
        const uploaded = await sendFile({
          idempotencyKey,
          teamId,
          destinationFolderId: destinationMaterialId,
          file,
          conflictMode: 'keep_both',
          replaceMaterialId: null,
          versionOfMaterialId: null,
          onProgress: (sent, total) =>
            setUploads(current =>
              current.map(item => (item.id === tracking.id ? { ...item, sent, total } : item))
            )
        });
        if (!uploaded.materialId) throw new Error('INVALID_RESPONSE');
        await attach?.(uploaded.materialId);
        update(notice, {
          tone: 'success',
          sticky: false,
          text: t('teamTaskAttachmentUploaded', { name: file.name })
        });
      } catch (cause) {
        update(notice, {
          tone: 'error',
          sticky: false,
          text: t('teamTaskAttachmentUploadFailed', {
            name: file.name,
            reason: teamErrorMessageFor(cause, t)
          })
        });
      } finally {
        setUploads(current => current.filter(item => item.id !== tracking.id));
      }
    };

    /** Writes the link and puts the tile on screen, as a real attachment. */
    const attachOne = async (input: {
      materialId: string;
      name: string;
      category: TeamTaskAttachmentSummary['category'];
      kind?: TeamTaskAttachmentSummary['kind'];
    }) => {
      const attached = await attachTaskMaterialsInChunks({
        client,
        teamId,
        taskId: task.id,
        materialIds: [input.materialId]
      });
      if (attached.rejected.length > 0) {
        push({
          tone: 'error',
          text: t('teamTaskAttachmentUploadFailed', {
            name: input.name,
            reason: attached.rejected[0]?.code ?? 'REJECTED'
          })
        });
        return;
      }
      setPersistedAttachments(current =>
        uniqueAttachments(current, [
          {
            id: `${task.id}:${input.materialId}`,
            taskId: task.id,
            materialId: input.materialId,
            name: input.name,
            category: input.category,
            kind: input.kind ?? 'file',
            availability: 'ready',
            previewState: 'pending',
            position: current.length,
            driveVersion: null
          }
        ])
      );
      setTask(current => ({ ...current, attachmentCount: current.attachmentCount + 1 }));
      // A drop that worked clears whatever the last failure was saying: an
      // error line left over from a re-read that timed out during the upload
      // is exactly the thing that made a working upload look broken.
      setError(null);
    };

    const fileCategory = (file: File) =>
      classifyMaterial({
        kind: 'file',
        mimeType: file.type || null,
        fileExtension: file.name.includes('.') ? (file.name.split('.').pop() ?? null) : null
      }).category ?? null;

    /*
     * A dropped folder stays a folder.
     *
     * A landing is a tree of files that only works whole, so flattening it into
     * the drawer would deliver something that no longer opens. The tree is
     * rebuilt under the drop folder — one Drive folder per directory — and the
     * *folder* is what the task gets attached, as one tile rather than fifty.
     */
    const copyFolder = async (
      directory: FileSystemDirectoryEntry,
      parentMaterialId: string,
      budget: { left: number }
    ): Promise<void> => {
      // The second «landing» dropped is another landing: its files must not mix with the first's.
      const dropped = parentMaterialId === root.materialId;
      const made = await ensureFolder(teamId, {
        name: directory.name,
        parentMaterialId,
        ...(dropped ? { fresh: true } : {})
      });
      const children = await readEntries(directory.createReader());
      for (const child of children) {
        if (budget.left <= 0) return;
        if (child.isDirectory) {
          await copyFolder(child as FileSystemDirectoryEntry, made.materialId, budget);
          continue;
        }
        const file = await entryFile(child as FileSystemFileEntry);
        if (!file) continue;
        budget.left -= 1;
        await sendOne(file, made.materialId);
      }
      if (dropped) {
        await attachOne({
          materialId: made.materialId,
          name: made.name,
          category: null,
          kind: 'folder'
        });
      }
    };

    const budget = { left: MAX_DROPPED_FILES };
    for (const folder of folders) {
      try {
        await copyFolder(folder, root.materialId, budget);
      } catch (cause) {
        push({
          tone: 'error',
          text: t('teamTaskAttachmentUploadFailed', {
            name: folder.name,
            reason: teamErrorMessageFor(cause, t)
          })
        });
      }
    }
    for (const file of files) {
      if (budget.left <= 0) {
        push({
          tone: 'error',
          text: t('teamTaskAttachmentDropTooMany', { count: MAX_DROPPED_FILES })
        });
        break;
      }
      budget.left -= 1;
      await sendOne(file, root.materialId, materialId =>
        attachOne({ materialId, name: file.name, category: fileCategory(file) })
      );
    }
    if (budget.left <= 0 && folders.length > 0) {
      push({
        tone: 'error',
        text: t('teamTaskAttachmentDropTooMany', { count: MAX_DROPPED_FILES })
      });
    }
  };

  /**
   * Detaching is written at once, and takeable back.
   *
   * It used to be staged until Save, which made the toast's Undo a promise
   * about a change that had not happened — and left the file attached if the
   * dialog was closed another way. The reversibility is real now: the Undo
   * re-attaches, which is the same guarantee trashing a file makes, and the
   * reason there is still no confirmation dialog in front of it (FR-028).
   */
  const detach = async (attachment: TeamTaskAttachmentSummary) => {
    if (detaching.current.has(attachment.materialId)) return;
    detaching.current.add(attachment.materialId);
    setPendingDetaches(current => current + 1);
    const flow = beginWorkspaceOperation('task_detach', crypto.randomUUID(), 1);
    setPersistedAttachments(current =>
      current.filter(item => item.materialId !== attachment.materialId)
    );
    // The count leaves with the tile: a count left behind reads as "one more to load".
    const count = (step: number) =>
      setTask(current => ({
        ...current,
        attachmentCount: Math.max(0, current.attachmentCount + step)
      }));
    count(-1);
    let receipt: TaskCleanupReceipt | null = null;
    try {
      if (client.detachTaskMaterialSafely) {
        receipt = await client.detachTaskMaterialSafely(teamId, task.id, attachment.materialId);
        flow.receipt(receipt.id);
        const saved = receipt;
        const cleanupFlow = beginWorkspaceOperation('task_cleanup', saved.id, 1);
        cleanupFlow.stage('accepted');
        cleanupFlows.current.set(saved.id, cleanupFlow);
        setCleanupReceipts(current => [saved, ...current.filter(item => item.id !== saved.id)]);
      } else await client.detachTaskMaterial(teamId, task.id, attachment.materialId);
      flow.stage('confirmed');
      onChanged({ ...task, attachmentCount: Math.max(0, persistedAttachments.length - 1) });
    } catch (cause) {
      flow.fail(cause);
      setPersistedAttachments(current => uniqueAttachments(current, [attachment]));
      count(1);
      push({ tone: 'error', text: teamErrorMessageFor(cause, t) });
      return;
    } finally {
      detaching.current.delete(attachment.materialId);
      setPendingDetaches(current => current - 1);
    }
    const undo = async () => {
      try {
        if (receipt && client.undoTaskMaterialDetach) {
          const restored = await client.undoTaskMaterialDetach(teamId, receipt.id);
          setCleanupReceipts(current =>
            current.map(item => (item.id === restored.id ? restored : item))
          );
          setPersistedAttachments(current => uniqueAttachments(current, [attachment]));
          count(1);
          onChanged({ ...task, attachmentCount: persistedAttachments.length });
        } else
          await addAttachments([
            {
              id: attachment.materialId,
              name: attachment.name,
              category: attachment.category,
              kind: attachment.kind
            } as TaskAttachmentCandidate
          ]);
      } catch (cause) {
        push({ tone: 'error', text: teamErrorMessageFor(cause, t) });
      }
    };
    setDetachDelivered(flow);
    push({
      tone: 'info',
      // Waiting: the file was uploaded for this task, and leaves with it unless it is kept.
      text: t(
        receipt?.state === 'waiting'
          ? 'teamToastAttachmentDetachedTrash'
          : 'teamToastAttachmentDetached',
        { name: attachment.name }
      ),
      action:
        !receipt || (client.undoTaskMaterialDetach && canOfferTaskDetachUndo(receipt))
          ? { label: t('teamUndo'), run: () => void undo() }
          : undefined
    });
  };

  /* Restored text over a field somebody else has since changed quotes the version it was typed
     over, so the server refuses it and the two are put side by side. */
  const restoredOver = useRef(
    unsent && unsentEditIsStale(unsent, initialTask) ? unsent.base.updatedAt : null
  );

  /* What the last write was made over. A read that lands behind a refused write must not pass
     for the version the text was typed over, or the text would go over somebody else's. */
  const sentOver = useRef(unsent?.base ?? initialTask);

  const keepLost = (patch: TeamTaskPatch) => {
    const base = sentOver.current;
    keepUnsentTaskEdit({ base, patch });
    push({
      tone: 'error',
      sticky: true,
      text: t('teamTaskSaveLost', { name: patch.title ?? base.title }),
      action: onReopen && { label: t('teamTaskOpenCreated'), run: onReopen }
    });
  };

  /* A number still being typed when the task is left goes first, into the queue the autosave
     empties behind it: its own effect, declared below, is undone after this one. */
  const leave = useRef<() => void>(() => undefined);
  useEffect(() => () => leave.current(), []);

  const autosave = useTaskAutosave({
    write: async patch => {
      if (!restoredOver.current) {
        const { progressValue, progressMax } = confirmedTask.current;
        sentOver.current = { ...versionBase.current, progressValue, progressMax };
      }
      // The scale alone is not held to a version: one field, last writer wins — a slider is not
      // something two people argue over. In the queue with the rest, it is retried and never lost.
      const expectedUpdatedAt =
        restoredOver.current ?? (isGuarded(patch) ? versionBase.current.updatedAt : undefined);
      const response = await client.updateTask(
        teamId,
        task.id,
        expectedUpdatedAt ? { ...patch, expectedUpdatedAt } : patch
      );
      restoredOver.current = null;
      trackTaskWrite(patch, response);
      // The update RPC returns only the physical row. Keep derived relations
      // from the latest state, including changes made while this write awaited.
      const current = taskRef.current;
      return {
        ...response,
        attachmentCount: current.attachmentCount,
        agents: current.agents,
        labels: current.labels
      };
    },
    read: async () => {
      const value = await client.getTask({ teamId, taskId: task.id });
      return value?.task ?? null;
    },
    rebase: newer => {
      const over = restoredOver.current ? sentOver.current : versionBase.current;
      if (clashes(newer, over, confirmedTask.current)) return false;
      hydrateTask(newer);
      confirmedTask.current = newer;
      versionBase.current = newer;
      restoredOver.current = null;
      return true;
    },
    onEdit,
    onLeaving: () => leave.current(),
    onLost: keepLost,
    onSaved: (updated, patch) => {
      const known = confirmedTask.current;
      if (patch && !isGuarded(patch)) {
        if (compareTaskVersions(updated.updatedAt, known.updatedAt) >= 0) {
          // The scale may have been moved again since, and stays where it is.
          const { progressValue, progressMax } = updated;
          receive(updated, { ...known, progressValue, progressMax });
          setTask(updated);
        }
        onChanged(updated);
        return;
      }
      versionBase.current = updated;
      if (pendingConflictChoice.current) {
        setRefreshReceipt(pendingConflictChoice.current);
        pendingConflictChoice.current = null;
      }
      hydrateTask(updated);
      confirmedTask.current = updated;
      setTask(updated);
      setError(null);
      onChanged(updated);
    }
  });

  const resend = useRef(unsent);
  useEffect(() => {
    const edit = resend.current;
    if (!edit || !canEdit) return;
    resend.current = undefined;
    dropUnsentTaskEdit(edit.base.id);
    autosave.save(edit.patch);
  }, [autosave, canEdit]);

  useEffect(() => {
    const attempt = pendingConflictChoice.current;
    if (!attempt || (autosave.state !== 'failed' && autosave.state !== 'conflict')) return;
    attempt.finish(
      'failure',
      autosave.state === 'conflict' ? { code: 'SOURCE_CHANGED' } : undefined
    );
    pendingConflictChoice.current = null;
  }, [autosave.state, autosave.conflict]);

  const takeServerVersion = () => {
    const reviewed = autosave.conflict;
    if (!reviewed) return;
    pendingConflictChoice.current?.finish('cancelled');
    pendingConflictChoice.current = null;
    restoredOver.current = null;
    const observed = confirmedTask.current;
    const newer =
      observed.id === reviewed.id &&
      observed.teamId === reviewed.teamId &&
      compareTaskVersions(observed.updatedAt, reviewed.updatedAt) > 0
        ? observed
        : reviewed;
    const receipt = taskAttempt('task_editor_refresh', taskFlowFor(newer));
    receipt.accepted();
    setTitle(newer.title);
    setNote(newer.note ?? '');
    setStatus(newer.status);
    setAssigneeId(newer.assigneeId ?? '');
    setDateOn(newer.dateOn);
    setProgressMax(newer.progressMax);
    setProgressMaxInput(String(newer.progressMax));
    setProgressValue(newer.progressValue);
    setRefreshReceipt(receipt);
    autosave.takeNewer(newer);
  };
  const keepLocalVersion = () => {
    const newer = autosave.conflict;
    if (!canEdit || !newer) return;
    pendingConflictChoice.current?.finish('cancelled');
    const attempt = taskAttempt('task_editor_preserve_draft', taskFlowFor(newer));
    attempt.accepted();
    pendingConflictChoice.current = attempt;
    // Explicit review selects this version; a further peer change still conflicts.
    restoredOver.current = null;
    versionBase.current = newer;
    autosave.overwrite();
  };

  /*
   * The scale is changed once, when its number is finished (Enter, leaving the field, leaving the
   * task): read digit by digit, 4 of 10 on the way to 100 went through 1 and came out as 100 of 100.
   *
   * The value moves with the scale rather than being cut down to fit it: 90 of 100 becomes 9 of
   * 10, which is the same progress said in a different unit. Clamping instead reported the task as
   * finished — 10 of 10 — for the sake of a change that was about the unit, not the work.
   */
  const commitProgressMax = () => {
    const next = /^\d+$/u.test(progressMaxInput)
      ? Math.min(TASK_PROGRESS_MAX, Math.max(1, Number(progressMaxInput)))
      : progressMax;
    setProgressMaxInput(String(next));
    if (!canEdit || next === progressMax) return;
    const value = Math.min(next, Math.round((progressValue / Math.max(1, progressMax)) * next));
    setProgressMax(next);
    setProgressValue(value);
    autosave.save({ progressValue: value, progressMax: next });
  };
  leave.current = commitProgressMax;

  const saveStatus = (next: TeamTaskSummary['status']) => {
    if (!canEdit || next === status) return;
    setStatus(next);
    setError(null);
    // Status and text share one versioned queue: blur can have started a text
    // write immediately before this click. Preserve conflicts for peer edits.
    autosave.save({ status: next });
  };

  /**
   * Closing is just closing.
   *
   * There is nothing to lose on the way out any more, so the dialog that used
   * to stand in the door — "you have unsaved changes" — has nothing to ask.
   * Anything still waiting out the typing pause goes first.
   */
  const requestClose = () => {
    autosave.flush();
    onClose();
  };

  /* Beside the board nothing takes the focus from the card: the arrows go on to the next one.
     Only a new task opens in its name. */
  useEffect(() => {
    if (!import.meta.env.VITE_SIDE_PANEL || !opensInTitle.current) return;
    document.getElementById('team-task-title')?.focus({ preventScroll: true });
  }, []);

  /* The right to edit was taken with words still on screen that the server does not have. */
  const saved = confirmedTask.current;
  const unsavedText = canEdit
    ? []
    : [
        title.trim() !== saved.title.trim() ? title : null,
        note.trim() !== (saved.note ?? '').trim() ? note : null
      ].filter((text): text is string => Boolean(text?.trim()));
  const copyUnsaved = async () => {
    try {
      await navigator.clipboard.writeText(unsavedText.join('\n\n'));
      push({ tone: 'success', text: t('teamTaskUnsavedCopied') });
    } catch {
      push({ tone: 'error', text: t('teamTaskUnsavedCopyFailed') });
    }
  };

  const frame = (
    <div className="team-task-editor-frame">
      <div className="team-task-editor">
        <h2 id="team-task-editor-title" className="visually-hidden" tabIndex={-1}>
          {t('teamTaskEditTitle')}
        </h2>
        <form
          className="team-dialog-form team-task-editor-brief"
          // Nothing submits any more; Enter in a field must not reload the page.
          onSubmit={event => event.preventDefault()}
        >
          {/* A viewer sees a dialog of dead fields and no reason for it. The
            fields stay — reading them is the point — and the boundary is
            said once, at the top, in the product's own words (FR-004). */}
          {!canEdit && <PermissionState message={t('teamTaskReadOnly')} />}
          <Collapse open={unsavedText.length > 0 && autosave.state !== 'saving'}>
            <Alert
              color="warning"
              live="alert"
              action={
                <Button type="button" size="sm" variant="ghost" onClick={() => void copyUnsaved()}>
                  {t('teamTaskUnsavedCopy')}
                </Button>
              }
            >
              {t('teamTaskUnsavedNoRight')}
            </Alert>
          </Collapse>
          {/* The title and the editor's own receipt and menu share a line (024):
              a row above the title held one "…" and pushed the task down a line
              on a laptop screen. */}
          <div className="team-task-title-row">
            <FormField
              className="team-task-title-field"
              label={t('teamTaskTitle')}
              htmlFor="team-task-title"
            >
              <Input
                id="team-task-title"
                value={title}
                maxLength={160}
                required
                disabled={!canEdit}
                /* A brand-new task opens with a stand-in name; selecting it
                 means the first thing typed replaces it instead of landing
                 after it. */
                onFocus={event => {
                  if (event.target.value === t('teamTaskUntitled')) event.target.select();
                }}
                onChange={event => {
                  const next = event.target.value;
                  setTitle(next);
                  if (!canEdit) return;
                  // A name cleared to be typed again is not a name to save (089): sent as
                  // it was, it failed, and every edit after it was lost with the dialog.
                  if (next.trim()) autosave.saveSoon({ title: next });
                  else autosave.forget('title');
                }}
                onBlur={() => {
                  if (!title.trim()) setTitle(confirmedTask.current.title);
                  autosave.flush();
                }}
              />
            </FormField>
            <div className="team-task-editor-heading">
              {/* Quiet when it works, loud when it does not. A save that
                succeeded is a receipt that fades; a save that failed keeps
                the words on screen and offers the retry, because the one
                thing worse than a spinner is silence over lost work. */}
              {canEdit && autosave.state === 'saving' && (
                <small className="team-task-saved" aria-live="polite">
                  {t('teamTaskSaving')}
                </small>
              )}
              {canEdit && autosave.state === 'saved' && (
                <small className="team-task-saved" aria-live="polite">
                  {t('teamTaskSaved')}
                </small>
              )}
              {/* Deleting lives in the editor's own menu (024, FR-088): a red
                button in the middle of the form was the loudest thing on a
                screen about a brief. It still confirms — a task cannot be
                given back whole, so an Undo would be a quieter lie (021, R3). */}
              {canEdit && onDelete && (
                <>
                  <IconButton
                    title=""
                    ref={editorMenuTrigger}
                    className="team-task-editor-menu"
                    size="sm"
                    variant="ghost"
                    label={t('teamTaskEditorMenu')}
                    onClick={() => setEditorMenuOpen(true)}
                  >
                    <MoreHorizontal size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
                  </IconButton>
                  <DropdownMenu
                    open={editorMenuOpen}
                    onClose={() => setEditorMenuOpen(false)}
                    anchor={editorMenuTrigger}
                    label={t('teamTaskEditorMenu')}
                    items={[
                      {
                        id: 'delete',
                        label: t('teamTaskDelete'),
                        destructive: true,
                        icon: (
                          <Trash2 size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
                        ),
                        onSelect: () => setConfirmingDelete(true)
                      }
                    ]}
                  />
                </>
              )}
            </div>
          </div>
          {/* Under the name, not beside it (089): beside it the words took the name's room
              and left one word of it on screen. */}
          {canEdit && autosave.state === 'failed' && (
            <small className="team-task-save-failed" role="alert">
              {t('teamTaskSaveFailed')}
              <Button size="sm" color="error" variant="ghost" onClick={autosave.overwrite}>
                {t('teamTaskRetrySave')}
              </Button>
            </small>
          )}
          {/* What the task is, read across one line (024, FR-085): its state,
            who has it, when it is for. */}
          <div className="team-task-editor-facts">
            <TaskStatusControl
              adaptive
              value={status}
              disabled={!canEdit}
              onChange={next => void saveStatus(next)}
            />
            {/* Always in the editor (the owner, 024, revising FR-089): hidden
                in a space of one, the field looked lost rather than quiet —
                and its last line is how the second person gets invited. */}
            <>
              {/* Who has it: the select says "not assigned" by itself, so it needs no
                caption beside it, and the person you want may not be in the space yet —
                inviting them is the list's last line rather than a second button (024,
                FR-031, US14). */}
              {(() => {
                const assignee = (
                  <Select
                    id="team-task-assignee"
                    className="team-task-assignee-select"
                    aria-label={t('teamTaskAssignee')}
                    value={assigneeId}
                    disabled={!canEdit}
                    placeholder={t('teamTaskUnassigned')}
                    options={[
                      ...(assigneeId && !members.some(member => member.userId === assigneeId)
                        ? [
                            {
                              value: assigneeId,
                              label:
                                task.assigneeId === assigneeId
                                  ? (task.assigneeLabelSnapshot ?? t('teamFormerMember'))
                                  : t('teamFormerMember')
                            }
                          ]
                        : []),
                      ...members.map(member => ({
                        value: member.userId,
                        label: member.displayName ?? t('teamMemberUnnamed')
                      })),
                      ...(canEdit && can('manage_members') && client.createInvitation
                        ? [{ value: INVITE_OPTION, label: `+ ${t('teamTaskInviteSomeone')}` }]
                        : [])
                    ]}
                    onChange={next => {
                      if (next === INVITE_OPTION) {
                        setInviting(true);
                        return;
                      }
                      setAssigneeId(next);
                      if (canEdit) autosave.save({ assigneeId: next || null });
                    }}
                  />
                );
                // Who made the task, muted and before who has it: the arrow says the rest.
                // One group, so the name never stays on a line the field has left.
                return editorAuthor ? (
                  <span className="team-task-editor-who">
                    <span className="team-task-editor-author">
                      <span className="team-task-author">{editorAuthor}</span>
                      <ArrowRight
                        className="team-task-people-arrow"
                        size={ICON_SIZE}
                        strokeWidth={ICON_STROKE}
                        aria-hidden="true"
                      />
                    </span>
                    {assignee}
                  </span>
                ) : (
                  assignee
                );
              })()}
            </>
            <TaskDateField
              value={teamTaskDate({ dateOn, createdAt: task.createdAt })}
              isCustom={dateOn !== null}
              createdOn={teamTaskDate({ dateOn: null, createdAt: task.createdAt })}
              disabled={!canEdit}
              onChange={next => {
                setDateOn(next);
                if (canEdit) autosave.save({ dateOn: next });
              }}
            />
          </div>
          {/* The accounts and the tags, right under state · who · when (024): which
              agent a launch is on is the task's main fact, and it sat under a tall
              empty drop tile in the other column. */}
          <div className="team-task-editor-tags">
            {/* The accounts this task is about (017). Written at once, like
            status: a tag is a fact about the task, not a draft of one. */}
            <TaskAgentTagsEditor
              teamId={teamId}
              taskId={task.id}
              taskTitle={title}
              tags={task.agents}
              canEdit={canEdit}
              client={client}
              onEdit={onEdit}
              onTagsChange={agents => {
                relationRevision.current.agents += 1;
                setTask(current => ({ ...current, agents }));
                onTagsChange?.(agents);
              }}
              /* A launch means the work has started (024): a task still "To do" after its
                 launch was marked read as if nothing had happened. */
              onLaunched={() => {
                if (status === 'todo') void saveStatus('in_progress');
              }}
            />
            {/* The team's own tags (018), from the dictionary in settings. */}
            <TaskLabelsEditor
              teamId={teamId}
              taskId={task.id}
              labels={task.labels}
              available={labels}
              canEdit={canEdit}
              client={client}
              onEdit={onEdit}
              onLabelsChange={next => {
                relationRevision.current.labels += 1;
                setTask(current => ({ ...current, labels: next }));
                onLabelsChange?.(next);
              }}
              // A tag made from inside the task belongs to the space, so the
              // dictionary the board and the settings read has to learn it too.
              onLabelCreated={onLabelCreated}
            />
          </div>
          <FormField
            className="team-task-brief-field"
            label={t('teamTaskDescription')}
            htmlFor="team-task-description"
          >
            {/* Short when the brief is short; it grows as it is written (FR-087). A launch's
                address in it reads as the launch, and a click opens it (2026-12-05). */}
            <TaskNoteEditor
              id="team-task-description"
              teamId={teamId}
              className="ui-textarea team-task-description-input"
              label={t('teamTaskDescription')}
              placeholder={t('teamTaskDescriptionPlaceholder')}
              value={note}
              maxLength={TEAM_TASK_NOTE_MAX}
              disabled={!canEdit}
              onChange={value => {
                setNote(value);
                // A brief of spaces alone is no brief (089); sent as text it was refused.
                if (canEdit) autosave.saveSoon({ note: value.trim() ? value : null });
              }}
              onBlur={autosave.flush}
              onOpenLaunch={autosave.flush}
            />
          </FormField>
          {/* Named where it stands, like Accounts and Tags below it: a
              red bar with a "0" on it and no word read as an error, not
              as "nothing done yet". */}
          <div
            className="team-task-editor-progress-group"
            role="group"
            aria-labelledby="team-task-progress-title"
          >
            <TaskProgressScale
              value={progressValue}
              max={progressMax}
              disabled={!canEdit}
              label={t('teamTaskProgressScale')}
              onChange={setProgressValue}
              onCommit={next => {
                if (canEdit) autosave.save({ progressValue: next, progressMax });
              }}
            />
            {/* Keep the name and its value at the end of the scale: the bar and
                its reading are one control, not two stacked fields. */}
            <div className="team-task-editor-progress-head">
              <span id="team-task-progress-title" className="team-task-accounts-label">
                {t('teamTaskProgressTitle')}
              </span>
              <span className="team-task-progress-readout">
                <span>{progressValue}</span>
                <span aria-hidden="true">/</span>
                <Input
                  id="team-task-progress-max"
                  className="team-task-progress-max-inline"
                  aria-label={t('teamTaskProgressMax')}
                  size="sm"
                  inputMode="numeric"
                  type="number"
                  min={1}
                  max={TASK_PROGRESS_MAX}
                  value={progressMaxInput}
                  disabled={!canEdit}
                  onChange={event => {
                    onEdit?.();
                    setProgressMaxInput(event.target.value);
                  }}
                  onBlur={commitProgressMax}
                  onKeyDown={event => {
                    if (event.key === 'Enter') commitProgressMax();
                  }}
                />
              </span>
              {canEdit &&
                can('manage_metadata') &&
                defaultMax !== null &&
                progressMax !== defaultMax && (
                  <Button
                    className="team-task-progress-max-save"
                    size="sm"
                    color="neutral"
                    variant="ghost"
                    disabled={savingDefaultMax}
                    onClick={async () => {
                      setSavingDefaultMax(true);
                      try {
                        await teamApi.setTaskProgressMaxDefault(teamId, progressMax);
                        setDefaultMax(progressMax);
                        push({ tone: 'success', text: t('teamTaskProgressMaxSaved') });
                      } catch {
                        push({ tone: 'error', text: t('teamTaskAttachmentActionFailed') });
                      } finally {
                        setSavingDefaultMax(false);
                      }
                    }}
                  >
                    {t('teamTaskProgressMaxSaveDefault')}
                  </Button>
                )}
            </div>
          </div>
          {error && (
            <ErrorState
              message={t('teamTaskReadFailed')}
              onRetry={() => void load({ hydrate: true })}
              retryLabel={t('teamTaskRetrySave')}
            />
          )}
        </form>
        {/* What the task is about: its materials first, because they are the work. */}
        <div className="team-task-editor-work">
          <RestitchDeliveryNotices
            states={restitch.states}
            onConfigure={can('manage_metadata') ? openRestitchSettings : null}
          />
          {/* The whole section takes a drop, not a small strip inside it: a
          person aims at "the attachments", and a target the size of the
          thing it is named after cannot be missed. */}
          <section
            className={`team-task-attachments${dropping ? ' is-dropping' : ''}`}
            aria-labelledby="team-task-attachments-title"
            onDragEnter={event => {
              if (!canDrop(event)) return;
              event.preventDefault();
              dropDepth.current += 1;
              setDropping(true);
            }}
            onDragOver={event => {
              if (!canDrop(event)) return;
              // Without this the browser opens the file instead, which loses
              // the task and everything typed into it.
              event.preventDefault();
              event.dataTransfer.dropEffect = 'copy';
            }}
            onDragLeave={() => {
              // Counted, not toggled: dragging over a tile inside the section
              // fires `leave` for the section itself.
              dropDepth.current = Math.max(0, dropDepth.current - 1);
              if (dropDepth.current === 0) setDropping(false);
            }}
            onDrop={event => {
              if (!canDrop(event)) return;
              event.preventDefault();
              dropDepth.current = 0;
              setDropping(false);
              // Read synchronously: `webkitGetAsEntry` is only valid for the
              // duration of the event, and it is the only way to tell a folder
              // from a file before trying to send it.
              /*
               * Entries, not `files`: a folder is in `files` too, as a
               * zero-byte record that would upload as an empty file of that
               * name. The entries are the only way to walk into it, and they
               * are only valid for the length of this event.
               */
              const dropped = droppedEntries(event.dataTransfer);
              void uploadDropped(dropped.files, dropped.folders);
            }}
          >
            <div className="team-task-attachments-heading">
              <div>
                <h3 id="team-task-attachments-title">{t('teamTaskAttachments')}</h3>
                {/* Said while there is nothing yet; once there are files the
                tiles and the picker speak for themselves (024, US14). */}
                {shownCount === 0 && (
                  <p>
                    {canEdit && can('upload')
                      ? t('teamTaskAttachmentsDropHint')
                      : t('teamTaskAttachmentsHint')}
                  </p>
                )}
              </div>
              {/* A zero says nothing the empty grid does not (024). */}
              {shownCount > 0 && (
                <div className="team-task-attachments-acts">
                  {!holdAttachments && launchable.length > 1 && (
                    <SelectionLaunch
                      items={launchable}
                      permissions={activeTeam?.permissions ?? null}
                    />
                  )}
                  <Badge size="sm">{t('teamTaskAttachmentsCount', { count: shownCount })}</Badge>
                </div>
              )}
            </div>

            {/* A re-read with nothing to stand in for (no count yet) still says so. */}
            {loading && !holdAttachments && (
              <LabeledSkeleton label="teamTaskLoadingAttachments" rows={2} />
            )}
            <div className="team-task-attachment-grid">
              {/* The shape of what is coming, so the list does not jump when it lands — and
                the sentence stays, because a bare shimmer is indistinguishable from a stuck
                screen. */}
              {Array.from({ length: pendingTiles }, (_, index) => (
                <div
                  key={`pending:${index}`}
                  className="team-task-attachment is-placeholder"
                  aria-hidden={index > 0 || undefined}
                >
                  <div className="team-task-attachment-preview">
                    {index === 0 && (
                      <span className="team-task-attachment-fallback" aria-live="polite">
                        {t('teamTaskLoadingAttachments')}
                      </span>
                    )}
                  </div>
                  <div className="team-task-attachment-caption">
                    {/* A third line for the folder path, which only a task with more
                      than one file can show. */}
                    <Skeleton shape="text" count={pendingTiles > 1 ? 3 : 2} />
                    <Skeleton shape="row" />
                  </div>
                </div>
              ))}
              {(holdAttachments ? [] : visibleAttachments).map(attachment => (
                <TaskAttachmentTile
                  // By the file, not the row: the draft becomes the attachment in place,
                  // with its picture, instead of being taken down and loaded again.
                  key={attachment.materialId}
                  teamId={teamId}
                  attachment={attachment}
                  client={client}
                  isDraft={attachment.id.startsWith('draft:')}
                  onDetach={canEdit ? () => void detach(attachment) : undefined}
                  onReveal={() => void revealAttachment(attachment)}
                  onDownloadRestitched={
                    can('download') ? () => deliverRestitched(attachment) : undefined
                  }
                  onProductCatalog={
                    attachment.category === 'video' && !attachment.id.startsWith('draft:')
                      ? () =>
                          void findParentFolder(attachment).then(parentFolderId =>
                            setCatalogFor({
                              id: attachment.materialId,
                              name: attachment.name,
                              parentFolderId
                            })
                          )
                      : undefined
                  }
                  onTranscribe={
                    spaceQueue && attachment.category === 'video'
                      ? () =>
                          void findParentFolder(attachment).then(folderId =>
                            spaceQueue.enqueueTranscriptions([
                              {
                                id: attachment.materialId,
                                name: attachment.name,
                                folderId: folderId ?? null,
                                attachTo: { taskId: task.id }
                              }
                            ])
                          )
                      : undefined
                  }
                  onCompress={
                    spaceQueue && attachment.category === 'video'
                      ? () =>
                          void findParentFolder(attachment).then(folderId =>
                            setCompressing({
                              id: attachment.materialId,
                              name: attachment.name,
                              folderId: folderId ?? null
                            })
                          )
                      : undefined
                  }
                  onProcess={() =>
                    void findParentFolder(attachment).then(folderId =>
                      setProcessing({
                        material: {
                          id: attachment.materialId,
                          name: attachment.name,
                          category: attachment.category
                        },
                        folderId: folderId ?? null
                      })
                    )
                  }
                  browseClient={client}
                  companionsRevision={companionsRevision}
                  folderPath={pathsDiffer ? pathOfAttachment(attachment.materialId) : null}
                  restitching={restitch.states[attachment.materialId]?.kind === 'running'}
                />
              ))}
              {uploads.map(item => (
                <div key={item.id} className="team-task-attachment is-uploading">
                  <div className="team-task-attachment-preview">
                    <span className="team-task-attachment-fallback">
                      {t('teamTaskAttachmentUploadingShare', {
                        percent: item.total > 0 ? Math.round((item.sent / item.total) * 100) : 0
                      })}
                    </span>
                  </div>
                  <div className="team-task-attachment-caption">
                    <div className="team-task-attachment-caption-heading">
                      <div>
                        <strong title={item.name}>{item.name}</strong>
                        <small>{t('teamTaskAttachmentUploadingLabel')}</small>
                      </div>
                    </div>
                    <Progress
                      className="team-task-attachment-progress"
                      size="xs"
                      label={t('teamTaskAttachmentUploading', { name: item.name })}
                      value={item.total > 0 ? (item.sent / item.total) * 100 : 0}
                    />
                  </div>
                </div>
              ))}
              {canEdit && (
                <TaskAttachmentPicker
                  teamId={teamId}
                  client={client}
                  attachedMaterialIds={visibleMaterialIds}
                  uploads={uploads.map(item => item.id).join()}
                  startTrail={
                    persistedAttachments[0]
                      ? attachmentFolders.trailOf(persistedAttachments[0].materialId)
                      : undefined
                  }
                  pathOf={parent =>
                    folderPathLabel(parent, attachmentFolders.folders, t('teamExplorerRootLabel'))
                  }
                  trailTo={attachmentFolders.trailTo}
                  onAdd={addAttachments}
                />
              )}
            </div>
            {/* The tile is gone and the toast says so. These steps are for a screen reader:
                drawn, each one made the dialog a line taller and shorter again. A kept file
                is the ordinary end and needs no words. */}
            {pendingDetaches > 0 && (
              <p role="status" className="visually-hidden">
                {t('teamTaskDetachPending')}
              </p>
            )}
            {(cleanupReceipts.length > 0 || cleanupReadFailed) && (
              <div role="status" aria-live="polite">
                {cleanupReadFailed && <p>{t('teamBulkTrashUnknown')}</p>}
                {cleanupReceipts
                  .filter(item => item.state !== 'cancelled' && item.state !== 'retained')
                  .map(item => (
                    <p
                      key={item.id}
                      className={item.state === 'trashed' ? undefined : 'visually-hidden'}
                    >
                      {t(
                        item.state === 'trashed'
                          ? 'teamTaskCleanupTrashed'
                          : 'teamTaskCleanupWaiting'
                      )}
                    </p>
                  ))}
              </div>
            )}
            {!holdAttachments && persistedAttachments.length < task.attachmentCount && (
              <Button
                color="neutral"
                variant="outline"
                loading={loadingMore}
                onClick={() => void loadMore()}
              >
                {t('teamTaskLoadMoreAttachments')}
              </Button>
            )}
          </section>
          {/* What «Quick launch» on these files has made: the catalogs and their addresses
              (089). A client without the list — a test's, an older server's — shows none. */}
          {client.listTaskWork && (
            <TaskWork
              teamId={teamId}
              taskId={task.id}
              client={{ listTaskWork: client.listTaskWork }}
            />
          )}
        </div>
      </div>
    </div>
  );

  return (
    <>
      {import.meta.env.VITE_SIDE_PANEL ? (
        frame
      ) : (
        <Modal
          labelledBy="team-task-editor-title"
          onClose={requestClose}
          closeLabel={t('teamCancel')}
          /* A task that exists is opened to be read (089): the person who does the work used to
           land in its name and could retype it by accident. A new one still opens in its name. */
          initialFocus={opensInTitle.current ? '#team-task-title' : '#team-task-editor-title'}
          size="xl"
        >
          {frame}
        </Modal>
      )}
      {/* The one thing still worth a dialog: somebody else changed this task
          while you were changing it. Not a snap-back — the words you typed are
          still here, and you choose which version stands. It opens under somebody's typing, so
          no stray key answers it: the focus is on its name, and Escape leaves the task with the
          words kept. */}
      {autosave.state === 'conflict' && (
        <Modal
          nested
          labelledBy="team-task-conflict-title"
          onClose={requestClose}
          closeLabel={t('teamClose')}
          closeOnBackdrop={false}
          initialFocus="#team-task-conflict-title"
          size="sm"
        >
          <div className="team-task-conflict">
            <h2 id="team-task-conflict-title" tabIndex={-1}>
              {t('teamTaskConflictTitle')}
            </h2>
            <p>{t('teamTaskConflictDescription')}</p>
            {autosave.unread && (
              <ErrorState
                message={t('teamTaskReadFailed')}
                onRetry={() => void autosave.review()}
                retryLabel={t('teamTaskRetrySave')}
              />
            )}
            {autosave.conflict && (
              <p className="team-task-conflict-newer">
                <strong>{autosave.conflict.title}</strong>
                {autosave.conflict.note ? <span>{autosave.conflict.note}</span> : null}
              </p>
            )}
            <div className="team-dialog-actions">
              <Button
                color="neutral"
                variant="ghost"
                disabled={!autosave.conflict}
                onClick={takeServerVersion}
              >
                {t('teamTaskConflictTakeNewer')}
              </Button>
              <Button
                color="primary"
                variant="solid"
                disabled={!canEdit || !autosave.conflict}
                onClick={keepLocalVersion}
              >
                {t('teamTaskConflictKeepMine')}
              </Button>
            </div>
          </div>
        </Modal>
      )}
      {inviting && client.createInvitation && (
        <Modal
          nested
          labelledBy="team-task-invite-title"
          onClose={() => setInviting(false)}
          closeLabel={t('teamCancel')}
          size="md"
        >
          <div className="team-task-invite">
            <h2 id="team-task-invite-title">{t('teamTaskInviteSomeone')}</h2>
            <InvitationPanel
              teamId={teamId}
              client={client as unknown as InvitationPanelClient}
              canManage
            />
          </div>
        </Modal>
      )}
      {catalogFor && (
        <ProductCatalogMenuDialog
          teamId={teamId}
          video={catalogFor}
          onClose={() => setCatalogFor(null)}
          onChanged={() => setCompanionsRevision(value => value + 1)}
        />
      )}
      {compressing && spaceQueue && (
        <TeamCompressorDialog
          teamId={teamId}
          items={[compressing]}
          client={client}
          onRun={plan => spaceQueue.enqueue(compressJobs(plan, { taskId: task.id }))}
          onClose={() => setCompressing(null)}
        />
      )}
      {processing && (
        <MaterialProcessFlow
          teamId={teamId}
          material={{
            id: processing.material.id,
            name: processing.material.name,
            category: processing.material.category ?? 'other'
          }}
          destinationFolderId={processing.folderId}
          browseClient={client}
          onFinished={materialId =>
            void attachResultToTask({
              teamId,
              taskId: task.id,
              materialId,
              name: processing.material.name,
              push: pushToast,
              t
            })
          }
          onClose={() => setProcessing(null)}
        />
      )}
      {confirmingDelete && onDelete && (
        <ConfirmDialog
          nested
          title={t('teamTaskDeleteConfirmTitle')}
          /* Names what goes and what stays: the files stay. */
          body={t('teamTaskDeleteConfirmBody')}
          confirmLabel={t('teamTaskDelete')}
          cancelLabel={t('teamCancel')}
          busy={deleting}
          onCancel={() => setConfirmingDelete(false)}
          onConfirm={() => {
            setDeleting(true);
            void onDelete(task).finally(() => setDeleting(false));
          }}
        />
      )}
    </>
  );
}
