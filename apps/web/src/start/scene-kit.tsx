import type { ReactNode } from 'react';
import { useI18n, type TranslationKey } from '../i18n';
import { sceneWords, type SceneWord } from './scene-words';

export const clamp = (x: number) => Math.max(0, Math.min(1, x));

/** Slow at both ends: a flight and a pointer's path. */
export const ease = (p: number) => (p < 0.5 ? 4 * p * p * p : 1 - (-2 * p + 2) ** 3 / 2);

/** How far the story is between two of its seconds, from 0 to 1. */
export const between = (t: number, from: number, to: number) => clamp((t - from) / (to - from));

/** Class names, the falsy ones dropped. */
export const cx = (...names: Array<string | false | null | undefined>) =>
  names.filter(Boolean).join(' ');

/**
 * The words a stage shows: its own ones, and beside them any word of the product itself, so that a
 * button of a demo is called what it is called in Soty. `{n}` places are filled from `values`.
 */
export function useWords<Own extends string>(own: Record<'uk' | 'en', Record<Own, string>>) {
  const { language, t } = useI18n();
  const words: Record<string, string> = own[language];
  return (key: Own | TranslationKey, values: Record<string, string | number> = {}) =>
    words[key]?.replace(/\{(\w+)\}/gu, (_, name: string) => String(values[name] ?? '')) ??
    t(key as TranslationKey, values);
}

export const useSceneWords = () => useWords<SceneWord>(sceneWords);

export function Bar({ value }: { value: number }) {
  return (
    <span className="sc-track">
      <i style={{ transform: `scaleX(${value.toFixed(4)})` }} />
    </span>
  );
}

/** A button of the shown product. Pressing it moves the story, so it is a real button. */
export function SceneButton({
  className,
  down,
  onClick,
  label,
  children
}: {
  className?: string;
  /** The story presses it by itself at this moment. */
  down?: boolean;
  onClick: () => void;
  label?: string;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      className={cx('sc-b', className, down && 'is-down')}
      aria-label={label}
      onClick={onClick}
    >
      {children}
    </button>
  );
}
