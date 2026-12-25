/**
 * Whole copies of the files a montage plays, kept by the page while it is open. A player that
 * streams asks the space for each next stretch of a file and waits half a second for the answer:
 * at a joint, at a seek, in the middle of a clip. From a copy it plays and seeks at once.
 *
 * A file is read in parts, so reading can stop (the video plays and needs the line) and go on
 * later from where it stood.
 */

/** All the copies together; past this, what will be needed last is let go. */
export const COPIES_MAX_BYTES = 256 * 1024 * 1024;
/** The browser keeps six connections to a host, and the players need theirs. */
export const COPIES_AT_ONCE = 2;
const PART_BYTES = 8 * 1024 * 1024;

export type PartRead =
  /** The bytes from where it was asked, and the length of the whole file. */
  { state: 'part'; blob: Blob; total: number } | { state: 'failed'; status?: number };

/** Reads the next part of a file, or what is left of it. */
export async function readPart(url: string, from: number, signal: AbortSignal): Promise<PartRead> {
  try {
    const response = await fetch(url, {
      signal,
      headers: { range: `bytes=${from}-${from + PART_BYTES - 1}` },
      // Past the browser's cache: a player streaming the same address holds its entry there, and
      // a second reader would stand in line behind it.
      cache: 'no-store'
    });
    const total = Number(response.headers.get('content-range')?.split('/')[1]);
    if (response.status !== 206 || !(total > 0)) {
      void response.body?.cancel();
      return { state: 'failed', status: response.status };
    }
    return { state: 'part', blob: await response.blob(), total };
  } catch {
    return { state: 'failed' };
  }
}

export interface WantedCopy {
  id: string;
  /** A larger file is not worth holding: it is streamed. */
  maxBytes: number;
  /** Kept when it is here, but not read now. */
  later?: boolean;
}

export interface FileCopies {
  /** The copy's address, for a player; null until the whole file is here. */
  url(id: string): string | null;
  blob(id: string): Blob | null;
  /** The files that will be needed, the soonest first; replaces what was said before. */
  want(files: readonly WantedCopy[]): void;
  /** The space can be reached again: what could not be read may be asked for. */
  resume(): void;
  clear(): void;
}

/** What is here of a file: its parts, then the whole. */
interface Copy {
  parts: Blob[];
  bytes: number;
  whole: { url: string; blob: Blob } | null;
}

export function createFileCopies(options: {
  read: (id: string, from: number, signal: AbortSignal) => Promise<PartRead>;
  changed: () => void;
}): FileCopies {
  const copies = new Map<string, Copy>();
  const reading = new Map<string, AbortController>();
  const large = new Set<string>();
  const failed = new Set<string>();
  let wanted = new Map<string, WantedCopy>();
  /** The room ran out on this list: what is further down it is not asked for. */
  let full = false;

  const letGo = (id: string) => {
    const copy = copies.get(id);
    if (!copy) return;
    copies.delete(id);
    if (copy.whole) URL.revokeObjectURL(copy.whole.url);
  };

  /** Lets go first what nobody asks for, then what is needed last. */
  const makeRoom = () => {
    let bytes = 0;
    for (const copy of copies.values()) bytes += copy.bytes;
    const unasked = [...copies.keys()].filter(id => !wanted.has(id));
    for (const id of [...unasked, ...[...wanted.keys()].reverse()]) {
      if (bytes <= COPIES_MAX_BYTES) return;
      const copy = copies.get(id);
      if (!copy) continue;
      if (wanted.has(id)) full = true;
      bytes -= copy.bytes;
      letGo(id);
    }
  };

  /** Is there room for a file this long after everything that is needed sooner? */
  const fits = (id: string, total: number): boolean => {
    let bytes = total;
    for (const sooner of wanted.keys()) {
      if (sooner === id) break;
      bytes += copies.get(sooner)?.bytes ?? 0;
    }
    return bytes <= COPIES_MAX_BYTES;
  };

  const take = async (id: string) => {
    const aborter = new AbortController();
    reading.set(id, aborter);
    const copy: Copy = copies.get(id) ?? { parts: [], bytes: 0, whole: null };
    copies.set(id, copy);
    while (!copy.whole) {
      const answer = await options.read(id, copy.bytes, aborter.signal);
      if (reading.get(id) !== aborter) return;
      if (answer.state === 'failed') {
        failed.add(id);
        break;
      }
      copy.parts.push(answer.blob);
      copy.bytes += answer.blob.size;
      const file = wanted.get(id);
      if (copy.bytes >= answer.total) {
        const blob = new Blob(copy.parts, { type: answer.blob.type });
        copy.parts = [];
        copy.whole = { url: URL.createObjectURL(blob), blob };
      } else if (file && answer.total > file.maxBytes) {
        large.add(id);
        letGo(id);
        break;
      } else if (file && !fits(id, answer.total)) {
        full = true;
        letGo(id);
        break;
      } else if (!file || file.later) break;
    }
    reading.delete(id);
    makeRoom();
    if (copy.whole) options.changed();
    pump();
  };

  function pump(): void {
    for (const [id, file] of wanted) {
      if (full || reading.size >= COPIES_AT_ONCE) return;
      if (file.later || copies.get(id)?.whole) continue;
      if (reading.has(id) || large.has(id) || failed.has(id)) continue;
      void take(id);
    }
  }

  return {
    url: id => copies.get(id)?.whole?.url ?? null,
    blob: id => copies.get(id)?.whole?.blob ?? null,
    want(files) {
      const before = [...wanted.keys()];
      wanted = new Map();
      for (const file of files) if (!wanted.has(file.id)) wanted.set(file.id, file);
      // The same list again (an edit that changed no file): what had no room has none still.
      if (before.length !== wanted.size || [...wanted.keys()].some((id, at) => id !== before[at]))
        full = false;
      pump();
    },
    resume() {
      failed.clear();
      pump();
    },
    clear() {
      wanted = new Map();
      for (const aborter of reading.values()) aborter.abort();
      reading.clear();
      failed.clear();
      for (const id of [...copies.keys()]) letGo(id);
    }
  };
}
