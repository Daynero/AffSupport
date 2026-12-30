import type { ComponentProps } from 'react';
import type { LucideIcon } from 'lucide-react';
import { ICON } from '../components/icons';
import { Button } from '../components/ui/index';

/** One act of a board's selection bar: its word hides on a narrow bar (CSS only); the name stays. */
export function SelectionAct({
  label,
  icon: Icon,
  ...props
}: { label: string; icon: LucideIcon } & Omit<
  ComponentProps<typeof Button>,
  'children' | 'leading' | 'className' | 'aria-label'
>) {
  return (
    <Button
      size="sm"
      variant="ghost"
      className="team-board-selection-act"
      aria-label={label}
      leading={<Icon {...ICON} />}
      {...props}
    >
      <span className="team-board-selection-act-label ui-selection-act-label">{label}</span>
    </Button>
  );
}
