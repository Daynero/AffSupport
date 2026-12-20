/**
 * What a task's card and its row in the list say in the same way (089).
 *
 * The board draws a task twice — a card, and a row of the list — and the two used to be one
 * component's business. Anything they both do (a status written at once, the menu, who made it
 * and who has it, the day, the files) lives here, so the two views cannot drift apart: a menu
 * that offers one thing on a card and another in a row is how a person stops trusting both.
 */

import { useEffect, useRef, useState } from 'react';
import { ArrowRight, CopyPlus, MoreHorizontal, Paperclip, UserRound } from 'lucide-react';
import { teamTaskDate } from '@video-compressor/shared';
import type {
  TeamTaskLabel,
  TeamTaskPatch,
  TeamTaskStatus,
  TeamTaskSummary
} from '@video-compressor/shared';
import type { TeamAssigneeSummary } from '../../api/team';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons';
import { DropdownMenu, IconButton, type MenuEntry } from '../../components/ui/index';
import { useI18n } from '../../i18n';
import { TaskAttachmentsPeek } from './TaskAttachmentsPeek';
import { formatTaskDate } from './TaskDateField';
import { useCoalescedWrite } from './useCoalescedWrite';
import { useTaskActions, type TaskActionHandlers } from './useTaskActions';

/**
 * A task's status and progress, written as they change.
 *
 * A change made while a write is out is sent right after it — never dropped — and a failure
 * shows the task as the server has it. The card and the row hold the same copy of this.
 */
export function useTaskWrites(
  task: TeamTaskSummary,
  onUpdate: (patch: TeamTaskPatch) => Promise<TeamTaskSummary>,
  canEdit: boolean
) {
  const [status, setStatus] = useState<TeamTaskStatus>(task.status);
  const [progressValue, setProgressValue] = useState(task.progressValue);
  const [failed, setFailed] = useState(false);
  const latestTask = useRef(task);
  latestTask.current = task;
  const writer = useCoalescedWrite<TeamTaskPatch>({
    write: async patch => {
      setFailed(false);
      await onUpdate(patch);
    },
    merge: (held, next) => ({ ...held, ...next }),
    onError: () => {
      setStatus(latestTask.current.status);
      setProgressValue(latestTask.current.progressValue);
      setFailed(true);
    }
  });
  useEffect(() => {
    setStatus(task.status);
  }, [task.status]);
  // The progress marker is manual: it follows a genuine change to its own value
  // (or a different task), never a status flip or any other edit. Re-syncing on
  // every updatedAt let a status change snap the marker back to the stored value.
  useEffect(() => {
    // While a write is out the knob shows what was chosen, not the reply to an earlier one.
    if (!writer.savingRef.current) setProgressValue(task.progressValue);
    // The reply to the last write arrives as a new progressValue and syncs then.
  }, [task.id, task.progressValue, writer.savingRef]);
  return {
    status,
    changeStatus: (next: TeamTaskStatus) => {
      if (next === status || !canEdit) return;
      setStatus(next);
      writer.send({ status: next });
    },
    progressValue,
    setProgressValue,
    commitProgress: (next: number) => {
      if (canEdit) writer.send({ progressValue: next });
    },
    failed
  };
}

/** The name of whoever made the task, when it is somebody other than who has it. */
export function taskAuthorName(
  task: TeamTaskSummary,
  members: readonly TeamAssigneeSummary[]
): string | null {
  if (!task.createdBy || task.createdBy === task.assigneeId) return null;
  return members.find(member => member.userId === task.createdBy)?.displayName ?? null;
}

/**
 * «Author → assignee», or the assignee alone (089). The arrow is a glyph, not a character of
 * the text, and the word for the role stays for a reader who cannot see the icon.
 */
export function TaskPeople({
  task,
  members,
  className = 'team-task-assignee'
}: {
  task: TeamTaskSummary;
  members: readonly TeamAssigneeSummary[];
  className?: string;
}) {
  const { t } = useI18n();
  if (!task.assigneeLabelSnapshot) return null;
  const author = taskAuthorName(task, members);
  return (
    /* A person's name beside a person icon needs no hint saying "assignee" (058); the
       word stays for a reader who cannot see the icon. */
    <span className={className}>
      {author && (
        <>
          <span className="team-task-author">{author}</span>
          <ArrowRight
            className="team-task-people-arrow"
            size={14}
            strokeWidth={ICON_STROKE}
            aria-hidden="true"
          />
        </>
      )}
      <UserRound size={14} strokeWidth={ICON_STROKE} aria-hidden="true" />
      <span className="visually-hidden">{t('teamTaskAssignee')}: </span>
      <span className="team-task-people-assignee">{task.assigneeLabelSnapshot}</span>
    </span>
  );
}

/** The day the task is for — its own date once someone sets one, the day it was made until then. */
export function TaskDateStamp({
  task,
  className = 'team-task-card-date'
}: {
  task: TeamTaskSummary;
  className?: string;
}) {
  const { t, language } = useI18n();
  const dateValue = teamTaskDate(task);
  const createdOn = teamTaskDate({ dateOn: null, createdAt: task.createdAt });
  return (
    <time
      className={className}
      dateTime={dateValue}
      title={
        task.dateOn
          ? `${t('teamTaskDateOn', { date: formatTaskDate(language, dateValue, true) })}\n${t('teamTaskCreatedAt', { date: formatTaskDate(language, createdOn, true) })}`
          : t('teamTaskCreatedAt', { date: formatTaskDate(language, createdOn, true) })
      }
    >
      {formatTaskDate(language, dateValue)}
    </time>
  );
}

/** How many files the task holds, with the peek at them; nothing for none. */
export function TaskFilesCount({ task }: { task: TeamTaskSummary }) {
  const { t } = useI18n();
  // A zero is not information here.
  if (task.attachmentCount <= 0) return null;
  return (
    <TaskAttachmentsPeek
      teamId={task.teamId}
      taskId={task.id}
      count={task.attachmentCount}
      trigger={
        <span
          className="team-task-card-attachments"
          tabIndex={0}
          aria-label={t('teamTaskAttachmentsCount', { count: task.attachmentCount })}
        >
          <Paperclip size={14} strokeWidth={ICON_STROKE} aria-hidden="true" />
          {task.attachmentCount}
        </span>
      }
    />
  );
}

/**
 * The "…" of a task and the menu it opens: the same list on a card and in a row (024).
 * A row has no room for a separate duplicate button, so it offers the action in the menu.
 */
export function TaskActionsMenu({
  task,
  canEdit,
  members,
  labels,
  actions,
  className,
  onDuplicate,
  duplicating = false
}: {
  task: TeamTaskSummary;
  canEdit: boolean;
  members: readonly TeamAssigneeSummary[];
  labels: readonly TeamTaskLabel[];
  actions?: TaskActionHandlers;
  className: string;
  onDuplicate?: () => void;
  duplicating?: boolean;
}) {
  const { t } = useI18n();
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const listed = useTaskActions({
    tasks: [task],
    canEdit,
    members,
    labels,
    handlers: actions ?? { patch: () => undefined }
  });
  const items: MenuEntry[] =
    onDuplicate && canEdit
      ? [
          {
            id: 'duplicate',
            label: t('teamTaskDuplicate'),
            disabled: duplicating,
            icon: <CopyPlus size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />,
            onSelect: onDuplicate
          },
          ...(listed.length > 0 ? (['separator', ...listed] as MenuEntry[]) : [])
        ]
      : listed;
  if (!actions || items.length === 0) return null;
  const name = t('teamTaskCardActions', { name: task.title });
  return (
    <>
      <IconButton
        title=""
        ref={anchor}
        size="xs"
        variant="ghost"
        color="neutral"
        className={className}
        label={name}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={event => {
          event.stopPropagation();
          setOpen(current => !current);
        }}
      >
        <MoreHorizontal size={16} strokeWidth={ICON_STROKE} aria-hidden="true" />
      </IconButton>
      <DropdownMenu
        open={open}
        onClose={() => setOpen(false)}
        anchor={anchor}
        /* Beside the "…", so the whole menu shows when the window is tall enough. */
        placement="start-top"
        selection="single"
        items={items}
        label={name}
      />
    </>
  );
}
