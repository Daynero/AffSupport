import { useState, type RefObject } from 'react';
import { ChevronDown } from 'lucide-react';
import type { TeamPoolPerson, TeamPoolView } from '@video-compressor/shared';
import { ICON_STROKE } from '../../components/icons';
import { Badge, Button, DropdownMenu } from '../../components/ui/index';
import { usePoolWords } from './usePoolWords';

/** Whoever runs the pool, and the buyer by whose name that is said: a helper has no row. */
export function poolManager(view: TeamPoolView) {
  const id = view.managerId ?? view.ownerId;
  const row =
    view.people.find(person => person.id === id) ??
    view.people.find(({ helpers }) => helpers.some(helper => helper.id === id)) ??
    view.people.find(person => person.id === view.ownerId) ??
    null;
  return { id, row, helper: row?.helpers.find(helper => helper.id === id) ?? null };
}

/** «Керує пулом»: a choice for the one who pays, a mark for everybody else. */
export function PoolManager({
  id,
  helper,
  people,
  choice,
  anchor,
  onChoose
}: {
  id: string;
  helper: { name: string | null } | null;
  people: TeamPoolPerson[];
  choice: boolean;
  anchor: RefObject<HTMLButtonElement | null>;
  onChoose: (id: string) => void;
}) {
  const { t, called } = usePoolWords();
  const [open, setOpen] = useState(false);
  const words = helper ? t('poolManagedBy', { name: called(helper.name) }) : t('poolManages');
  if (!choice)
    return (
      <Badge color="secondary" variant="soft" className="pool-badge">
        {words}
      </Badge>
    );
  return (
    <>
      <Button
        ref={anchor}
        variant="soft"
        color="secondary"
        size="xs"
        className="pool-badge is-choice"
        aria-haspopup="menu"
        aria-expanded={open}
        trailing={<ChevronDown strokeWidth={ICON_STROKE} aria-hidden="true" />}
        onClick={() => setOpen(now => !now)}
      >
        {words}
      </Button>
      <DropdownMenu
        open={open}
        onClose={() => setOpen(false)}
        anchor={anchor}
        placement="bottom-start"
        minWidth={180}
        label={t('poolManages')}
        items={people.flatMap(buyer => [
          {
            id: buyer.id,
            label: called(buyer.name),
            checked: buyer.id === id,
            onSelect: () => onChoose(buyer.id)
          },
          ...buyer.helpers.map(item => ({
            id: item.id,
            label: called(item.name),
            trailing: called(buyer.name),
            checked: item.id === id,
            onSelect: () => onChoose(item.id)
          }))
        ])}
      />
    </>
  );
}
