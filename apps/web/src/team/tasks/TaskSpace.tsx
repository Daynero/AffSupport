import { withReadDeadline } from '../readCoordinator';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ListChecks } from 'lucide-react';
import type { TeamAccountSummary, TeamTaskPatch, TeamTaskSummary } from '@video-compressor/shared';
import {
  teamApi,
  TeamApiError,
  type TeamMemberSummary,
  type TeamAssigneeSummary
} from '../../api/team';
import { taskDeleteTitleKey, useI18n } from '../../i18n';
import { crossfadeLayout } from '../../lib/navigation';
import { Collapse, Empty, Input, PermissionState, Reveal, Switch } from '../../components/ui/index';
import { useOptionalAuth } from '../../auth/AuthContext';
import { useVisibleSerialRead } from '../catalog/useVisibleSerialRead';
import { useTeam } from '../TeamContext';
import { attachTaskMaterialsInChunks } from './TaskAttachmentPicker';
import { TaskCard } from './TaskCard';
import { TaskRow } from './TaskRow';
import { TaskFilterBar, type TaskBoardView } from './TaskFilterBar';
import { rememberRecent } from '../palette/recent';
import { currentRoute, navigateTo } from '../../lib/navigation';
import { TaskEditor, type TaskEditorClient } from './TaskEditor';
import { useTasks, type TaskAccountScope, type TasksClient } from './useTasks';
import { oneOf, persistedViewKey, usePersistedState } from '../persistedView';
import { useTaskLabels, type TaskLabelsClient } from '../labels/useTaskLabels';
import { useToasts } from '../../components/toast';
import { teamErrorMessageFor } from '../errors';
import {
  Button,
  ConfirmDialog,
  DropdownMenu,
  ErrorState,
  SelectionBar
} from '../../components/ui/index';
import { buildTeamRoute, parseTeamRoute } from '../routes';
import { ListBesidePanel } from '../workspace/ListBesidePanel';
import { useTaskActions, type TaskActionHandlers } from './useTaskActions';
import { useTaskClipboard, type TaskCopyClient } from './useTaskClipboard';
import { useCardListSelection } from '../useCardListSelection';
import { useCardMarqueeSelection } from '../useCardMarqueeSelection';
import { LabeledSkeleton } from '../../components/LabeledSkeleton';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons';
import { trackTaskPersonFilter, trackTaskViewChanged } from './taskAnalytics';

export type TaskSpaceClient = TaskCopyClient &
  TasksClient &
  TaskEditorClient &
  TaskLabelsClient & {
    listMembers(teamId: string, options?: { signal?: AbortSignal }): Promise<TeamMemberSummary[]>;
    listAssignees?: (
      teamId: string,
      options?: { signal?: AbortSignal }
    ) => Promise<TeamAssigneeSummary[]>;
    deleteTask(input: { teamId: string; taskId: string }): Promise<true>;
    listAccounts(teamId: string, options?: { signal?: AbortSignal }): Promise<TeamAccountSummary[]>;
  };

export interface TaskSourceAsset {
  /** One or more stable material ids to attach to the freshly created task. */
  ids?: string[];
  /** The legacy single-material shape remains valid for direct callers. */
  id?: string;
  /** Display label used to title the task (a single name, or an "N materials" summary). */
  name: string;
}

const defaultClient: TaskSpaceClient = teamApi;

function sourceMaterialIds(source: TaskSourceAsset | null): string[] {
  const candidateIds = source?.ids ?? (source?.id ? [source.id] : []);
  return [...new Set(candidateIds.filter(id => typeof id === 'string' && id.length > 0))];
}

function parseTaskAccountScope(value: unknown): TaskAccountScope | null {
  if (typeof value !== 'object' || value === null) return null;
  const record = value as Record<string, unknown>;
  if (record.kind === 'all') return { kind: 'all' };
  if (record.kind === 'account' && typeof record.accountId === 'string') {
    return { kind: 'account', accountId: record.accountId };
  }
  if (record.kind === 'agent' && typeof record.agentRowId === 'string') {
    return { kind: 'agent', agentRowId: record.agentRowId };
  }
  return null;
}

/** The board's smallest card and its gap, as `.team-task-grid` draws them (styles.css). */
const TASK_TILE = { min: 280, gap: 12 };

/** What a person can give a task besides files, tags and accounts, which are counted. */
const DRAFT_FIELDS = [
  'title',
  'note',
  'status',
  'assigneeId',
  'dateOn',
  'progressMax',
  'progressValue'
] as const;

export function TaskSpace({
  teamId,
  client = defaultClient,
  createFromAsset = null,
  onConsumedCreateFromAsset,
  openTaskId = null,
  onOpenTaskChange,
  onOpenMissing,
  scope: scopeProp,
  onScopeChange,
  assignee: assigneeAsked = null,
  onAssigneeApplied
}: {
  teamId: string;
  client?: TaskSpaceClient;
  createFromAsset?: TaskSourceAsset | null;
  onConsumedCreateFromAsset?: () => void;
  /** The task the address says is open, so a shared link lands on that task. */
  openTaskId?: string | null;
  /** Reports which task is open so the address can follow it. */
  onOpenTaskChange?: (taskId: string | null) => void;
  /** The address names a task that is gone: told once, and the address is cleaned by the owner. */
  onOpenMissing?: () => void;
  /** Which account's or agent's tasks the address asks for (017). */
  scope?: TaskAccountScope;
  onScopeChange?: (scope: TaskAccountScope) => void;
  /** A person the address asks the board to show once (from Members). */
  assignee?: string | null;
  /** Told when the request has been answered, so the address can drop it. */
  onAssigneeApplied?: () => void;
}) {
  const { t, language } = useI18n();
  const { push } = useToasts();
  const {
    can,
    revision: generalRevision,
    tasksRevision,
    membersRevision,
    accountsRevision,
    accessRevision,
    permissions
  } = useTeam();
  const auth = useOptionalAuth();
  const accessScope = JSON.stringify([teamId, auth?.user?.id, accessRevision, permissions]);
  const revision = tasksRevision ?? generalRevision;
  /**
   * The account scope is the address's when the shell supplies it, so a link
   * from the Accounts tab lands narrowed and Back widens it again; mounted on
   * its own it is local state, like the open task.
   */
  const [localScope, setLocalScope] = usePersistedState<TaskAccountScope>(
    persistedViewKey(teamId, 'tasks.scope'),
    { kind: 'all' },
    parseTaskAccountScope
  );
  const scope = onScopeChange ? (scopeProp ?? { kind: 'all' }) : localScope;
  const setScope = onScopeChange ?? setLocalScope;
  const tasks = useTasks({ teamId, revision, scope, client });
  /**
   * The space's tag dictionary (018), read once here and handed to both the
   * filter and the editor: two copies would mean two realtime channels for a
   * list that changes a few times a month.
   */
  const labels = useTaskLabels({ teamId, revision, client });
  /**
   * Which cards have their brief unfolded. Held here rather than in each card
   * so one control can open the whole board — reading every brief in a
   * column is how a morning starts — and so the label can say which way the
   * next press goes.
   */
  const [expandedIds, setExpandedIds] = useState<ReadonlySet<string>>(() => new Set());
  /**
   * Which tasks a bulk action applies to (024, FR-075).
   *
   * Not persisted: a selection is about what you are doing right now, and a
   * board that came back from a reload with seven tasks still ticked would be
   * offering to delete them on somebody else's behalf.
   */
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(() => new Set());
  /**
   * Whether the cards show their progress scales. Some boards are run on the
   * scale and some never touch it, and for the second kind it is a bar of
   * colour under every title. One press puts it away, and the space remembers.
   *
   * Through `persistedView` like every other board preference (024): it had a
   * storage key, a reader, a writer and an effect of its own, which is four
   * pieces of the same mechanism written twice — and the two disagreed about
   * what happens when you switch spaces.
   */
  const [progressShown, setProgressShown] = usePersistedState<boolean>(
    persistedViewKey(teamId, 'tasks.progressShown'),
    true,
    value => (typeof value === 'boolean' ? value : null)
  );
  /**
   * Cards or one line a task (089). Kept per space and per person, like the filters: a person who
   * runs a day of fifteen briefs from the list keeps it on the next visit.
   */
  const [view, setView] = usePersistedState<TaskBoardView>(
    persistedViewKey(teamId, `tasks.view:${tasks.myId ?? ''}`),
    'cards',
    oneOf<TaskBoardView>(['cards', 'list'])
  );
  const [members, setMembers] = useState<TeamAssigneeSummary[]>([]);
  const [membersRead, setMembersRead] = useState(false);
  /*
   * A person picked on the board who has left the space is not a filter anyone can still see in
   * the list, so it quietly goes back to everyone. Only once the directory has been read: an
   * empty list while it loads is not a reason to drop the choice.
   */
  const setAssignee = tasks.setAssignee;
  const assigneeFilter = tasks.assignee;
  useEffect(() => {
    if (
      assigneeFilter.kind === 'member' &&
      members.length > 0 &&
      !members.some(member => member.userId === assigneeFilter.userId)
    ) {
      setAssignee({ kind: 'all' });
    }
  }, [assigneeFilter, members, setAssignee]);
  /*
   * «Tasks» from a person's row in Members: the board shows that person's tasks, once. Me is
   * known at once; anyone else once the directory is read — a person who is not in it leaves
   * the filter as it was. The request is always handed back, so the address is cleaned.
   */
  const myId = tasks.myId;
  const answeredAsk = useRef<string | null>(null);
  useEffect(() => {
    if (!assigneeAsked) {
      answeredAsk.current = null;
      return;
    }
    if (answeredAsk.current === assigneeAsked) return;
    if (assigneeAsked === myId) {
      setAssignee({ kind: 'mine' });
      trackTaskPersonFilter('mine');
    } else if (membersRead) {
      if (members.some(member => member.userId === assigneeAsked)) {
        setAssignee({ kind: 'member', userId: assigneeAsked });
        trackTaskPersonFilter('member');
      }
    } else return;
    answeredAsk.current = assigneeAsked;
    onAssigneeApplied?.();
  }, [assigneeAsked, members, membersRead, myId, onAssigneeApplied, setAssignee]);
  const [accounts, setAccounts] = useState<TeamAccountSummary[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  /*
   * The request being served, by identity. It was the selection's ids in state: an effect run
   * twice before that state landed (StrictMode does exactly this) made the task twice, and the
   * same files sent again later were refused as "already being created".
   */
  const servedAssetRequest = useRef<object | null>(null);
  /**
   * A task created by the "Create task" button and not yet given anything of
   * its own. There is no separate form any more: the button makes the real
   * task and opens it, so the one window a person sees is the task itself. The
   * marker is what keeps the old promise that walking away leaves nothing
   * behind (FR-026) — an untouched draft is removed when its editor closes.
   *
   * A ref, not state: saving reports the change and closes the editor in the
   * same tick, so a `closeEditor` holding a render-time copy of this would see
   * the draft as untouched and delete the task the person had just saved.
   */
  const draft = useRef<{ id: string; touched: boolean; made: TeamTaskSummary } | null>(null);
  const touched = useCallback((id: string) => {
    if (draft.current?.id === id) draft.current.touched = true;
  }, []);

  /**
   * Which task the editor is showing.
   *
   * Controlled by the address when the shell supplies `onOpenTaskChange` — that
   * is what makes `?task=` survive a refresh and lets Back close the editor
   * instead of leaving the section. Mounted on its own (a preview, a test) it
   * falls back to local state, so opening a task still works.
   */
  const [localOpenId, setLocalOpenId] = useState<string | null>(null);
  const controlled = Boolean(onOpenTaskChange);
  const effectiveOpenId = controlled ? openTaskId : localOpenId;
  /*
   * The open task is the one the person is working on, not a row of the board.
   * Set to "Done" under an "In progress" filter it leaves the board — and the
   * editor used to close under the person's hands, then spring open again the
   * moment "Done" was chosen, because the address still named it. It stays
   * open on the last copy the board held until it is closed.
   */
  const lastOpenTask = useRef<TeamTaskSummary | null>(null);
  const listedOpenTask = effectiveOpenId
    ? (tasks.allTasks.find(task => task.id === effectiveOpenId) ?? null)
    : null;
  if (listedOpenTask) lastOpenTask.current = listedOpenTask;
  // Whatever way a task was opened — board, link, palette — it is the palette's most recent (024).
  const rememberedOpen = useRef<string | null>(null);
  useEffect(() => {
    if (!listedOpenTask || rememberedOpen.current === listedOpenTask.id) return;
    rememberedOpen.current = listedOpenTask.id;
    rememberRecent(teamId, { kind: 'task', id: listedOpenTask.id, name: listedOpenTask.title });
  }, [listedOpenTask, teamId]);
  /*
   * An address naming a task the board has not read — made a moment ago from the launches
   * (2026-12-05), or outside the board's filter — opened nothing until a reload: the editor
   * only opened what the board listed. The task is read by itself, and the board read again.
   */
  const [unlistedOpen, setUnlistedOpen] = useState<TeamTaskSummary | null>(null);
  const missingOpenId =
    effectiveOpenId &&
    !listedOpenTask &&
    lastOpenTask.current?.id !== effectiveOpenId &&
    !tasks.loading
      ? effectiveOpenId
      : null;
  const refetchTasks = tasks.refetch;
  const openMissing = useRef(onOpenMissing);
  openMissing.current = onOpenMissing;
  useEffect(() => {
    if (!missingOpenId) return;
    let live = true;
    void client
      .getTask({ teamId, taskId: missingOpenId, attachmentPageSize: 1 })
      .then(({ task }) => {
        if (live && task.id === missingOpenId) setUnlistedOpen(task);
      })
      // Gone or not this person's: told, and the board stays as it is.
      .catch(cause => {
        if (live && cause instanceof TeamApiError && cause.code === 'NOT_FOUND')
          openMissing.current?.();
      });
    void refetchTasks();
    return () => {
      live = false;
    };
  }, [client, missingOpenId, refetchTasks, teamId]);
  if (!listedOpenTask && unlistedOpen && unlistedOpen.id === effectiveOpenId)
    lastOpenTask.current = unlistedOpen;
  const openTask =
    listedOpenTask ??
    (effectiveOpenId && lastOpenTask.current?.id === effectiveOpenId ? lastOpenTask.current : null);
  const setOpenTask = (task: TeamTaskSummary | null) => {
    if (controlled) onOpenTaskChange?.(task?.id ?? null);
    else setLocalOpenId(task?.id ?? null);
  };

  useVisibleSerialRead({
    client,
    scopeKey: `${accessScope}:directory`,
    revision: membersRevision ?? generalRevision,
    read: async signal => {
      try {
        const value = await withReadDeadline(
          readSignal =>
            client.listAssignees
              ? client.listAssignees(teamId, { signal: readSignal })
              : client.listMembers(teamId, { signal: readSignal }),
          signal
        );
        if (!signal.aborted) {
          setMembers(value);
          setMembersRead(true);
        }
      } catch {
        if (!signal.aborted) {
          setMembers([]);
          setMembersRead(true);
        }
      }
    }
  });

  // The accounts feed the filter pill. Re-read when the space changes and when
  // this editor wrote a tag or a run — not on every task refetch, which would
  // be a second round trip per realtime tick for a list that rarely moves.
  const [accountsVersion, setAccountsVersion] = useState(0);
  useVisibleSerialRead({
    client,
    scopeKey: `${accessScope}:accounts:${accountsVersion}`,
    revision: accountsRevision ?? generalRevision,
    read: async signal => {
      try {
        const value = await withReadDeadline(
          readSignal => client.listAccounts(teamId, { signal: readSignal }),
          signal
        );
        if (!signal.aborted) setAccounts(value);
      } catch {
        if (!signal.aborted) setAccounts([]);
      }
    }
  });

  /** True when a filter is what is hiding the tasks, rather than there being none. */
  const filtered =
    tasks.statusFilter !== 'all' ||
    tasks.filter.kind !== 'all' ||
    scope.kind !== 'all' ||
    tasks.assignee.kind !== 'all' ||
    tasks.labelIds.length > 0;

  /** Everything the board changes about a task, so that a draft changed from its card is not empty. */
  const updateFromBoard = useCallback(
    (task: TeamTaskSummary, patch: TeamTaskPatch) => {
      touched(task.id);
      return tasks.update(task, patch, { checkVersion: false });
    },
    [tasks, touched]
  );

  /**
   * A draft that was left empty goes; one that would not go stays visible. Empty is what its row
   * says too, not only what was given to it here, and then what the server holds: somebody may
   * have filled it since the board was read.
   */
  const dropDraft = useCallback(
    async ({ id, touched: given, made }: NonNullable<typeof draft.current>) => {
      if (given) return;
      try {
        const empty = (row: TeamTaskSummary) =>
          row.attachmentCount === made.attachmentCount &&
          row.agents.length === 0 &&
          row.labels.length === 0 &&
          DRAFT_FIELDS.every(field => row[field] === made[field]);
        const shown = tasks.allTasks.find(task => task.id === id);
        if (shown && !empty(shown)) return;
        const held = (await client.getTask({ teamId, taskId: id }))?.task;
        if (!held || !empty(held)) return;
        await client.deleteTask({ teamId, taskId: id });
      } catch {
        // Leaving the empty draft visible is better than a message about a
        // task the person never meant to make.
      }
      await tasks.refetch();
    },
    [client, tasks, teamId]
  );

  /**
   * Makes the task and opens it. The intermediate "name it first" dialog asked
   * for two of the fields the editor already has, on the way to the editor.
   */
  const startTask = useCallback(
    async (input: { title?: string; materialIds?: string[]; touched?: boolean } = {}) => {
      setBusy(true);
      setError(false);
      try {
        const materialIds = input.materialIds ?? [];
        const [firstId, ...restIds] = materialIds;
        const created = await tasks.create({
          title: input.title ?? t('teamTaskUntitled'),
          note: null,
          initialMaterialId: firstId ?? null
        });
        if (restIds.length > 0) {
          await attachTaskMaterialsInChunks({
            client,
            teamId,
            taskId: created.id,
            materialIds: restIds
          });
          await tasks.refetch();
        }
        const left = draft.current;
        draft.current = { id: created.id, touched: input.touched === true, made: created };
        setOpenTask(created);
        if (left) void dropDraft(left);
      } catch {
        setError(true);
      } finally {
        setBusy(false);
      }
    },
    [client, dropDraft, setOpenTask, t, tasks, teamId]
  );

  /** The board's quick-add: a title in, a task out, focus kept for the next. */
  const [quickTitle, setQuickTitle] = useState('');
  const quickAddInput = useRef<HTMLInputElement>(null);
  const canAdd = can('edit');
  /* Lost while the line is on screen: it stays, with what was typed, and only cannot add. */
  const couldAdd = useRef(false);
  if (canAdd) couldAdd.current = true;
  const addLost = couldAdd.current && !canAdd;
  const quickAdd = useCallback(async () => {
    const title = quickTitle.trim();
    if (!title || !canAdd) return;
    setBusy(true);
    setError(false);
    try {
      await tasks.create({ title, note: null, initialMaterialId: null });
      setQuickTitle('');
      quickAddInput.current?.focus();
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }, [canAdd, quickTitle, tasks]);

  /**
   * Closing the editor. A draft nobody gave anything to is removed rather than
   * left in the list as an empty row somebody has to tidy up later.
   */
  const closeEditor = useCallback(
    async (task: TeamTaskSummary) => {
      setOpenTask(null);
      const pending = draft.current;
      draft.current = null;
      if (pending?.id === task.id) await dropDraft(pending);
    },
    [dropDraft, setOpenTask]
  );

  /**
   * Beside the board another task is opened over the one that is open, which then closes the same
   * way: what was typed is written as it leaves, and a draft with nothing in it goes.
   */
  const openFromBoard = (task: TeamTaskSummary) => {
    const left = draft.current;
    // A window over the board closes first, and takes its draft with it.
    if (!import.meta.env.VITE_SIDE_PANEL || !left || left.id === task.id) {
      setOpenTask(task);
      return;
    }
    draft.current = null;
    setOpenTask(task);
    void dropDraft(left);
  };

  /** Pressed long after the editor that offers it is gone, so it asks for the board as it is then. */
  const reopen = useRef(openFromBoard);
  const [opening, setOpening] = useState(0);
  reopen.current = task => {
    openFromBoard(task);
    // Open again already, it is opened anew: what was held for it is read as it opens.
    setOpening(count => count + 1);
    // From another section the board cannot move the address itself: this is a trip back to it.
    const route = buildTeamRoute({ spaceId: teamId, section: 'tasks', query: { taskId: task.id } });
    const at = parseTeamRoute(currentRoute());
    if (controlled && !(at?.kind === 'space' && at.section === 'tasks')) navigateTo(route);
  };

  /**
   * A selection sent here from Files, Creatives or a landing: the task is made
   * with the asset's name and its materials already attached, then opened.
   */
  useEffect(() => {
    const materialIds = sourceMaterialIds(createFromAsset);
    if (
      !createFromAsset ||
      materialIds.length === 0 ||
      !can('edit') ||
      servedAssetRequest.current === createFromAsset
    )
      return;
    servedAssetRequest.current = createFromAsset;
    void startTask({
      title: createFromAsset.name.slice(0, 160),
      materialIds,
      touched: true
    });
    onConsumedCreateFromAsset?.();
  }, [can, createFromAsset, onConsumedCreateFromAsset, startTask, t]);

  const bulkAnchor = useRef<HTMLDivElement>(null);
  const [bulkOpen, setBulkOpen] = useState(false);
  /** The tasks a confirmed delete would take — one from a card, or the set. */
  const [confirmingDelete, setConfirmingDelete] = useState<readonly TeamTaskSummary[]>([]);
  const selected = useMemo(
    () => tasks.tasks.filter(task => selectedIds.has(task.id)),
    [selectedIds, tasks.tasks]
  );

  const taskClipboard = useTaskClipboard({
    anchor: quickAddInput,
    teamId,
    selected,
    canEdit: can('edit') && !effectiveOpenId,
    client,
    onPasted: async () => {
      await tasks.refetch();
    },
    onSettled: () => setSelectedIds(new Set())
  });

  /**
   * The same actions a card offers, applied to the whole set (024, FR-075).
   *
   * Only what is safe in bulk: a status, an assignee, a tag, and a delete that
   * is takeable back. Nothing here needs a confirmation dialog, because the
   * one destructive thing among them reports what it did and offers the undo —
   * which is the rule the rest of the workspace already follows.
   */
  /** One task's menu, from the same list the bar uses. */
  const cardActions = useCallback(
    (task: TeamTaskSummary): TaskActionHandlers => ({
      patch: patch => void updateFromBoard(task, patch),
      tag: label => {
        touched(task.id);
        const input = { teamId, taskId: task.id, labelId: label.id };
        void (
          task.labels.some(item => item.id === label.id)
            ? client.detachTaskLabel(input)
            : client.attachTaskLabel(input)
        )
          .then(next => tasks.setTaskLabels(task.id, next))
          .catch((cause: unknown) => push({ tone: 'error', text: teamErrorMessageFor(cause, t) }));
      },
      /* A link to this one task (024): a member who opens it lands on the task, and anyone else
         lands on the space and is told they are not in it. */
      copyLink: () => {
        const href = buildTeamRoute({
          spaceId: teamId,
          section: 'tasks',
          query: { taskId: task.id }
        });
        const link = `${window.location.origin}${href}`;
        void navigator.clipboard
          .writeText(link)
          .then(() => push({ tone: 'success', text: t('teamTaskLinkCopied') }))
          .catch(() => push({ tone: 'error', text: t('teamErrorUnknown') }));
      },
      // Asked the same way the bulk delete asks, for the same reason: a task
      // does not come back, so the question names what goes with it.
      remove: () => setConfirmingDelete([task])
    }),
    [client, push, t, tasks, teamId, touched, updateFromBoard]
  );

  const bulk: TaskActionHandlers = useMemo(
    () => ({
      patch: patch => {
        void (async () => {
          try {
            for (const task of selected) await updateFromBoard(task, patch);
            push({ tone: 'success', text: t('teamTaskBulkDone', { count: selected.length }) });
          } catch (cause) {
            push({ tone: 'error', text: teamErrorMessageFor(cause, t) });
          }
        })();
      },
      tag: label => {
        void (async () => {
          try {
            for (const task of selected) {
              if (task.labels.some(item => item.id === label.id)) continue;
              touched(task.id);
              const next = await client.attachTaskLabel({
                teamId,
                taskId: task.id,
                labelId: label.id
              });
              tasks.setTaskLabels(task.id, next);
            }
            push({ tone: 'success', text: t('teamTaskBulkDone', { count: selected.length }) });
          } catch (cause) {
            push({ tone: 'error', text: teamErrorMessageFor(cause, t) });
          }
        })();
      },
      /**
       * Deleting asks first, and the question names the consequence.
       *
       * Not a toast with an Undo, which is what the rest of the workspace
       * offers: a trashed file can come back because the Drive keeps it, and a
       * deleted task cannot. Recreating one from what the board still holds
       * would give back a title and lose the attachments, the tags, the
       * accounts and the progress — an undo that quietly does something else
       * is worse than no undo (021, finding R3).
       */
      remove: () => setConfirmingDelete(selected)
    }),
    [client, push, selected, t, tasks, teamId, touched, updateFromBoard]
  );

  const openId = openTask?.id;
  const removeConfirmed = useCallback(async () => {
    const removed = [...confirmingDelete];
    try {
      for (const task of removed) {
        await client.deleteTask({ teamId, taskId: task.id });
        // Beside its board the open task can be deleted from its own card.
        if (task.id !== openId) continue;
        draft.current = null;
        setOpenTask(null);
      }
      setSelectedIds(current => {
        const ids = new Set(current);
        for (const task of removed) ids.delete(task.id);
        return ids;
      });
      await tasks.refetch();
      push({ tone: 'success', text: t('teamTaskBulkDeleted', { count: removed.length }) });
    } catch (cause) {
      push({ tone: 'error', text: teamErrorMessageFor(cause, t) });
    } finally {
      setConfirmingDelete([]);
    }
  }, [client, confirmingDelete, openId, push, setOpenTask, t, tasks, teamId]);

  const bulkItems = useTaskActions({
    tasks: selected,
    canEdit: can('edit'),
    members,
    labels: labels.labels,
    handlers: bulk
  });
  const taskIds = useMemo(() => tasks.tasks.map(task => task.id), [tasks.tasks]);
  const listSelection = useCardListSelection({
    ids: taskIds,
    selected: selectedIds,
    setSelected: setSelectedIds,
    enabled: can('edit') && !effectiveOpenId && confirmingDelete.length === 0,
    anchor: quickAddInput,
    onDelete: () => setConfirmingDelete(selected)
  });
  const marquee = useCardMarqueeSelection(
    tasks.tasks,
    selectedIds,
    setSelectedIds,
    'data-task-id',
    can('edit')
  );

  const allExpanded = tasks.tasks.length > 0 && expandedIds.size >= tasks.tasks.length;
  // Nothing on the board and nothing filtering it: the empty state speaks.
  const boardEmpty = !tasks.loading && !tasks.error && tasks.tasks.length === 0 && !filtered;
  const toggleAll = () =>
    setExpandedIds(allExpanded ? new Set() : new Set(tasks.tasks.map(task => task.id)));

  const board = (
    <>
      {/* The shape of the board that is coming — cards, not rows — so the cards
          do not push the filters when they land, with the sentence still there,
          because a shimmer alone is indistinguishable from a stuck screen. */}
      <Reveal
        busy={tasks.loading && tasks.tasks.length === 0}
        placeholder={
          <LabeledSkeleton
            label="teamTasksLoadingList"
            rows={6}
            shape={view === 'list' ? 'row' : 'tile'}
            className={view === 'list' ? 'team-task-list' : 'team-task-grid'}
          />
        }
      >
        <div
          className={view === 'list' ? 'team-task-list' : 'team-task-grid'}
          data-status-filter={tasks.statusFilter}
        >
          {tasks.tasks.map(task => {
            const shared = {
              task,
              canEdit: can('edit'),
              onDuplicate:
                can('edit') && client.copyTasks
                  ? () => taskClipboard.duplicate([task.id])
                  : undefined,
              duplicating: taskClipboard.copying,
              onOpen: () => openFromBoard(task),
              onUpdate: (patch: TeamTaskPatch) => updateFromBoard(task, patch),
              members,
              labels: labels.labels,
              actions: can('edit') ? cardActions(task) : undefined,
              selected: can('edit') ? selectedIds.has(task.id) : undefined,
              onSelectedChange: can('edit')
                ? (next: boolean, modifiers?: { shiftKey: boolean }) =>
                    listSelection.select(task.id, next, modifiers?.shiftKey)
                : undefined
            };
            return view === 'list' ? (
              <TaskRow key={task.id} {...shared} />
            ) : (
              <TaskCard
                key={task.id}
                {...shared}
                showProgress={progressShown}
                expanded={expandedIds.has(task.id)}
                onExpandedChange={next =>
                  setExpandedIds(current => {
                    const ids = new Set(current);
                    if (next) ids.add(task.id);
                    else ids.delete(task.id);
                    return ids;
                  })
                }
              />
            );
          })}
        </div>
      </Reveal>
      {tasks.hasMore && (
        <Button
          type="button"
          variant="secondary"
          loading={tasks.loadingMore}
          onClick={() => void tasks.loadMore()}
        >
          {t('teamTasksLoadMore')}
        </Button>
      )}
    </>
  );
  const editor = openTask && (
    <TaskEditor
      key={`${openTask.id}:${opening}`}
      teamId={teamId}
      task={openTask}
      members={members}
      canEdit={can('edit')}
      client={client}
      labels={labels.labels}
      onClose={() => void closeEditor(openTask)}
      onEdit={() => touched(openTask.id)}
      onReopen={() => reopen.current(openTask)}
      onChanged={() => {
        touched(openTask.id);
        void tasks.refetch();
      }}
      onTagsChange={agents => {
        touched(openTask.id);
        tasks.setTaskAgents(openTask.id, agents);
        setAccountsVersion(version => version + 1);
      }}
      onLabelsChange={next => {
        touched(openTask.id);
        tasks.setTaskLabels(openTask.id, next);
        // The counts in settings follow the same tag write.
        void labels.refetch();
      }}
      onLabelCreated={() => void labels.refetch()}
      onDelete={
        can('edit')
          ? async task => {
              try {
                await client.deleteTask({ teamId, taskId: task.id });
                draft.current = null;
                setOpenTask(null);
                await tasks.refetch();
                push({ tone: 'success', text: t('teamToastTaskDeleted') });
              } catch (cause) {
                push({ tone: 'error', text: teamErrorMessageFor(cause, t) });
              }
            }
          : undefined
      }
    />
  );

  return (
    <section
      className="team-panel team-task-space"
      aria-labelledby="team-tasks-title"
      onPointerDown={marquee.onPointerDown}
    >
      <div className="team-panel-heading team-task-space-heading">
        <h2 id="team-tasks-title">{t('teamTasksTitle')}</h2>
        {/* One way to make a task, and it is the fast one (024, FR-090): type
            what it is and press Enter, and it is on the board; the next one
            can be typed straight away. The button opens the editor for a task
            with more to say. Hidden while the empty state below carries the
            same invitation — two primaries for one act is one too many. */}
        {((canAdd && !boardEmpty) || (addLost && (!boardEmpty || quickTitle !== ''))) && (
          <form
            className="team-task-quick-add"
            onSubmit={event => {
              event.preventDefault();
              void quickAdd();
            }}
          >
            <Input
              ref={quickAddInput}
              aria-label={t('teamTaskQuickAdd')}
              placeholder={t('teamTaskQuickAdd')}
              value={quickTitle}
              maxLength={160}
              onChange={event => setQuickTitle(event.target.value)}
            />
            <Button
              type={quickTitle.trim() ? 'submit' : 'button'}
              variant="primary"
              loading={busy}
              disabled={!canAdd}
              onClick={quickTitle.trim() ? undefined : () => void startTask()}
            >
              {/* One short word either way: with a name it adds, without one it
                  opens the editor to write the task out. */}
              {t('teamTaskQuickAddAction')}
            </Button>
          </form>
        )}
      </div>
      <Collapse open={addLost}>
        <PermissionState message={t('teamTaskQuickAddNoRight')} />
      </Collapse>
      <TaskFilterBar
        query={tasks.query}
        onQueryChange={tasks.setQuery}
        date={tasks.filter}
        /* A filter, a scope or a sort is one move (058): the board that was there stays
           until the one that answers is ready, and the two crossfade — it used to cut to
           the new cards in a single frame. Typing in the search is not held: letters must
           land as they are typed. */
        onDateChange={next => crossfadeLayout(() => tasks.setFilter(next), true)}
        status={tasks.statusFilter}
        onStatusChange={next => crossfadeLayout(() => tasks.setStatusFilter(next), true)}
        accounts={accounts}
        scope={scope}
        onScopeChange={next => crossfadeLayout(() => setScope(next), true)}
        assignee={tasks.assignee}
        onAssigneeChange={next => {
          trackTaskPersonFilter(next.kind);
          crossfadeLayout(() => tasks.setAssignee(next), true);
        }}
        members={members}
        myId={tasks.myId}
        view={view}
        onViewChange={next => {
          if (next !== view) trackTaskViewChanged(next);
          setView(next);
        }}
        labels={labels.labels}
        labelIds={tasks.labelIds}
        onLabelIdsChange={next => crossfadeLayout(() => tasks.setLabelIds(next), true)}
        sort={tasks.sort}
        onSortChange={next => crossfadeLayout(() => tasks.setSort(next), true)}
        /* The eye and "Unfold all" lived in the heading beside the title — an icon nobody could
           name and a button that looked like an action on the board (024). They are how the
           cards are drawn, so they sit with the order, as Linear's Display does. */
        display={
          tasks.tasks.length > 0 ? (
            <>
              <Switch
                size="sm"
                label={t('teamTasksShowScale')}
                checked={progressShown}
                onChange={setProgressShown}
              />
              {tasks.tasks.some(task => task.note) && (
                <Switch
                  size="sm"
                  label={t('teamTasksUnfoldBriefs')}
                  checked={allExpanded}
                  onChange={toggleAll}
                />
              )}
            </>
          ) : undefined
        }
        selection={
          selected.length > 0 ? (
            <SelectionBar
              className="team-board-selection-bar"
              count={selected.length}
              label={t('teamTaskSelectedCount', { count: selected.length })}
              clearLabel={t('teamTaskClearSelection', { count: selected.length })}
              onClear={() => setSelectedIds(new Set())}
              actions={
                <div ref={bulkAnchor} className="team-task-bulk">
                  {/* "All loaded" belongs to a selection that has begun (070 T069): it hung
                      alone on its own row at the right of the board, an action with no
                      selection to act on. Its word goes on a narrow bar; the name stays. */}
                  {selected.length < taskIds.length && (
                    <Button
                      size="sm"
                      color="neutral"
                      variant="ghost"
                      className="team-board-selection-act"
                      aria-label={t('teamTasksSelectLoaded')}
                      leading={
                        <ListChecks size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
                      }
                      onClick={() => setSelectedIds(new Set(taskIds))}
                    >
                      <span className="team-board-selection-act-label ui-selection-act-label">
                        {t('teamTasksSelectLoaded')}
                      </span>
                    </Button>
                  )}
                  <Button
                    size="sm"
                    color="neutral"
                    variant="outline"
                    aria-haspopup="menu"
                    aria-expanded={bulkOpen}
                    onClick={() => setBulkOpen(current => !current)}
                  >
                    {t('teamTaskBulkActions')}
                  </Button>
                  <DropdownMenu
                    open={bulkOpen}
                    onClose={() => setBulkOpen(false)}
                    anchor={bulkAnchor}
                    placement="bottom-start"
                    items={bulkItems}
                    label={t('teamTaskBulkActions')}
                  />
                </div>
              }
            />
          ) : null
        }
      />
      {error && <ErrorState className="team-inline-error" message={t('teamTaskCreateFailed')} />}
      {tasks.error && (
        <ErrorState className="team-inline-error" message={t('teamTasksLoadFailed')} />
      )}
      {/* Three distinguishable answers, not one: still loading, nothing here
          at all, or nothing matching the filter in force (FR-020). */}
      {!tasks.loading && !tasks.error && tasks.tasks.length === 0 && (
        <Empty
          title={t(filtered ? 'teamTasksEmptyFiltered' : 'teamTasksEmpty')}
          action={
            !filtered &&
            can('edit') && (
              <Button type="button" color="primary" loading={busy} onClick={() => void startTask()}>
                {t('teamTasksEmptyAction')}
              </Button>
            )
          }
        />
      )}
      {confirmingDelete.length > 0 && (
        <ConfirmDialog
          title={t(taskDeleteTitleKey(language, confirmingDelete.length), {
            count: confirmingDelete.length
          })}
          body={t('teamTaskBulkDeleteBody', { count: confirmingDelete.length })}
          confirmLabel={t('teamTaskDelete')}
          cancelLabel={t('teamCancel')}
          onCancel={() => setConfirmingDelete([])}
          onConfirm={() => void removeConfirmed()}
        />
      )}
      {import.meta.env.VITE_SIDE_PANEL ? (
        <ListBesidePanel
          section="tasks"
          item="data-task-id"
          tile={view === 'list' ? null : TASK_TILE}
          usual={520}
          panel={
            openTask && editor
              ? {
                  id: openTask.id,
                  label: t('teamTaskEditTitle'),
                  title: t('teamTaskEditTitle'),
                  onClose: () => void closeEditor(openTask),
                  content: editor
                }
              : null
          }
          onStep={id => {
            const next = tasks.tasks.find(task => task.id === id);
            if (next) openFromBoard(next);
          }}
        >
          {board}
        </ListBesidePanel>
      ) : (
        <>
          {board}
          {editor}
        </>
      )}
    </section>
  );
}
