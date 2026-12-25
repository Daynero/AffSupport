/**
 * Whether the person reads shadow subtitles, and in what language. It is theirs and not the
 * project's: another video opens the same way, and nobody else is given it.
 */
import { useSyncExternalStore } from 'react';
import {
  isTranslationTargetLanguage,
  type TranslationTargetLanguage
} from '@video-compressor/shared';

export interface ShadowChoice {
  on: boolean;
  language: TranslationTargetLanguage;
}

const KEY = 'soty.studio.shadow';

function read(): ShadowChoice {
  try {
    const kept = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Partial<ShadowChoice> | null;
    return {
      on: kept?.on === true,
      language: isTranslationTargetLanguage(kept?.language) ? kept.language : 'uk'
    };
  } catch {
    return { on: false, language: 'uk' };
  }
}

let choice: ShadowChoice | null = null;
const listeners = new Set<() => void>();
const current = () => (choice ??= read());

export function chooseShadow(change: Partial<ShadowChoice>): void {
  choice = { ...current(), ...change };
  try {
    localStorage.setItem(KEY, JSON.stringify(choice));
  } catch {
    /* A private window: the choice lives as long as the page. */
  }
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export const useShadowChoice = (): ShadowChoice =>
  useSyncExternalStore(subscribe, current, current);

/** For tests: the choice as a page opened anew reads it. */
export function forgetShadowChoice(): void {
  choice = null;
}
