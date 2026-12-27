import { useAccountReorderItem } from './AccountReorderProvider';
import { useDeferredAccountRows } from './useDeferredAccountRows';
import type { ReactNode } from 'react';
import type { TeamAccountNameColor } from '@video-compressor/shared';
/**
 * One account and the agents inside it.
 *
 * The head row is the account: its name, and the same summary every time —
 * how many agents it holds, how many of those are free and how many are
 * running — followed by the three things you do to an account: put an agent in
 * it, rename it, delete it. The summary is the reason the head is worth its
 * height: folded, it is the only thing left, and "2 agents" alone never said
 * whether there was anywhere to start.
 *
 * The column captions are not here. They belong to the list, which prints them
 * once above every account rather than four times down the page.
 */

import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent
} from 'react';
import {
  Archive,
  MoreHorizontal,
  ArrowUp,
  ArrowDown,
  Check,
  ChevronDown,
  Pencil,
  Plus,
  Trash2,
  UserRound,
  X
} from 'lucide-react';
import {
  countTeamAccounts,
  normalizeTeamAccountName,
  parseTwoFactorSeed,
  type TeamAccountAgentSummary,
  type TeamAccountSummary,
  type TeamAgentRun,
  type TeamAgentRunMarker,
  type TeamTaskLabel,
  type TeamTaskLabelRef
} from '@video-compressor/shared';
import { Button, Chip, IconButton, DropdownMenu, ConfirmDialog } from '../../components/ui/index';
import { IconButton as MenuIconButton } from '../../components/ui/Button';
import { ICON_STROKE } from '../../components/icons';
import { useToasts } from '../../components/toast';
import { useI18n, type TranslationKey } from '../../i18n';
import { internalLink } from '../../lib/navigation';
import { teamErrorMessageFor } from '../errors';
import { copyPromised } from '../../two-factor/clipboard';
import { buildTeamRoute } from '../routes';
import { AgentEditRow, AgentRow, EditField } from './AgentRow';
import { ArchivedAccountActions } from './AccountArchiveDrawer';
import { agentCountKey, busyCountKey, freeCountKey, taskCountKey } from './plural';

const ICON = 18;
/** The disclosure plate's two glyphs, sized to sit in one 30px plate with room around them. */
const TOGGLE_ICON = 16;

/**
 * The hues an account can be known by.
 *
 * Eight of them, far enough apart to tell two accounts apart at a glance, and
 * all kept out of the three bands this screen already spends on meaning: green
 * is a free agent, amber is a running one, red is a deletion. An account
 * painted amber would have been saying "running" down its whole column.
 */
const ACCOUNT_HUES = [265, 300, 210, 330, 190, 245, 285, 225] as const;

/**
 * The colour an account is known by, down its own rows.
 *
 * Chosen by the account's id, so it is the same on every screen and every
 * member's machine without a column to store it, and unchanged when the
 * account is renamed. FNV-1a, so two ids that differ in one character do not
 * land on the same hue; saturation and lightness are the theme's job.
 */
/** The agent tags on an account's agents, each with how many carry it. */
export function countAgentsByLabel(
  agents: readonly TeamAccountAgentSummary[]
): { label: TeamTaskLabelRef; count: number }[] {
  const byId = new Map<string, { label: TeamTaskLabelRef; count: number }>();
  for (const agent of agents) {
    for (const label of agent.labels) {
      const entry = byId.get(label.id) ?? { label, count: 0 };
      entry.count += 1;
      byId.set(label.id, entry);
    }
  }
  return [...byId.values()].sort((left, right) =>
    left.label.name.localeCompare(right.label.name, undefined, {
      numeric: true,
      sensitivity: 'base'
    })
  );
}

export function teamAccountHue(accountId: string): number {
  let hash = 0x811c9dc5;
  for (const character of accountId) {
    hash ^= character.charCodeAt(0);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return ACCOUNT_HUES[hash % ACCOUNT_HUES.length];
}

function nameErrorKey(error: unknown): TranslationKey {
  if (error && typeof error === 'object' && 'code' in error) {
    const { code } = error as { code: unknown };
    if (code === 'NAME_CONFLICT') return 'teamAccountNameConflict';
    if (code === 'INVALID_INPUT') return 'teamAccountNameInvalid';
    if (code === 'PERMISSION_DENIED' || code === 'NOT_A_MEMBER') return 'teamErrorPermissionDenied';
  }
  return 'teamAccountsSaveFailed';
}

export type AgentEditing =
  | { kind: 'add' }
  | { kind: 'rename' }
  | { kind: 'edit'; agentRowId: string }
  /** A run on an agent: a new one (`runId: null`) or one by id. */
  | { kind: 'run'; agentRowId: string; runId: string | null }
  | null;

export function AccountGroup({
  teamId,
  account,
  index = 0,
  reorderEnabled = false,
  deferRows = false,
  onRowsVisible,
  onFilterTag,
  activeTag = null,
  focusedAgentId = null,
  rowFinance,
  rowLaunches,
  colorOf,
  onCycleColor,
  onArchive,
  onRestore,
  canManageArchived = false,
  canDelete = false,
  onHistory,
  /** The agents the filter left; the count in the head is of all of them. */
  visibleAgents,
  canEdit,
  collapsed,
  onCollapsedChange,
  editing,
  hold = false,
  pendingAgentIds,
  search = '',
  onDirtyChange,
  onEditingChange,
  onRename,
  onSetTwoFactor,
  onReadTwoFactorCode,
  onReadTwoFactorSeed,
  onDelete,
  onAddAgent,
  onUpdateAgent,
  onDeleteAgent,
  onMoveAgent,
  onAddRun,
  onUpdateRun,
  onDeleteRun,
  onSetRunMarker,
  onToggleLabel,
  agentLabels = [],
  onRelease
}: {
  teamId: string;
  index?: number;
  reorderEnabled?: boolean;
  deferRows?: boolean;
  onRowsVisible?: () => void;
  rowLaunches?: (agent: TeamAccountAgentSummary) => ReactNode;
  rowFinance?: (agent: TeamAccountAgentSummary) => ReactNode;
  /** A tag's count on the head keeps only that tag; pressed again, it lets go. */
  onFilterTag?: (labelId: string | null) => void;
  /** The tag the list is narrowed to, so its count says it is the one pressed. */
  activeTag?: string | null;
  /** The agent a task's chip led to, marked for a moment (070, T048). */
  focusedAgentId?: string | null;
  colorOf?: (agent: TeamAccountAgentSummary) => TeamAccountNameColor;
  onCycleColor?: (agent: TeamAccountAgentSummary) => void;
  onArchive?: (agent?: TeamAccountAgentSummary) => void;
  onRestore?: (agent?: TeamAccountAgentSummary) => void;
  canManageArchived?: boolean;
  /** Erasing for good. Archiving and restoring go with `canEdit`. */
  canDelete?: boolean;
  onHistory?: (agent: TeamAccountAgentSummary) => void;
  account: TeamAccountSummary;
  visibleAgents: TeamAccountAgentSummary[];
  canEdit: boolean;
  collapsed: boolean;
  onCollapsedChange: (collapsed: boolean) => void;
  editing: AgentEditing;
  /** Another editor was asked for while this one has unsaved typing. */
  hold?: boolean;
  /** Agents with a write in flight elsewhere (an undo); their rows wait. */
  pendingAgentIds?: ReadonlySet<string>;
  /** What is typed in the search, so the rows can mark what answered it. */
  search?: string;
  onDirtyChange?: (dirty: boolean) => void;
  onEditingChange: (editing: AgentEditing) => void;
  onRename: (name: string) => Promise<void>;
  onSetTwoFactor?: (seed: string | null) => Promise<void>;
  /** The code of this minute, for anyone in the space. */
  onReadTwoFactorCode?: () => Promise<{ code: string; expiresInMs: number }>;
  /** The key itself, for whoever may change it. */
  onReadTwoFactorSeed?: () => Promise<string | null>;
  onDelete: () => Promise<void>;
  onAddAgent: (value: { agentId: string; note: string | null; timezone?: string }) => Promise<void>;
  onUpdateAgent: (agent: TeamAccountAgentSummary, agentId: string) => Promise<void>;
  onDeleteAgent: (agent: TeamAccountAgentSummary) => Promise<void>;
  /** Opens the transfer of an agent to another social account. */
  onMoveAgent?: (agent: TeamAccountAgentSummary) => void;
  onAddRun: (agent: TeamAccountAgentSummary, note: string) => Promise<void>;
  onUpdateRun: (agent: TeamAccountAgentSummary, runId: string, note: string) => Promise<void>;
  onDeleteRun: (agent: TeamAccountAgentSummary, run: TeamAgentRun) => Promise<void>;
  /** The agent half of the space's tag dictionary (019). */
  agentLabels?: readonly TeamTaskLabel[];
  onToggleLabel: (agent: TeamAccountAgentSummary, labelId: string, next: boolean) => Promise<void>;
  onSetRunMarker: (
    agent: TeamAccountAgentSummary,
    run: TeamAgentRun,
    marker: TeamAgentRunMarker | null
  ) => Promise<void>;
  onRelease: (agent: TeamAccountAgentSummary) => Promise<void>;
}) {
  const { t, language } = useI18n();
  const reorder = useAccountReorderItem(
    { kind: 'social', id: account.id, parent: null, index, label: account.name },
    !canEdit || !reorderEnabled || Boolean(account.archivedAt)
  );
  const { push } = useToasts();
  const nameId = useId();
  // Renaming is an editor like any other, so it goes through the same
  // one-at-a-time gate as the agent rows.
  const renaming = editing?.kind === 'rename';
  const [confirming, setConfirming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [addedCount, setAddedCount] = useState(0);
  const [totpSeconds, setTotpSeconds] = useState<number | null>(null);
  const [totpDeadlineMs, setTotpDeadlineMs] = useState<number | null>(null);
  useEffect(() => {
    if (totpDeadlineMs === null) return;
    const tick = () => {
      const remainingMs = totpDeadlineMs - Date.now();
      if (remainingMs <= 0) {
        setTotpSeconds(null);
        setTotpDeadlineMs(null);
        return;
      }
      setTotpSeconds(Math.ceil(remainingMs / 1000));
    };
    tick();
    const timer = window.setInterval(tick, 250);
    const wake = () => {
      if (!document.hidden) tick();
    };
    document.addEventListener('visibilitychange', wake);
    window.addEventListener('focus', wake);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', wake);
      window.removeEventListener('focus', wake);
    };
  }, [totpDeadlineMs]);
  const [totpReading, setTotpReading] = useState(false);
  const copyTotp = () => {
    if (!onReadTwoFactorCode || totpReading) return;
    setTotpReading(true);
    // Counted from before the question, so the timer never outlives the code.
    const asked = Date.now();
    const answer = onReadTwoFactorCode();
    void copyPromised(answer.then(({ code }) => code)).then(async ok => {
      try {
        const deadline = asked + (await answer).expiresInMs;
        if (ok) {
          setTotpSeconds(Math.max(0, Math.ceil((deadline - Date.now()) / 1000)));
          setTotpDeadlineMs(deadline);
          push({ tone: 'success', text: t('teamAccountTwoFactorCopied') });
        } else push({ tone: 'error', text: t('teamAgentTwoFactorCopyFailed') });
      } catch (cause) {
        push({ tone: 'error', text: teamErrorMessageFor(cause, t) });
      } finally {
        setTotpReading(false);
      }
    });
  };
  const counts = countTeamAccounts([account]);
  /**
   * How many of the account's agents carry each agent tag (019), in the order
   * the tags read. Counted over every agent of the account, like free and
   * busy beside it — the head describes the account, not what a filter has
   * left on screen.
   */
  const labelCounts = countAgentsByLabel(
    account.archivedAt ? [] : account.agents.filter(agent => !agent.archivedAt)
  );
  const filteredOut = visibleAgents.length < counts.agents;
  /*
   * Counted over what is on screen, not over what the account owns: under a
   * search that left one agent of three, the head used to offer a link to
   * three accounts' worth of tasks — tasks of agents the filter had removed.
   */
  const taskCount =
    !filteredOut && account.taskCount !== undefined
      ? account.taskCount
      : visibleAgents.reduce(
          (total, agent) => total + (agent.accountTaskCount ?? agent.taskCount),
          0
        );
  const accountTasksHref = buildTeamRoute({
    spaceId: teamId,
    section: 'tasks',
    query: { accountId: account.id }
  });
  // Adding an agent opens the group: a row appearing inside a folded account
  // would be a row nobody can see.
  const open = !reorder.socialDragging && (!collapsed || editing?.kind === 'add');
  const deferred = useDeferredAccountRows({
    enabled: deferRows,
    initialVisible: index === 0,
    force: Boolean(editing) || reorder.activeParent === account.id,
    estimatedUnits: visibleAgents.reduce(
      (total, agent) => total + Math.max(1, (agent.runs.length + 1) / 2),
      0
    )
  });
  useEffect(() => {
    if (open && deferred.renderRows) onRowsVisible?.();
  }, [open, deferred.renderRows, onRowsVisible]);

  const confirmDelete = async () => {
    setDeleting(true);
    try {
      await onDelete();
      setConfirming(false);
      push({ tone: 'success', text: t('teamAccountsToastAccountDeleted') });
    } catch (cause) {
      push({ tone: 'error', text: teamErrorMessageFor(cause, t) });
    } finally {
      setDeleting(false);
    }
  };

  const agentsLabel = (count: number) => t(agentCountKey(language, count), { count });
  /*
   * The head says how the account stands, folded or open: how many agents, how
   * many free, how many running. A zero is left out rather than printed — "2
   * agents · 2 running" already says none are free — but with any agent at all
   * one of the two is always there, so a folded account never keeps its state
   * to itself the way "2 agents" alone used to.
   */

  /**
   * Closing an editor hands focus back to the thing that opened it — the run
   * cell, the fold toggle, the add button — rather than dropping it on the
   * page. Queued a frame, because the target renders in place of the editor.
   */
  const root = useRef<HTMLElement>(null);
  const sortableRoot = useCallback(
    (element: HTMLElement | null) => {
      root.current = element;
      reorder.ref(element);
    },
    [reorder.ref]
  );
  const archiveMenuAnchor = useRef<HTMLButtonElement>(null);
  const [archiveMenuOpen, setArchiveMenuOpen] = useState(false);
  const closeEditor = useCallback(
    (...focus: string[]) => {
      onEditingChange(null);
      // Tried in order, not as one comma-joined selector: `querySelector` on a
      // list returns the first match in *document* order, and the id button
      // comes before the run cell in a row — so the fallback always won.
      window.requestAnimationFrame(() => {
        /*
         * Only if the focus was actually dropped. The frame this waits for is
         * long enough to press something else in — a row's "…", say — and
         * putting the focus "back" then took it off the menu that had just
         * opened and closed it in the same breath.
         */
        const active = document.activeElement;
        if (active && active !== document.body && active !== document.documentElement) return;
        for (const selector of focus) {
          const target = root.current?.querySelector<HTMLElement>(selector);
          if (target) {
            target.focus();
            return;
          }
        }
      });
    },
    [onEditingChange]
  );
  const rowFocus = (agentRowId: string) => [
    `[data-agent-row-id="${agentRowId}"] .team-agent-run-add`,
    // An agent with nothing on it offers its first note in words, in the Launch column.
    `[data-agent-row-id="${agentRowId}"] .team-agent-note-add`,
    // The tag is text now, so the copy beside it is the row's first focusable.
    `[data-agent-row-id="${agentRowId}"] .team-agent-copy`
  ];
  /** Back to the pencil that opened the rename, or the fold toggle for a viewer. */
  const HEAD_FOCUS = ['.team-account-actions .team-agent-action', '.team-account-toggle'];

  /**
   * The whole strip folds the account — except when the press was the end of a
   * drag over the name. Selecting "v31" to paste it somewhere is a thing
   * people do to a heading, and it should not cost them the account's rows.
   */
  const foldFromHead = (target: EventTarget | null) => {
    if (window.getSelection()?.isCollapsed === false) return;
    /* A press on a control inside the head is that control's (070, T046): a tag's count
       filters, a count of tasks opens them — none of them folds the account too. */
    if (target instanceof Element && target.closest('button, a, input, [role="button"]')) return;
    onCollapsedChange(open);
  };

  return (
    <section
      ref={sortableRoot}
      className={`team-account${open ? '' : ' is-collapsed'}`}
      /* A group of the table's rows, named by the account (070, T041). */
      role="rowgroup"
      aria-labelledby={nameId}
      data-account-id={account.id}
      data-account-member-order={visibleAgents.map(agent => agent.id).join(',')}
      style={{ '--team-account-hue': teamAccountHue(account.id) } as CSSProperties}
    >
      {renaming ? (
        <AccountNameRow
          initialName={account.name}
          hasTwoFactor={account.hasTwoFactor}
          onReadTwoFactor={onReadTwoFactorSeed}
          canSave={canEdit}
          hold={hold}
          onDirtyChange={onDirtyChange}
          onCancel={() => closeEditor(...HEAD_FOCUS)}
          onSave={async (name, seed) => {
            await onRename(name);
            if (seed !== undefined) await onSetTwoFactor?.(seed);
            closeEditor(...HEAD_FOCUS);
          }}
        />
      ) : (
        /* The whole strip folds the account, not just the chevron: pressing
           the name is what a hand does, and a 32px triangle was the only
           thing that answered. The buttons on the right stop the press from
           reaching it. */
        /* No role and no key handler on purpose: the chevron beside it is a
           real button carrying the same action and `aria-expanded`, so this
           only widens the target for a pointer. `role="presentation"` was
           worse than nothing here — it claims there is no semantics to
           remove, which is neither true nor the point. */
        <div
          data-reorder-id={account.id}
          role="row"
          className="team-account-head"
          onKeyDownCapture={event => {
            if (
              reorderEnabled &&
              !account.archivedAt &&
              event.target instanceof Element &&
              event.target.closest('[data-reorder-keyboard]') &&
              event.altKey &&
              (event.key === 'ArrowUp' || event.key === 'ArrowDown')
            ) {
              event.preventDefault();
              reorder.move(event.key === 'ArrowUp' ? -1 : 1);
            }
          }}
          onClick={event => {
            if (reorder.suppressClick()) {
              event.preventDefault();
              return;
            }
            foldFromHead(event.target);
          }}
        >
          <span hidden ref={reorder.handleRef} />
          <div className="team-account-title" role="rowheader" aria-colspan={3}>
            {/* The account's disclosure (070, T044) and its mark, as one plate: a real button
                with `aria-expanded`, reached by Tab and pressed with Enter or Space. The chevron
                and the account's icon were two plates of different sizes and colours side by side,
                read as two buttons, and the chevron's hover plate sat on the account's rail (owner,
                beta 25.11). The icon still tells the social account from the ad accounts under
                it; a press elsewhere on the head folds too, for a pointer. */}
            <IconButton
              size="sm"
              className="team-account-toggle"
              aria-expanded={open}
              label={t(open ? 'teamAccountCollapse' : 'teamAccountExpand', {
                name: account.name
              })}
              title=""
              onClick={() => onCollapsedChange(open)}
            >
              <ChevronDown
                className="team-account-toggle-chevron"
                size={TOGGLE_ICON}
                strokeWidth={ICON_STROKE}
                aria-hidden="true"
              />
              <UserRound
                className="team-account-mark"
                size={TOGGLE_ICON}
                strokeWidth={ICON_STROKE}
                aria-hidden="true"
              />
            </IconButton>
            <h3 className="team-account-name" id={nameId} title={account.name}>
              {account.name}
            </h3>
            <span className="team-account-meta">
              {account.archivedAt && <span>{t('accountsArchived')}</span>}
              {counts.agents === 0 ? (
                <span>
                  {t(account.agents.length ? 'accountsNoActiveAgents' : 'teamAccountAgentsNone')}
                </span>
              ) : (
                <>
                  {/* Under a filter the head says how many of the agents are on
                      screen, so "3 agents" above two rows is not a puzzle. */}
                  <span className={filteredOut ? 'team-account-meta-shown' : undefined}>
                    {filteredOut
                      ? t('teamAccountAgentsShown', {
                          shown: visibleAgents.length,
                          count: counts.agents
                        })
                      : agentsLabel(counts.agents)}
                  </span>
                  {/* Free and busy as two quiet marks — a dot in the state's colour and the
                      number (owner, beta 25.11: "not sort buttons, just a circle and a
                      number, laconic"). The word stays in the hint and for a screen reader;
                      filtering by occupancy is the toolbar's job. */}
                  {counts.free > 0 && (
                    <OccupancyCount
                      state="free"
                      count={counts.free}
                      label={t(freeCountKey(language, counts.free), { count: counts.free })}
                    />
                  )}
                  {counts.busy > 0 && (
                    <OccupancyCount
                      state="busy"
                      count={counts.busy}
                      label={t(busyCountKey(language, counts.busy), { count: counts.busy })}
                    />
                  )}
                  {/* How the account's agents are split between the tags on
                      them (019): the same chips the rows carry, each with the
                      number of agents under it, so a batch can be counted
                      without opening the account. */}
                  {labelCounts.map(({ label, count }) =>
                    onFilterTag ? (
                      <Chip
                        key={label.id}
                        size="xs"
                        variant="soft"
                        selected={activeTag === label.id}
                        className="team-task-label-chip is-count team-account-tag-count"
                        data-color={label.color}
                        leading={<span className="team-task-label-chip-dot" />}
                        title={t('teamAccountAgentsByTag', { tag: label.name, count })}
                        aria-label={t('teamAccountsFilterByTag', { tag: label.name })}
                        onSelect={() => onFilterTag(activeTag === label.id ? null : label.id)}
                      >
                        <span className="team-task-label-chip-name">{label.name}</span>
                        <b>{count}</b>
                      </Chip>
                    ) : (
                      <span
                        key={label.id}
                        className="team-task-label-chip is-count"
                        data-color={label.color}
                        title={t('teamAccountAgentsByTag', { tag: label.name, count })}
                      >
                        <span className="team-task-label-chip-dot" aria-hidden="true" />
                        <span className="team-task-label-chip-name">{label.name}</span>
                        <b>{count}</b>
                      </span>
                    )
                  )}
                </>
              )}
              {taskCount > 0 && (
                <a
                  className="team-account-tasks-link"
                  href={accountTasksHref}
                  title={t('teamAccountTasksLinkTitle')}
                  onClick={event => {
                    event.stopPropagation();
                    internalLink(event, accountTasksHref);
                  }}
                >
                  {t(taskCountKey(language, taskCount), { count: taskCount })}
                </a>
              )}
            </span>
          </div>
          {/* Nothing here folds the account: each of these is its own action,
              and the press stops before it reaches the strip. */}
          <div
            className="team-account-actions"
            role="cell"
            aria-colindex={4}
            onClick={event => event.stopPropagation()}
          >
            {account.hasTwoFactor && onReadTwoFactorCode && (
              <Button
                loading={totpReading}
                size="sm"
                variant="outline"
                color={totpSeconds !== null ? 'success' : 'secondary'}
                className={`team-account-two-factor${totpSeconds !== null ? ' is-active' : ''}${totpSeconds !== null && totpSeconds <= 5 ? ' is-urgent' : ''}`}
                aria-label={
                  totpSeconds === null
                    ? `${t('teamAccountTwoFactor')} ${account.name}`
                    : t('teamAccountTwoFactorCopiedFor', {
                        account: account.name,
                        seconds: totpSeconds
                      })
                }
                title={t('teamAccountTwoFactorCopy')}
                onClick={copyTotp}
              >
                {totpSeconds === null ? (
                  t('teamAccountTwoFactor')
                ) : (
                  <span
                    key={totpSeconds}
                    className={`team-account-two-factor-timer${totpSeconds <= 5 ? ' is-pulsing' : ''}`}
                  >
                    {t('teamAccountTwoFactorCountdown', { seconds: totpSeconds })}
                  </span>
                )}
              </Button>
            )}
            {account.archivedAt && canManageArchived && (
              <ArchivedAccountActions
                row={{
                  id: account.id,
                  entityKind: 'social',
                  name: account.name,
                  archivedAt: account.archivedAt,
                  parentArchived: false,
                  canRestore: Boolean(onRestore)
                }}
                busy={deleting}
                onRestore={() => onRestore?.()}
                onDelete={canDelete ? () => setConfirming(true) : undefined}
              />
            )}
            {canEdit && (
              <>
                <Button
                  size="sm"
                  variant="outline"
                  color="secondary"
                  className="team-account-add-agent"
                  aria-label={t('teamAgentAdd')}
                  leading={<Plus size={ICON} strokeWidth={ICON_STROKE} />}
                  onClick={() => onEditingChange({ kind: 'add' })}
                >
                  <span className="team-account-add-agent-label">{t('teamAgentAddShort')}</span>
                </Button>
                {/* One primary on the head — putting an agent in — and the rest behind
                    "…" (024 US14, 070 T041): renaming and deleting sat as a pencil and a
                    bin on every head, louder than the account's own name. */}
                <MenuIconButton
                  ref={archiveMenuAnchor}
                  label={`${t('teamAgentMore')} ${account.name}`}
                  aria-expanded={archiveMenuOpen}
                  aria-haspopup="menu"
                  className="team-account-menu-trigger"
                  data-reorder-keyboard={reorderEnabled && !account.archivedAt ? 'true' : undefined}
                  aria-keyshortcuts={
                    reorderEnabled && !account.archivedAt ? 'Alt+ArrowUp Alt+ArrowDown' : undefined
                  }
                  onClick={() => setArchiveMenuOpen(value => !value)}
                >
                  <MoreHorizontal size={ICON} strokeWidth={ICON_STROKE} />
                </MenuIconButton>
                <DropdownMenu
                  open={archiveMenuOpen}
                  onClose={() => setArchiveMenuOpen(false)}
                  anchor={archiveMenuAnchor}
                  label={`${t('teamAgentMore')} ${account.name}`}
                  items={[
                    {
                      id: 'rename',
                      label: t('teamAccountRename'),
                      ariaLabel: `${t('teamAccountRename')}: ${account.name}`,
                      icon: <Pencil size={ICON} strokeWidth={ICON_STROKE} />,
                      onSelect: () => onEditingChange({ kind: 'rename' })
                    },
                    ...(reorder.canMove(-1)
                      ? [
                          {
                            id: 'order-up',
                            label: t('accountsMoveUp'),
                            icon: <ArrowUp size={ICON} strokeWidth={ICON_STROKE} />,
                            onSelect: () => reorder.move(-1)
                          }
                        ]
                      : []),
                    ...(reorder.canMove(1)
                      ? [
                          {
                            id: 'order-down',
                            label: t('accountsMoveDown'),
                            icon: <ArrowDown size={ICON} strokeWidth={ICON_STROKE} />,
                            onSelect: () => reorder.move(1)
                          }
                        ]
                      : []),
                    ...(onArchive
                      ? [
                          {
                            id: 'archive',
                            label: t('accountsArchiveAction', { name: account.name }),
                            icon: <Archive size={ICON} strokeWidth={ICON_STROKE} />,
                            onSelect: () => {
                              setArchiveMenuOpen(false);
                              onArchive();
                            }
                          }
                        ]
                      : []),
                    ...(canDelete
                      ? [
                          'separator' as const,
                          {
                            id: 'delete',
                            label: t('teamAccountDelete'),
                            ariaLabel: `${t('teamAccountDelete')}: ${account.name}`,
                            icon: <Trash2 size={ICON} strokeWidth={ICON_STROKE} />,
                            destructive: true,
                            onSelect: () => setConfirming(true)
                          }
                        ]
                      : [])
                  ]}
                />
              </>
            )}
          </div>
        </div>
      )}

      {open && (
        <div
          ref={deferred.ref}
          className={deferred.renderRows ? 'team-account-body' : 'team-account-body is-deferred'}
          style={deferred.renderRows ? undefined : deferred.placeholderStyle}
          data-account-rows-deferred={deferred.renderRows ? undefined : 'true'}
        >
          {deferred.renderRows && (
            <>
              {(visibleAgents.length > 0 || editing?.kind === 'add') && (
                <div className="team-account-agents" role="presentation">
                  {visibleAgents.map(agent =>
                    editing?.kind === 'edit' && editing.agentRowId === agent.id ? (
                      <AgentEditRow
                        key={agent.id}
                        agent={agent}
                        hold={hold}
                        onDirtyChange={onDirtyChange}
                        onCancel={() => closeEditor(...rowFocus(agent.id))}
                        onSave={async value => {
                          await onUpdateAgent(agent, value.agentId);
                          closeEditor(...rowFocus(agent.id));
                        }}
                      />
                    ) : (
                      <AgentRow
                        key={agent.id}
                        agent={agent}
                        index={visibleAgents.findIndex(item => item.id === agent.id)}
                        focused={agent.id === focusedAgentId}
                        reorderEnabled={reorderEnabled}
                        finance={rowFinance?.(agent)}
                        onHistory={onHistory ? () => onHistory(agent) : undefined}
                        linkedLaunches={rowLaunches?.(agent)}
                        nameColor={colorOf?.(agent) ?? 0}
                        onCycleColor={onCycleColor ? () => onCycleColor(agent) : undefined}
                        onArchive={
                          onArchive && !agent.archivedAt ? () => onArchive(agent) : undefined
                        }
                        accountName={account.name}
                        canEdit={canEdit && !agent.archivedAt}
                        canManageArchived={canManageArchived}
                        canDelete={canDelete}
                        parentArchived={Boolean(account.archivedAt)}
                        onRestore={onRestore ? () => onRestore(agent) : undefined}
                        pending={pendingAgentIds?.has(agent.id) ?? false}
                        search={search}
                        tasksHref={buildTeamRoute({
                          spaceId: teamId,
                          section: 'tasks',
                          query: { agentId: agent.id }
                        })}
                        runEditing={
                          editing?.kind === 'run' && editing.agentRowId === agent.id
                            ? { runId: editing.runId }
                            : null
                        }
                        hold={hold && editing?.kind === 'run' && editing.agentRowId === agent.id}
                        onDirtyChange={onDirtyChange}
                        onRunEditingChange={state =>
                          state
                            ? onEditingChange({
                                kind: 'run',
                                agentRowId: agent.id,
                                runId: state.runId
                              })
                            : closeEditor(...rowFocus(agent.id))
                        }
                        onEdit={() => onEditingChange({ kind: 'edit', agentRowId: agent.id })}
                        onAddRun={note => onAddRun(agent, note)}
                        onUpdateRun={(runId, note) => onUpdateRun(agent, runId, note)}
                        onDeleteRun={run => onDeleteRun(agent, run)}
                        onSetRunMarker={(run, marker) => onSetRunMarker(agent, run, marker)}
                        agentLabels={agentLabels}
                        onToggleLabel={(labelId, next) => onToggleLabel(agent, labelId, next)}
                        onRelease={() => onRelease(agent)}
                        onMove={onMoveAgent ? () => onMoveAgent(agent) : undefined}
                        onDelete={() => onDeleteAgent(agent)}
                      />
                    )
                  )}
                  {/* Last, so a saved agent lands above the editor and the editor
                  stays where the caret is. Saving keeps it open, emptied, for
                  the next one — agents are put in several at a time, and
                  Escape is the way to stop. The toast is the receipt. */}
                  {editing?.kind === 'add' && (
                    <AgentEditRow
                      key={`add:${addedCount}`}
                      hold={hold}
                      onDirtyChange={onDirtyChange}
                      onCancel={() => closeEditor('.team-account-add-agent')}
                      onSave={async value => {
                        await onAddAgent(value);
                        setAddedCount(count => count + 1);
                      }}
                    />
                  )}
                </div>
              )}
              {visibleAgents.length === 0 && editing?.kind !== 'add' && (
                <div className="team-account-agents-empty" role="row">
                  <span role="cell" aria-colspan={3}>
                    {counts.agents > 0
                      ? t('teamAccountAgentsAllHidden')
                      : canEdit
                        ? t('teamAccountAgentsEmptyHint')
                        : t('teamAccountAgentsNone')}
                  </span>
                </div>
              )}
            </>
          )}
        </div>
      )}

      {confirming && canDelete && (
        <ConfirmDialog
          title={t('teamAccountDeleteTitle', { name: account.name })}
          body={t('accountsDeleteSocialWarning')}
          confirmLabel={t('teamAccountDeleteConfirm')}
          cancelLabel={t('teamCancel')}
          holdHint={t('accountsDeleteHoldHint')}
          initialFocus="cancel"
          busy={deleting}
          onCancel={() => setConfirming(false)}
          alternative={
            onArchive && !account.archivedAt
              ? {
                  label: t('accountsArchive'),
                  onSelect: () => {
                    setConfirming(false);
                    onArchive();
                  }
                }
              : undefined
          }
          onConfirm={() => void confirmDelete()}
        />
      )}
    </section>
  );
}

/** The head row as an editor: naming a new account, or renaming one.
 *
 * A new account is named in two steps: Enter (or ✓) on the name offers the
 * optional 2FA key, and Enter there creates it — an empty key included. */
export function AccountNameRow({
  canSave = true,
  initialName = '',
  hasTwoFactor = false,
  onReadTwoFactor,
  hold = false,
  onDirtyChange,
  onSave,
  onCancel
}: {
  canSave?: boolean;
  initialName?: string;
  hasTwoFactor?: boolean;
  /** Reads the key being changed; it is asked for only when this row opens. */
  onReadTwoFactor?: () => Promise<string | null>;
  hold?: boolean;
  onDirtyChange?: (dirty: boolean) => void;
  /** `seed` is left out when the key was not changed. */
  onSave: (name: string, seed?: string | null) => Promise<void>;
  onCancel: () => void;
}) {
  const { t } = useI18n();
  const [name, setName] = useState(initialName);
  const [error, setError] = useState<TranslationKey | null>(null);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const [seed, setSeed] = useState('');
  const [savedSeed, setSavedSeed] = useState('');
  /** Until the stored key is here, its field stays shut: an empty one would read as "no key". */
  const [seedKnown, setSeedKnown] = useState(!hasTwoFactor);
  const [seedError, setSeedError] = useState<TranslationKey | null>(null);
  const field = useRef<HTMLInputElement>(null);
  const seedField = useRef<HTMLInputElement>(null);
  const creating = !initialName;
  const [seedOffered, setSeedOffered] = useState(!creating);
  const showSeed = !creating || seedOffered;

  useEffect(() => {
    field.current?.focus({ preventScroll: true });
    field.current?.scrollIntoView?.({ block: 'center', inline: 'nearest' });
    field.current?.select();
  }, []);

  const readKey = useRef(onReadTwoFactor);
  readKey.current = onReadTwoFactor;
  useEffect(() => {
    if (seedKnown || !canSave) return;
    let shown = true;
    readKey.current?.().then(
      stored => {
        if (!shown) return;
        setSeed(stored ?? '');
        setSavedSeed(stored ?? '');
        setSeedKnown(true);
      },
      cause => {
        if (!shown) return;
        const key = nameErrorKey(cause);
        setSeedError(key === 'teamErrorPermissionDenied' ? key : 'teamErrorUnknown');
      }
    );
    return () => {
      shown = false;
    };
  }, [canSave, seedKnown]);

  useEffect(() => {
    if (creating && seedOffered) {
      seedField.current?.focus({ preventScroll: true });
      seedField.current?.scrollIntoView?.({ block: 'center', inline: 'nearest' });
    }
  }, [creating, seedOffered]);

  useEffect(() => {
    if (hold) field.current?.focus();
  }, [hold]);

  const dirty = name !== initialName || seed !== savedSeed;
  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);
  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);

  const submit = async () => {
    if (savingRef.current || !canSave) return;
    const clean = normalizeTeamAccountName(name);
    if (!clean) {
      setError('teamAccountNameInvalid');
      return;
    }
    if (!showSeed) {
      setSeedOffered(true);
      return;
    }
    const value = seed.trim();
    const parsed = value ? parseTwoFactorSeed(value) : null;
    if (value && !parsed?.ok) {
      setSeedError(
        parsed?.error === 'EMPTY' ? 'teamAgentTwoFactorRequired' : 'teamAgentTwoFactorInvalid'
      );
      return;
    }
    savingRef.current = true;
    setSaving(true);
    try {
      if (seed === savedSeed) await onSave(clean);
      else await onSave(clean, parsed?.ok ? parsed.secret : null);
      if (initialName) {
        setSeed(parsed?.ok ? parsed.secret : '');
        setSavedSeed(parsed?.ok ? parsed.secret : '');
        setSeedError(null);
      }
    } catch (cause) {
      setError(nameErrorKey(cause));
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      void submit();
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      onCancel();
    }
  };

  return (
    <div className="team-account-head is-editing" role="row">
      <div className="team-account-edit-fields" role="cell" aria-colspan={3}>
        <EditField
          inputRef={field}
          className="team-account-edit-name"
          value={name}
          label={t('teamAccountNamePlaceholder')}
          onChange={value => {
            setName(value);
            setError(null);
          }}
          onKeyDown={onKeyDown}
        />
        {showSeed && (
          <EditField
            inputRef={seedField}
            className="team-account-edit-two-factor"
            value={seed}
            label={t('teamAccountTwoFactorPlaceholder')}
            disabled={!seedKnown}
            onChange={value => {
              setSeed(value);
              setSeedError(null);
            }}
            onKeyDown={onKeyDown}
          />
        )}
        {(error || !canSave) && (
          <span className="team-accounts-edit-error" role="alert">
            {t(!canSave ? 'teamErrorPermissionDenied' : error!)}
          </span>
        )}
        {seedError && (
          <span className="team-accounts-edit-error" role="alert">
            {t(seedError)}
          </span>
        )}
        {!error && hold && (
          <span className="team-accounts-edit-hint" role="status">
            {t('teamAccountsFinishEditing')}
          </span>
        )}
      </div>
      <div className="team-account-actions">
        <IconButton
          title=""
          label={t('teamAccountsSave')}
          className="team-agent-action is-confirm"
          disabled={saving || !canSave}
          onClick={() => void submit()}
        >
          <Check size={ICON} strokeWidth={ICON_STROKE} aria-hidden="true" />
        </IconButton>
        <IconButton
          title=""
          label={t('teamCancel')}
          className="team-agent-action is-reject"
          onClick={onCancel}
        >
          <X size={ICON} strokeWidth={ICON_STROKE} aria-hidden="true" />
        </IconButton>
      </div>
    </div>
  );
}

/**
 * A count that is also the way to what it counts (070, T046): the same words
 * as before, pressable where the list can be narrowed, plain text where not.
 */
function OccupancyCount({
  state,
  count,
  label
}: {
  state: 'free' | 'busy';
  count: number;
  label: string;
}) {
  return (
    <span className={`team-account-meta-${state} team-account-occupancy is-${state}`} title={label}>
      <span className="team-account-occupancy-dot" aria-hidden="true" />
      <span aria-hidden="true">{count}</span>
      <span className="visually-hidden">{label}</span>
    </span>
  );
}
