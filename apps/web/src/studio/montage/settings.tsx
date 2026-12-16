/**
 * The panels' one way to show a setting (087): its name, then its value as the thing to press.
 * The recipe and the inspector both read like a list of «name → value», and a value that has
 * choices opens a menu, one that has several fields opens a small panel.
 */

import { ChevronDown } from 'lucide-react';
import { useRef, useState, type ReactNode } from 'react';
import { ICON_STROKE } from '../../components/icons';
import { Button, DropdownMenu, Popover, type MenuItem } from '../../components/ui/index';

export function SettingRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <li className="montage-row">
      <span className="montage-row-label">{label}</span>
      {children}
    </li>
  );
}

const chevron = <ChevronDown size={16} strokeWidth={ICON_STROKE} aria-hidden="true" />;

/** A value that is a menu of choices. */
export function MenuValue({
  label,
  value,
  items
}: {
  label: string;
  value: string;
  items: MenuItem[];
}) {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  return (
    <>
      <Button
        ref={anchor}
        size="sm"
        variant="ghost"
        className="montage-row-value"
        aria-label={`${label}: ${value}`}
        aria-haspopup="menu"
        aria-expanded={open}
        trailing={chevron}
        onClick={() => setOpen(current => !current)}
      >
        {value}
      </Button>
      <DropdownMenu
        open={open}
        onClose={() => setOpen(false)}
        anchor={anchor}
        placement="bottom-start"
        label={label}
        items={items}
      />
    </>
  );
}

/** A value that opens a small panel of fields. */
export function PanelValue({
  label,
  value,
  children
}: {
  label: string;
  value: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  return (
    <>
      <Button
        ref={anchor}
        size="sm"
        variant="ghost"
        className="montage-row-value"
        aria-label={`${label}: ${value}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        trailing={chevron}
        onClick={() => setOpen(current => !current)}
      >
        {value}
      </Button>
      <Popover
        open={open}
        onClose={() => setOpen(false)}
        anchor={anchor}
        placement="bottom-start"
        label={label}
        className="montage-popfields"
      >
        {children}
      </Popover>
    </>
  );
}
