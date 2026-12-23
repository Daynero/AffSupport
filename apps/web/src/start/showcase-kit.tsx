import { Upload, type LucideIcon } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import type { TranslationKey } from '../i18n';
import { cx } from './scene-kit';
import type { Story } from './showcase-story';
import type { ShowWord } from './showcase-words';

export type Words = (
  key: ShowWord | TranslationKey,
  values?: Record<string, string | number>
) => string;
/** A short answer over the stage. */
export type Say = (answer: ShowWord | TranslationKey) => void;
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
  /** `own` when the person dropped a real file of theirs. */
  onDrop: (own: boolean) => void;
}) {
  const [over, setOver] = useState(false);
  return (
    <button
      type="button"
      className={cx('show-drop', big && 'is-big', over && 'is-over')}
      onClick={() => onDrop(false)}
      onDragOver={() => setOver(true)}
      onDragLeave={() => setOver(false)}
      onDrop={() => {
        setOver(false);
        onDrop(true);
      }}
    >
      <Upload aria-hidden="true" />
      <b>{title}</b>
      <span>{formats}</span>
      {big && <em>{big}</em>}
    </button>
  );
}
