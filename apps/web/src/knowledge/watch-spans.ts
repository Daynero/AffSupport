/**
 * 094 — which seconds of a video were played. The player says where it is a few times a second;
 * what lies between two such words is played when the video could have got there by itself, and
 * jumped over when it could not. Times are whole seconds of the length the atlas knows: the
 * player's own may differ by a second or by a typing error.
 */

/** From, to, from, to… — sorted, apart from each other: what `knowledge_video_played` takes. */
export type Spans = number[];

export interface PlayerSample {
  /** Where the player is and how long the video is, in seconds. */
  time: number;
  duration: number;
  /** YouTube's own number: 1 plays, 3 waits for data, 0 ended. */
  state: number;
}

/** The fastest that counts. */
const FASTEST = 2;
/** The player's words are late and rounded by about this much. */
const SLACK = 1;

export function mergeSpans(...lists: readonly Spans[]): Spans {
  const pairs: [number, number][] = [];
  for (const list of lists)
    for (let at = 0; at + 1 < list.length; at += 2)
      if (list[at + 1]! > list[at]!) pairs.push([list[at]!, list[at + 1]!]);
  pairs.sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [];
  for (const [from, to] of pairs) {
    const last = merged[merged.length - 1];
    if (last && from <= last[1]) last[1] = Math.max(last[1], to);
    else merged.push([from, to]);
  }
  return merged.flat();
}

export class WatchSpans {
  private played: Spans = [];
  private last: { time: number; at: number } | null = null;

  constructor(private readonly seconds: number) {}

  add({ time, duration, state }: PlayerSample, at: number): void {
    if (!(duration > 0) || !(time >= 0)) return;
    const { last } = this;
    const on = state === 1 || state === 3 || state === 0;
    this.last = on ? { time, at } : null;
    if (!last || time <= last.time) return;
    if (time - last.time > ((at - last.at) / 1000) * FASTEST + SLACK) return;
    const scale = this.seconds / duration;
    this.played = mergeSpans(this.played, [
      Math.floor(last.time * scale),
      Math.min(this.seconds, Math.ceil(time * scale))
    ]);
  }

  /** What was played since the last time it was asked. */
  take(): Spans {
    const { played } = this;
    this.played = [];
    return played;
  }
}
