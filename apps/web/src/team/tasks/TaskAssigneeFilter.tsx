/**
 * Narrowing the board to one person (089; first written in 018, taken out in 024).
 *
 * A field in the "Filters" panel: everyone, "Mine", each member, or the tasks nobody is on. The
 * last is not "no filter" but the pile a stand-up is held over, so it has a line of its own.
 * "Mine" is the same state as the toggle in the filter row — two faces of one choice.
 */

import { useRef, useState } from 'react';
import { UserRound } from 'lucide-react';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons';
import { DropdownMenu, type MenuEntry } from '../../components/ui/index';
import { useI18n } from '../../i18n';
import type { TeamAssigneeSummary } from '../../api/team';
import { TaskFilterField } from './TaskFilterField';
import type { TaskAssigneeFilter as AssigneeFilter } from './useTasks';

/** What a member is called on screen. */
function memberName(member: TeamAssigneeSummary, fallback: string): string {
  return member.displayName ?? fallback;
}

/** What names the choice in force — the filter bar's chip says the same thing. */
export function taskAssigneeLabel(
  members: readonly TeamAssigneeSummary[],
  value: AssigneeFilter,
  words: { mine: string; nobody: string; everyone: string; unnamed: string }
): string {
  if (value.kind === 'mine') return words.mine;
  if (value.kind === 'unassigned') return words.nobody;
  if (value.kind === 'member') {
    const member = members.find(item => item.userId === value.userId);
    return member ? memberName(member, words.unnamed) : words.everyone;
  }
  return words.everyone;
}

export function TaskAssigneeFilter({
  members,
  myId,
  value,
  onChange
}: {
  members: readonly TeamAssigneeSummary[];
  /** The signed-in person: "Mine" answers for them, so they are not listed twice. */
  myId: string | null;
  value: AssigneeFilter;
  onChange: (value: AssigneeFilter) => void;
}) {
  const { t } = useI18n();
  const root = useRef<HTMLDivElement | null>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const [open, setOpen] = useState(false);
  const active = value.kind !== 'all';
  const words = {
    mine: t('teamTasksMine'),
    nobody: t('teamTasksNobody'),
    everyone: t('teamTasksAssigneeAll'),
    unnamed: t('teamMemberUnnamed')
  };

  /** Choosing closes the list and hands focus back to the field that opened it. */
  const choose = (next: AssigneeFilter) => {
    onChange(next);
    setOpen(false);
    window.requestAnimationFrame(() => trigger.current?.focus());
  };
  const icon = <UserRound size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />;
  const items: MenuEntry[] = [
    {
      id: 'all',
      label: words.everyone,
      checked: value.kind === 'all',
      onSelect: () => choose({ kind: 'all' })
    },
    ...(myId
      ? [
          {
            id: 'mine',
            label: words.mine,
            icon,
            checked: value.kind === 'mine',
            onSelect: () => choose({ kind: 'mine' })
          }
        ]
      : []),
    ...members
      .filter(member => member.userId !== myId)
      .map(member => ({
        id: `member:${member.userId}`,
        label: memberName(member, words.unnamed),
        icon,
        checked: value.kind === 'member' && value.userId === member.userId,
        onSelect: () => choose({ kind: 'member', userId: member.userId })
      })),
    'separator',
    {
      id: 'unassigned',
      label: words.nobody,
      checked: value.kind === 'unassigned',
      onSelect: () => choose({ kind: 'unassigned' })
    }
  ];

  return (
    <TaskFilterField
      rootRef={root}
      triggerRef={trigger}
      name={t('teamTaskAssignee')}
      value={taskAssigneeLabel(members, value, words)}
      active={active}
      open={open}
      label={t('teamTaskAssignee')}
      clearLabel={t('teamTasksAssigneeClear')}
      popup="menu"
      onToggle={() => setOpen(current => !current)}
      onClear={() => choose({ kind: 'all' })}
    >
      <DropdownMenu
        open={open}
        onClose={() => {
          setOpen(false);
          trigger.current?.focus();
        }}
        anchor={root}
        placement="bottom-start"
        matchWidth
        maxHeight={420}
        items={items}
        label={t('teamTaskAssignee')}
        className="task-filter-field-menu"
      />
    </TaskFilterField>
  );
}
