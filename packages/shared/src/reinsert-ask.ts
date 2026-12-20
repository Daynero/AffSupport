/**
 * What the AI is asked when a finished video's inserts are looked for, and how its answer is read (088).
 *
 * The page cuts the video where the picture jumps and sends one small picture per piece. The model
 * says which pieces show the presenter in the main place, which are inserts and which are cards: a
 * hook or a closing picture with a headline of its own, which a new insert would wipe out, so it is
 * left as it is. The prompt and the schema were checked on nine videos, 397 pieces (397 of 397
 * right, the hook among them); change them only with a new run. The Edge Function sends this and
 * the web reads it, so the contract between them is one file.
 */

/** Most pictures one question carries. */
export const REINSERT_MAX_FRAMES = 120;
/** Longest base64 text of one picture, about 36 KB of JPEG. */
export const REINSERT_FRAME_MAX_CHARS = 48 * 1024;
/** Largest number a picture may be called by. */
export const REINSERT_MAX_FRAME_NUMBER = 100_000;
/** The longest video one question is priced for: six hours. */
export const REINSERT_MAX_DURATION_MS = 6 * 3_600_000;
/**
 * The prompt's version, part of what a search is paid for: an answer the server kept for an
 * older prompt is not given back for this one. 2: a hook or an ending with a headline of its own
 * is a `card`.
 */
export const REINSERT_PROMPT_VERSION = 2;

export const REINSERT_KINDS = ['main', 'insert', 'card'] as const;
export type ReinsertKind = (typeof REINSERT_KINDS)[number];

export interface ReinsertLabel {
  n: number;
  kind: ReinsertKind;
}

/** What the page sends: the video's length for the price, and the pictures by their numbers. */
export interface ReinsertFindRequest {
  durationMs: number;
  frames: { n: number; jpeg: string }[];
}

/** What the function answers once it is checked: a label for every picture asked about. */
export interface ReinsertFound {
  presenter: string;
  labels: ReinsertLabel[];
}

export const REINSERT_SYSTEM_PROMPT = `You label frames of one short advertising video, given in the order they appear.

The video has a main track: one presenter who talks to the camera in one place. The presenter comes back again and again through the video; the shot can be closer or wider, and the presenter can hold a product or gesture.

Over the main track the editor put inserts (b-roll): other footage, stock clips, illustrations, 3D animations, other people, other places. A person in an insert is not the presenter, even when that person also looks at the camera.

Some pieces are cards. A card carries a large headline of its own besides the subtitles: a hook line across the middle of the picture at the very start (for example "WATCH TO THE END" over stock footage), or a closing picture with a call to action. The headline is bigger than the subtitles, stands in another place, and is there only on that piece.

The running subtitles are not a headline. They stand in the same place and in the same style on most frames of the video, whatever is behind them: ignore them.

First say in a few words who the presenter is and where they are. Then label each frame: "main" when it shows that presenter in that place; "card" when it is not the presenter and carries a headline of its own; "insert" for anything else.`;

export const REINSERT_LABELS_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['presenter', 'frames'],
  properties: {
    presenter: { type: 'string' },
    frames: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['n', 'kind'],
        properties: {
          n: { type: 'integer' },
          kind: { type: 'string', enum: ['main', 'insert', 'card'] }
        }
      }
    }
  }
} as const;

/** The line before a frame's picture: the model names the frame by it and never has to count. */
export const reinsertFrameLabel = (n: number): string => `Frame ${n}`;

/** The text after the pictures. Each picture stands under its own `reinsertFrameLabel`. */
export function reinsertUserMessage(): string {
  return 'Label every frame.';
}

/**
 * The model's answer as labels, or null. Every number asked about has exactly one label and no
 * other number is there: a missing label would be a piece nobody judged.
 */
export function parseReinsertLabels(
  value: unknown,
  asked: readonly number[]
): ReinsertFound | null {
  if (typeof value !== 'object' || value === null) return null;
  const { presenter, frames } = value as Record<string, unknown>;
  if (typeof presenter !== 'string' || !Array.isArray(frames)) return null;
  const want = new Set(asked);
  const got = new Map<number, ReinsertKind>();
  for (const entry of frames) {
    if (typeof entry !== 'object' || entry === null) return null;
    const { n, kind } = entry as Record<string, unknown>;
    if (typeof n !== 'number' || !want.has(n) || got.has(n)) return null;
    if (!REINSERT_KINDS.includes(kind as ReinsertKind)) return null;
    got.set(n, kind as ReinsertKind);
  }
  if (got.size !== want.size) return null;
  return { presenter, labels: asked.map(n => ({ n, kind: got.get(n)! })) };
}

const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/u;

/** The caller's body, or null when any part is outside its bounds. */
export function parseReinsertFindRequest(body: unknown): ReinsertFindRequest | null {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return null;
  const { durationMs, frames } = body as Record<string, unknown>;
  if (
    typeof durationMs !== 'number' ||
    !Number.isInteger(durationMs) ||
    durationMs < 1 ||
    durationMs > REINSERT_MAX_DURATION_MS
  ) {
    return null;
  }
  if (!Array.isArray(frames) || frames.length < 1 || frames.length > REINSERT_MAX_FRAMES)
    return null;
  const seen = new Set<number>();
  const kept: ReinsertFindRequest['frames'] = [];
  for (const entry of frames) {
    if (typeof entry !== 'object' || entry === null) return null;
    const { n, jpeg } = entry as Record<string, unknown>;
    if (
      typeof n !== 'number' ||
      !Number.isInteger(n) ||
      n < 0 ||
      n > REINSERT_MAX_FRAME_NUMBER ||
      seen.has(n)
    ) {
      return null;
    }
    if (typeof jpeg !== 'string' || !jpeg || jpeg.length > REINSERT_FRAME_MAX_CHARS) return null;
    if (!BASE64.test(jpeg)) return null;
    seen.add(n);
    kept.push({ n, jpeg });
  }
  return { durationMs, frames: kept };
}

/** Credits for one question: one for the pictures and one for every started minute of the video. */
export function reinsertFindPrice(durationMs: number): number {
  return 1 + Math.max(1, Math.ceil(durationMs / 60_000));
}
