/**
 * A task as one line of the list (089).
 *
 * The board of cards is for reading briefs; the list is for a day of fifteen of them: one line
 * each — status, title, accounts and tags, files, who, when — so ten fit under the filters on a
 * laptop. Everything a card does, it does: a press opens the task, the status is one press,
 * ⌘/Ctrl and Shift select, and the "…" offers the same list. What the two share is in
 * `TaskCardParts`, not copied here.
 */

import { useRef, type KeyboardEvent, type MouseEvent } from 'react';
import type { TeamTaskLabel, TeamTaskPatch, TeamTaskSummary } from '@video-compressor/shared';
import type { TeamAssigneeSummary } from '../../api/team';
import { Card, Checkbox } from '../../components/ui/index';
import { useI18n } from '../../i18n';
import { TaskLabelChips } from '../labels/TaskLabelChip';
import { TaskAgentTagList } from './TaskAgentTags';
import {
  TaskActionsMenu,
  TaskDateStamp,
  TaskFilesCount,
  TaskPeople,
  useTaskWrites
} from './TaskCardParts';
import { TaskStatusControl } from './TaskStatusControl';
import type { TaskActionHandlers } from './useTaskActions';

/** Farther than this and the press was a drag — macOS uses about five pixels. */
const PRESS_SLOP = 6;

function isInteractiveTarget(target: EventTarget | null): boolean {
  return (
    target instanceof Element &&
    Boolean(target.closest('button, a, label, input, [role="slider"], [role="checkbox"]'))
  );
}

export function TaskRow({
  task,
  canEdit,
  onOpen,
  onDuplicate,
  duplicating = false,
  onUpdate,
  members = [],
  labels = [],
  actions,
  selected,
  onSelectedChange
}: {
  task: TeamTaskSummary;
  canEdit: boolean;
  onOpen: () => void;
  onDuplicate?: () => void;
  duplicating?: boolean;
  onUpdate: (patch: TeamTaskPatch) => Promise<TeamTaskSummary>;
  members?: readonly TeamAssigneeSummary[];
  labels?: readonly TeamTaskLabel[];
  actions?: TaskActionHandlers;
  selected?: boolean;
  onSelectedChange?: (next: boolean, modifiers?: { shiftKey: boolean }) => void;
}) {
  const { t } = useI18n();
  const { status, changeStatus, failed } = useTaskWrites(task, onUpdate, canEdit);
  // A press that travelled is a reader selecting the title, not a request to open (024).
  const pressedAt = useRef<{ x: number; y: number } | null>(null);
  const openFromClick = (event: MouseEvent<HTMLElement>) => {
    const from = pressedAt.current;
    pressedAt.current = null;
    if (isInteractiveTarget(event.target)) return;
    if (from && Math.hypot(event.clientX - from.x, event.clientY - from.y) > PRESS_SLOP) return;
    if ((event.metaKey || event.ctrlKey || event.shiftKey) && onSelectedChange) {
      event.currentTarget.ownerDocument.defaultView?.getSelection()?.removeAllRanges();
      onSelectedChange(selected !== true, { shiftKey: event.shiftKey });
      return;
    }
    const selection = event.currentTarget.ownerDocument.defaultView?.getSelection();
    if (selection && !selection.isCollapsed && selection.toString().trim().length > 0) return;
    onOpen();
  };
  const openFromKeyboard = (event: KeyboardEvent<HTMLElement>) => {
    if (isInteractiveTarget(event.target)) return;
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      onOpen();
    }
  };

  return (
    <Card
      as="article"
      interactive
      selected={selected === true}
      className="team-task-row"
      data-status={status}
      data-task-id={task.id}
      tabIndex={0}
      aria-label={t('teamTaskOpenCard', { name: task.title })}
      onPointerDown={event => {
        pressedAt.current = { x: event.clientX, y: event.clientY };
      }}
      onClick={openFromClick}
      onKeyDown={openFromKeyboard}
    >
      {onSelectedChange ? (
        <Checkbox
          className="team-task-row-select"
          checked={selected === true}
          aria-label={t('teamTaskSelectCard', { name: task.title })}
          onChange={next => onSelectedChange(next)}
        />
      ) : (
        <span className="team-task-row-select" aria-hidden="true" />
      )}
      <TaskStatusControl compact value={status} disabled={!canEdit} onChange={changeStatus} />
      <h3 className="team-task-row-title" title={task.title}>
        {task.title}
      </h3>
      <div className="team-task-row-chips">
        <TaskAgentTagList tags={task.agents} limit={2} />
        <TaskLabelChips labels={task.labels} limit={3} />
      </div>
      <span className="team-task-row-files">
        <TaskFilesCount task={task} />
      </span>
      <span className="team-task-row-people">
        <TaskPeople task={task} members={members} />
      </span>
      {failed && (
        <span className="team-task-card-error ui-color-error" role="alert">
          {t('teamTaskSaveFailed')}
        </span>
      )}
      <TaskDateStamp task={task} className="team-task-row-date" />
      <span className="team-task-row-menu-slot">
        <TaskActionsMenu
          task={task}
          canEdit={canEdit}
          members={members}
          labels={labels}
          actions={actions}
          className="team-task-row-menu"
          onDuplicate={onDuplicate}
          duplicating={duplicating}
        />
      </span>
    </Card>
  );
}
