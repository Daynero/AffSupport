import { Upload, type LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { cx } from './scene-kit';
import type { Story } from './showcase-story';
import type { ShowWord } from './showcase-words';

export type Words = (key: ShowWord, values?: Record<string, string | number>) => string;
export type Change = (move: (story: Story) => void) => void;

export function Track({ value, label }: { value: number; label: string }) {
  return (
    <span
      className="show-track"
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.floor(value)}
    >
      <i style={{ transform: `scaleX(${(value / 100).toFixed(4)})` }} />
    </span>
  );
}

export function Tool({
  Icon,
  label,
  danger,
  disabled,
  onClick
}: {
  Icon: LucideIcon;
  label: string;
  danger?: boolean;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      className={cx('show-i', danger && 'is-danger')}
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
    >
      <Icon aria-hidden="true" />
    </button>
  );
}

export function Action({
  Icon,
  tone,
  onClick,
  children
}: {
  Icon: LucideIcon;
  tone?: 'main' | 'danger' | 'small';
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button type="button" className={cx('show-b', tone && `is-${tone}`)} onClick={onClick}>
      <Icon aria-hidden="true" />
      <span>{children}</span>
    </button>
  );
}

export function DropZone({
  title,
  formats,
  big,
  onDrop
}: {
  title: string;
  formats: string;
  /** The caption of the drawn button; with it the zone takes the whole stage. */
  big?: string;
  onDrop: () => void;
}) {
  return (
    <button
      type="button"
      className={cx('show-drop', big && 'is-big')}
      onClick={onDrop}
      onDragOver={event => event.preventDefault()}
      onDrop={event => {
        event.preventDefault();
        onDrop();
      }}
    >
      <Upload aria-hidden="true" />
      <b>{title}</b>
      <span>{formats}</span>
      {big && <em>{big}</em>}
    </button>
  );
}
