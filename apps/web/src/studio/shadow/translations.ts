/**
 * Sentences that were translated once, by the language and the words themselves, so the same
 * words are never paid for again: in another project, after a reload, when a phrase is put back.
 *
 * They are kept beside the projects and never in one (store/db.ts): what is saved, exported or
 * copied is the project, and it knows nothing of them.
 */
import { privateCacheActor } from '../../team/private-cache-scope';
import { studioDatabase } from '../store/db';

const found = new Map<string, string>();
/** What storage was asked about already, found or not. */
const looked = new Set<string>();
const listeners = new Set<() => void>();
let version = 0;

const keyOf = (language: string, text: string) =>
  `${JSON.stringify([privateCacheActor(), language])}${text}`;

function changed() {
  version += 1;
  for (const listener of listeners) listener();
}

export const translationsVersion = () => version;

export function subscribeTranslations(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export const translationOf = (language: string, text: string): string | undefined =>
  found.get(keyOf(language, text));

/** Reads what storage has of these sentences. Storage that does not answer has nothing. */
export async function recallTranslations(
  language: string,
  texts: readonly string[]
): Promise<void> {
  const keys = [...new Set(texts.map(text => keyOf(language, text)))].filter(
    key => !looked.has(key) && !found.has(key)
  );
  if (!keys.length) return;
  const database = studioDatabase();
  const kept = await Promise.all(
    keys.map(key => database.get<string>('translations', key).catch(() => undefined))
  );
  let any = false;
  keys.forEach((key, at) => {
    looked.add(key);
    const text = kept[at];
    if (typeof text !== 'string' || found.has(key)) return;
    found.set(key, text);
    any = true;
  });
  if (any) changed();
}

export function keepTranslations(
  language: string,
  pairs: readonly (readonly [text: string, translated: string])[]
): void {
  const database = studioDatabase();
  for (const [text, translated] of pairs) {
    const key = keyOf(language, text);
    found.set(key, translated);
    // Not kept is not lost: the server still has the answer under the job's key.
    void database.update<string>('translations', key, () => translated).catch(() => undefined);
  }
  changed();
}

/** For tests: the memory of a page opened anew. */
export function forgetTranslations(): void {
  found.clear();
  looked.clear();
}
