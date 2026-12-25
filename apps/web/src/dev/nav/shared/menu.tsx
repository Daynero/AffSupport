import type { ReactNode } from 'react';
import { Check } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { followInApp } from '../model';
import { ICON_SIZE, ICON_STROKE } from '../../../components/icons';

/** One row of any popover or panel: the same look in every shell. */
export function MenuRow({
  icon: Icon,
  leading,
  label,
  hint,
  trailing,
  current = false,
  tone = 'default',
  href,
  onPress
}: {
  icon?: LucideIcon;
  leading?: ReactNode;
  label: string;
  hint?: string;
  trailing?: ReactNode;
  current?: boolean;
  tone?: 'default' | 'danger';
  href?: string;
  onPress?: () => void;
}) {
  const className = ['np-row', current && 'is-current', tone === 'danger' && 'np-row-danger']
    .filter(Boolean)
    .join(' ');
  const body = (
    <>
      {(leading || Icon) && (
        <span className="np-row-lead">
          {leading ??
            (Icon && <Icon size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />)}
        </span>
      )}
      <span className="np-row-label">{label}</span>
      {hint && <span className="np-row-hint">{hint}</span>}
      {trailing}
      {current && (
        <Check
          className="np-row-check"
          size={ICON_SIZE}
          strokeWidth={ICON_STROKE}
          aria-hidden="true"
        />
      )}
    </>
  );
  if (href) {
    return (
      <a
        className={className}
        href={href}
        aria-current={current ? 'true' : undefined}
        onClick={event => followInApp(event, () => onPress?.())}
      >
        {body}
      </a>
    );
  }
  return (
    <button
      type="button"
      className={className}
      aria-current={current ? 'true' : undefined}
      onClick={onPress}
    >
      {body}
    </button>
  );
}

/** A block of rows with a thin rule above it; the label is a micro-heading. */
export function MenuGroup({ label, children }: { label?: string; children: ReactNode }) {
  return (
    <div className="np-group" role="group" aria-label={label}>
      {label && <div className="np-group-label">{label}</div>}
      {children}
    </div>
  );
}

/** The 48 px bar of a page: [leading] title … actions. */
export function PageBar({
  title,
  leading,
  children
}: {
  title: string;
  leading?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <header className="np-pagebar">
      {leading}
      <h1 className="np-pagebar-title">{title}</h1>
      <div className="np-pagebar-actions">{children}</div>
    </header>
  );
}
