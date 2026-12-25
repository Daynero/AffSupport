/**
 * The Studio's own storage in this browser: one IndexedDB database with a store per kind of
 * thing. The projects live here, with what was read about their files, and so do the sound
 * peaks, which cost a whole file to make and a few kilobytes to keep.
 *
 * Storage may be missing, blocked or full (a private window, a nearly full disk). Every call
 * then rejects, and the caller decides what that means: peaks are read again next time, a
 * project says it was not saved. `replaceStudioDatabase` lets a test put a memory one in its place.
 */

export type StudioStore = 'projects' | 'peaks';

const DATABASE = 'soty-studio';
const VERSION = 1;
const STORES: readonly StudioStore[] = ['projects', 'peaks'];

export interface StudioDatabase {
  get<T>(store: StudioStore, key: string): Promise<T | undefined>;
  /** Every record whose key starts with `prefix`. */
  list<T>(store: StudioStore, prefix: string): Promise<T[]>;
  /**
   * Reads and writes one record with nothing in between: `change` is given what is stored and
   * answers what to store instead, null to take it away, or undefined to leave it as it is.
   * Resolves with `change`'s answer.
   */
  update<T>(
    store: StudioStore,
    key: string,
    change: (current: T | undefined) => T | null | undefined
  ): Promise<T | null | undefined>;
  delete(store: StudioStore, key: string): Promise<void>;
}

const answer = <T>(request: IDBRequest<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('STUDIO_STORAGE'));
  });

const finished = (transaction: IDBTransaction): Promise<void> =>
  new Promise((resolve, reject) => {
    const fail = () => reject(transaction.error ?? new Error('STUDIO_STORAGE'));
    transaction.oncomplete = () => resolve();
    transaction.onerror = fail;
    transaction.onabort = fail;
  });

class BrowserStudioDatabase implements StudioDatabase {
  #opening: Promise<IDBDatabase> | null = null;

  #open(): Promise<IDBDatabase> {
    this.#opening ??= new Promise<IDBDatabase>((resolve, reject) => {
      if (typeof indexedDB === 'undefined') return reject(new Error('STUDIO_STORAGE'));
      const request = indexedDB.open(DATABASE, VERSION);
      request.onupgradeneeded = () => {
        for (const store of STORES)
          if (!request.result.objectStoreNames.contains(store))
            request.result.createObjectStore(store);
      };
      request.onsuccess = () => {
        const database = request.result;
        // Another tab wants a newer version: let it, and open again when asked next.
        database.onversionchange = () => {
          database.close();
          this.#opening = null;
        };
        resolve(database);
      };
      request.onerror = () => reject(request.error ?? new Error('STUDIO_STORAGE'));
      request.onblocked = () => reject(new Error('STUDIO_STORAGE'));
    }).catch(error => {
      this.#opening = null;
      throw error;
    });
    return this.#opening;
  }

  async get<T>(store: StudioStore, key: string): Promise<T | undefined> {
    const database = await this.#open();
    return (await answer(database.transaction(store).objectStore(store).get(key))) as T | undefined;
  }

  async list<T>(store: StudioStore, prefix: string): Promise<T[]> {
    const database = await this.#open();
    const range = IDBKeyRange.bound(prefix, `${prefix}￿`);
    return (await answer(database.transaction(store).objectStore(store).getAll(range))) as T[];
  }

  async update<T>(
    store: StudioStore,
    key: string,
    change: (current: T | undefined) => T | null | undefined
  ): Promise<T | null | undefined> {
    const database = await this.#open();
    const transaction = database.transaction(store, 'readwrite');
    const done = finished(transaction);
    const records = transaction.objectStore(store);
    const next = change((await answer(records.get(key))) as T | undefined);
    if (next === null) records.delete(key);
    else if (next !== undefined) records.put(next, key);
    await done;
    return next;
  }

  async delete(store: StudioStore, key: string): Promise<void> {
    const database = await this.#open();
    const transaction = database.transaction(store, 'readwrite');
    const done = finished(transaction);
    transaction.objectStore(store).delete(key);
    await done;
  }
}

/** A database that lives as long as the page; for the tests. */
export class MemoryStudioDatabase implements StudioDatabase {
  readonly #records = new Map<string, unknown>();
  readonly #key = (store: StudioStore, key: string) => `${store}/${key}`;

  async get<T>(store: StudioStore, key: string): Promise<T | undefined> {
    return structuredClone(this.#records.get(this.#key(store, key))) as T | undefined;
  }

  async list<T>(store: StudioStore, prefix: string): Promise<T[]> {
    return [...this.#records]
      .filter(([key]) => key.startsWith(this.#key(store, prefix)))
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([, value]) => structuredClone(value) as T);
  }

  async update<T>(
    store: StudioStore,
    key: string,
    change: (current: T | undefined) => T | null | undefined
  ): Promise<T | null | undefined> {
    const next = change(structuredClone(this.#records.get(this.#key(store, key))) as T | undefined);
    if (next === null) this.#records.delete(this.#key(store, key));
    else if (next !== undefined) this.#records.set(this.#key(store, key), structuredClone(next));
    return next;
  }

  async delete(store: StudioStore, key: string): Promise<void> {
    this.#records.delete(this.#key(store, key));
  }
}

let database: StudioDatabase = new BrowserStudioDatabase();

export const studioDatabase = (): StudioDatabase => database;

/** Puts another database in place; answers the way back. */
export function replaceStudioDatabase(next: StudioDatabase): () => void {
  const before = database;
  database = next;
  return () => {
    database = before;
  };
}
