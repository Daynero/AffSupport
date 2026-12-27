import { isKnowledgePlace, type KnowledgePlaceId } from '@video-compressor/shared';
import { isObject, rpc, settle } from '../api/knowledge';
import { knowledgeSnapshot } from './knowledge-store';
import { mergeSpans, type Spans } from './watch-spans';

/**
 * 094 — what was played, on its way to the database. It is written down in this browser first
 * and crossed out when the database has it, so neither a lost connection nor a closed tab costs
 * a person what they watched: it is sent again after a pause, when the network returns, and the
 * next time the atlas opens. Sending the same twice changes nothing there.
 */

/** The answer of `knowledge_video_played`; null when the atlas has another video there now. */
export type PlayedAnswer = Record<string, unknown> | null;
/** A video of the atlas at the version that is being played. */
export interface Clip {
  id: number;
  version: number;
  place: KnowledgePlaceId;
}
type Hear = (userId: string, clip: Clip, answer: PlayedAnswer) => void;

interface Piece {
  version: number;
  place: KnowledgePlaceId;
  spans: Spans;
  ended: boolean;
}

/** After a refusal; the last one repeats. */
const PAUSES_MS = [2_000, 5_000, 15_000, 60_000];
const keyOf = (userId: string) => `soty.atlas-played.${userId}`;

/** Where nothing can be kept, this page still remembers. */
const here = new Map<string, Record<string, Piece>>();

function owed(userId: string): Record<string, Piece> {
  try {
    const kept: unknown = JSON.parse(localStorage.getItem(keyOf(userId)) ?? '{}');
    if (!isObject(kept)) return {};
    return Object.fromEntries(
      Object.entries(kept).filter(
        ([, piece]) =>
          isObject(piece) &&
          Array.isArray(piece.spans) &&
          Number(piece.version) > 0 &&
          isKnowledgePlace(piece.place)
      )
    ) as unknown as Record<string, Piece>;
  } catch {
    return here.get(userId) ?? {};
  }
}

function keep(userId: string, pieces: Record<string, Piece>) {
  here.set(userId, pieces);
  try {
    if (Object.keys(pieces).length > 0) localStorage.setItem(keyOf(userId), JSON.stringify(pieces));
    else localStorage.removeItem(keyOf(userId));
  } catch {
    // Storage is blocked: `here` has it.
  }
}

/** Written down, not sent: a page that is going away has no time for an answer. */
export function notePlayed(
  userId: string,
  { id, version, place }: Clip,
  spans: Spans,
  ended = false
) {
  const pieces = owed(userId);
  const before = pieces[id]?.version === version ? pieces[id] : undefined;
  keep(userId, {
    ...pieces,
    [id]: {
      version,
      place,
      spans: mergeSpans(before?.spans ?? [], spans),
      ended: ended || before?.ended === true
    }
  });
}

const sending = new Map<string, Promise<PlayedAnswer>>();
const waits = new Map<string, { timer: ReturnType<typeof setTimeout>; go: () => void }>();
/** In a row, by video. */
const failures = new Map<string, number>();

// The network is back: whatever waits for its pause goes now.
globalThis.addEventListener?.('online', () => {
  for (const { go } of [...waits.values()]) go();
});

async function send(userId: string, video: number, hear: Hear): Promise<PlayedAnswer> {
  const piece = owed(userId)[video];
  // Another account since: what is owed stays under its own person.
  if (!piece || knowledgeSnapshot().userId !== userId) return null;
  const answer = (await settle(() =>
    rpc().rpc('knowledge_video_played', {
      p_video: video,
      p_version: piece.version,
      p_spans: piece.spans,
      p_ended: piece.ended
    })
  )) as unknown;
  failures.delete(`${userId}:${video}`);
  const said = isObject(answer) ? answer : null;
  // Everything is played, but sooner than it can be: a clock that started late. Asked again
  // then, and still written down: this page may be gone by that time.
  const wait = said && typeof said.wait === 'number' ? said.wait : 0;
  const now = owed(userId);
  // Played further while this was on its way: all of it goes again.
  if (wait <= 0 && JSON.stringify(now[video]) === JSON.stringify(piece)) {
    delete now[video];
    keep(userId, now);
  }
  const clip = { id: video, version: piece.version, place: piece.place };
  hear(userId, clip, said);
  if (wait > 0) again(userId, video, wait * 1000 + 500, hear);
  return said;
}

function again(userId: string, video: number, pause: number, hear: Hear) {
  const key = `${userId}:${video}`;
  const go = () => {
    clearTimeout(waits.get(key)?.timer);
    waits.delete(key);
    sendPlayed(userId, video, hear).catch(() => undefined);
  };
  clearTimeout(waits.get(key)?.timer);
  waits.set(key, { timer: setTimeout(go, pause), go });
}

/** Sends what is owed for one video; one request at a time. A refusal is tried again by itself. */
export function sendPlayed(userId: string, video: number, hear: Hear): Promise<PlayedAnswer> {
  const key = `${userId}:${video}`;
  const before = sending.get(key);
  const run = (
    before
      ? before.then(
          () => undefined,
          () => undefined
        )
      : Promise.resolve()
  )
    .then(() => send(userId, video, hear))
    .catch((error: unknown) => {
      const before = failures.get(key) ?? 0;
      failures.set(key, before + 1);
      again(userId, video, PAUSES_MS[Math.min(before, PAUSES_MS.length - 1)]!, hear);
      throw error;
    });
  sending.set(key, run);
  const done = () => {
    if (sending.get(key) === run) sending.delete(key);
  };
  run.then(done, done);
  return run;
}

/** Everything this browser still owes, before the atlas reads its list. */
export async function sendOwed(userId: string, hear: Hear): Promise<void> {
  failures.clear();
  for (const video of Object.keys(owed(userId))) {
    try {
      await sendPlayed(userId, Number(video), hear);
    } catch {
      // It is tried again by itself; the others go on.
    }
  }
}

/** For tests. */
export function resetPlayed() {
  for (const { timer } of waits.values()) clearTimeout(timer);
  waits.clear();
  sending.clear();
  here.clear();
  failures.clear();
}
