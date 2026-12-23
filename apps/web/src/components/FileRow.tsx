import { Fragment, type ReactNode } from 'react';
import { Checkbox, Progress } from './ui/index';
import '../styles/tool-bench.lazy.css';

/** A label for a reader and the pointer, the value for the eye; `quiet` leaves the reader only. */
export interface FileFact {
  label: string;
  value: string;
  hint?: string;
  quiet?: boolean;
}

export interface FileRowProps {
  /** The colour of the edge: waiting, at work, done, failed. */
  tone: 'idle' | 'run' | 'done' | 'fail';
  name: string;
  /** The hover text of the name; its own words by default. */
  title?: string;
  badge?: ReactNode;
  /** What the file is, in one line under its name. */
  meta?: ReactNode;
  selected: boolean;
  /** Null where the row cannot be picked right now. */
  onSelected: ((checked: boolean, shiftKey: boolean) => void) | null;
  selectLabel: string;
  /** Just added: a short honey glow. */
  fresh?: boolean;
  /** What became of it, or how far it has got. */
  middle?: ReactNode;
  actions?: ReactNode;
  actionsLabel: string;
  /** What unfolds under the row, over its whole width. */
  children?: ReactNode;
}

const OWN_CLICK =
  'button, a, input, label, textarea, [role="button"], [role="checkbox"], .ui-checkbox, .file-row-below';

/**
 * One file of a queue, the same in every tool: what it is, what became of it, what can be done.
 *
 * The whole row toggles its box, except where a real control lives.
 */
export function FileRow({
  tone,
  name,
  title,
  badge,
  meta,
  selected,
  onSelected,
  selectLabel,
  fresh,
  middle,
  actions,
  actionsLabel,
  children
}: FileRowProps) {
  return (
    <article
      className={`file-row is-${tone} ${selected ? 'is-selected' : ''} ${
        fresh ? 'is-fresh' : ''
      }`.trim()}
      onMouseDown={event => {
        // Shift+click picks a range of rows; the browser would select the text between them.
        if (event.shiftKey && onSelected && !(event.target as HTMLElement).closest(OWN_CLICK))
          event.preventDefault();
      }}
      onClick={event => {
        if (!onSelected || (event.target as HTMLElement).closest(OWN_CLICK)) return;
        // Text being selected with the pointer is not a press on the row.
        if (!event.shiftKey && window.getSelection()?.toString()) return;
        onSelected(!selected, event.shiftKey);
      }}
    >
      {/* Selection happens on change, not on click: Shift+Space extends it like a shift-click. */}
      <Checkbox
        checked={selected}
        disabled={!onSelected}
        aria-label={selectLabel}
        onChange={(checked, { shiftKey }) => onSelected?.(checked, shiftKey)}
      />
      <div className="file-row-lead">
        <div className="file-row-title">
          <h3 title={title ?? name}>{name}</h3>
          {badge}
        </div>
        {meta}
      </div>
      <div className="file-row-middle">{middle}</div>
      <div className="file-row-actions" role="group" aria-label={actionsLabel}>
        {actions}
      </div>
      {children && <div className="file-row-below">{children}</div>}
    </article>
  );
}

export function FileFacts({ label, items }: { label?: string; items: readonly FileFact[] }) {
  return (
    <dl className="file-row-facts" aria-label={label}>
      {items.map(item => (
        <div
          key={item.label}
          className={item.quiet ? 'sr-only' : undefined}
          title={item.hint ?? item.label}
        >
          <dt className="sr-only">{item.label}</dt>
          <dd>{item.value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** «148 МБ → 43 МБ −71 %». Without `to` it is the size alone. */
export function FileSizes({
  from,
  to,
  percent,
  percentLabel,
  estimate
}: {
  from?: string | null;
  to?: string | null;
  /** Saved share; a negative one means the file has grown. */
  percent?: number | null;
  percentLabel?: string;
  estimate?: boolean;
}) {
  const grown = typeof percent === 'number' && percent < 0;
  return (
    <span className={`file-row-sizes ${estimate ? 'is-estimate' : ''}`.trim()}>
      {from && <span>{from}</span>}
      {to && (
        <Fragment>
          {from && <i aria-hidden="true">→</i>}
          <strong>{to}</strong>
        </Fragment>
      )}
      {typeof percent === 'number' && percent !== 0 && (
        <em className={grown ? 'is-grown' : undefined} title={percentLabel}>
          <span aria-hidden={percentLabel ? true : undefined}>
            {grown ? '+' : '−'}
            {Math.abs(percent)} %
          </span>
          {percentLabel && <span className="sr-only">{percentLabel}</span>}
        </em>
      )}
    </span>
  );
}

/** How far the file has got; `note` says what is being done to it. */
export function FileRun({
  label,
  value,
  flowing,
  note
}: {
  label: string;
  /** Undefined while there is nothing to measure. */
  value: number | undefined;
  flowing: boolean;
  note?: ReactNode;
}) {
  return (
    <div className="file-row-run">
      <div className="file-row-run-line">
        <Progress value={value} label={label} flowing={flowing} />
        {value !== undefined && <strong>{`${Math.round(value)}%`}</strong>}
      </div>
      {note && <div className="file-row-note">{note}</div>}
    </div>
  );
}

/** Why it did not work, in the person's language. */
export function FileFailure({ children }: { children: ReactNode }) {
  return (
    <p className="file-row-failure" role="alert">
      {children}
    </p>
  );
}
