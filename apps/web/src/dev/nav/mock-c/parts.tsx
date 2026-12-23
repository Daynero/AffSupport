import { useContext, useId, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import {
  Button,
  EmptyState,
  FormField,
  Input,
  Modal,
  Table,
  TableCell,
  TableHeader,
  TableHeaderCell,
  TableRow
} from '../../../components/ui';
import { ICON_SIZE, ICON_STROKE } from '../../../components/icons';
import type { LucideIcon } from 'lucide-react';
import { followInApp } from '../model';
import type { PlaceId, ProtoNav } from '../model';
import { Leaving } from './store';
import { count } from './text';

export { count } from './text';

export const filesWord = (value: number) => count(value, 'файл', 'файли', 'файлів');

/** One of the few grounds a picture may have; the same thing always gets the same one. */
export function toneOf(id: string): number {
  return [...id].reduce((sum, letter) => sum + letter.charCodeAt(0), 0) % 5;
}

/** A link inside the mock that a modified press still opens in the browser's own way. */
export function PlaceLink({
  nav,
  place,
  sub = null,
  className,
  onGone,
  children,
  ...rest
}: {
  nav: ProtoNav;
  place: PlaceId;
  sub?: string | null;
  className?: string;
  /** After the step is made: a pop-over closes itself here. */
  onGone?: () => void;
  children: ReactNode;
  'aria-label'?: string;
  title?: string;
}) {
  return (
    <a
      {...rest}
      className={className}
      href={nav.href(place, sub)}
      onClick={event =>
        followInApp(event, () => {
          nav.go(place, sub);
          onGone?.();
        })
      }
    >
      {children}
    </a>
  );
}

export interface ListRow {
  id: string;
  /** Where the row leads; the whole row is the target. */
  sub?: string;
  name: ReactNode;
  cells: ReadonlyArray<ReactNode>;
}

/** One list for every tool: the first cell is the row's link, the rest are ready cells. */
export function ListTable({
  nav,
  place,
  label,
  columns,
  head,
  rows
}: {
  nav: ProtoNav;
  place: PlaceId;
  label: string;
  columns: string;
  head: ReadonlyArray<string>;
  rows: ReadonlyArray<ListRow>;
}) {
  return (
    <div className="np-c-table">
      <Table columns={columns} label={label} size="md">
        <TableHeader>
          {head.map((name, index) => (
            <TableHeaderCell key={index}>{name}</TableHeaderCell>
          ))}
        </TableHeader>
        {rows.map(row => (
          <TableRow key={row.id} interactive={row.sub !== undefined} className="np-c-row">
            <TableCell>
              {row.sub === undefined ? (
                row.name
              ) : (
                <PlaceLink nav={nav} place={place} sub={row.sub} className="np-c-row-link">
                  {row.name}
                </PlaceLink>
              )}
            </TableCell>
            {row.cells.map((cell, index) => (
              <TableCell key={index}>{cell}</TableCell>
            ))}
          </TableRow>
        ))}
      </Table>
    </div>
  );
}

export function Nothing({
  icon: Icon,
  title,
  action
}: {
  icon: LucideIcon;
  title: string;
  action?: ReactNode;
}) {
  return (
    <div className="np-c-nothing">
      <EmptyState
        size="lg"
        icon={<Icon size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />}
        title={title}
        action={action}
      />
    </div>
  );
}

/** What a thing's own page says about it: names on the left, values on the right. */
export function Facts({ items }: { items: ReadonlyArray<readonly [string, ReactNode]> }) {
  return (
    <dl className="np-c-facts">
      {items.map(([name, value]) => (
        <div key={name} className="np-c-fact">
          <dt>{name}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function FormModal({
  title,
  submit,
  disabled = false,
  onClose,
  onSubmit,
  children
}: {
  title: string;
  submit: string;
  disabled?: boolean;
  onClose: () => void;
  onSubmit: () => void;
  children: ReactNode;
}) {
  const id = useId();
  // The window hangs outside its screen: it closes with the screen, so a second press makes no copy.
  const leaving = useContext(Leaving);
  return (
    <Modal
      open={!leaving}
      size="sm"
      title={title}
      onClose={onClose}
      initialFocus="input"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Скасувати
          </Button>
          <Button color="primary" type="submit" form={id}>
            {submit}
          </Button>
        </>
      }
    >
      <form
        id={id}
        className="np-fields"
        onSubmit={event => {
          event.preventDefault();
          if (leaving) return;
          if (disabled) askFor(event.currentTarget);
          else onSubmit();
        }}
      >
        {children}
      </form>
    </Modal>
  );
}

/** A press on an unfinished form answers: the field it waits for takes the focus and the error colour. */
function askFor(form: HTMLFormElement) {
  const fields = [...form.querySelectorAll('input')];
  const field = fields.find(item => !item.value.trim()) ?? fields.at(-1);
  const box = field?.closest<HTMLElement>('.ui-input');
  if (!field || !box) return;
  box.dataset.missed = 'true';
  field.addEventListener('input', () => delete box.dataset.missed, { once: true });
  field.focus();
}

/** The commonest form there is: one name. */
export function NameModal({
  title,
  label = 'Назва',
  submit,
  taken = [],
  initial = '',
  onClose,
  onSubmit
}: {
  title: string;
  label?: string;
  submit: string;
  taken?: ReadonlyArray<string>;
  initial?: string;
  onClose: () => void;
  onSubmit: (name: string) => void;
}) {
  const [name, setName] = useState(initial);
  const id = useId();
  const clean = name.trim();
  const used = taken.some(item => item.toLowerCase() === clean.toLowerCase());
  return (
    <FormModal
      title={title}
      submit={submit}
      disabled={!clean || used}
      onClose={onClose}
      onSubmit={() => onSubmit(clean)}
    >
      <FormField label={label} htmlFor={id} error={used ? 'Така назва вже є' : undefined}>
        <Input
          id={id}
          value={name}
          maxLength={60}
          onChange={event => setName(event.target.value)}
        />
      </FormField>
    </FormModal>
  );
}

/** Says for a moment that a press did its work, in the width it already had. */
export function useBriefly(): [boolean, () => void] {
  const [on, setOn] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  return [
    on,
    () => {
      window.clearTimeout(timer.current);
      setOn(true);
      timer.current = window.setTimeout(() => setOn(false), 1600);
    }
  ];
}
