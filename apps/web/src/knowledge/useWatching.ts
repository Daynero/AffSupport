import { useEffect, useRef } from 'react';
import type { PlayerSample } from '../components/ui/YouTubePlayer';
import { hearPlayed, stillCounts, type KnowledgeLesson } from './knowledge-list';
import { markKnowledge } from './knowledge-marks';
import { notePlayed, sendPlayed, type Clip } from './watch-report';
import { WatchSpans } from './watch-spans';

/** How long the end of a video waits for the database before the next one takes its place. */
const ANSWER_MS = 3_000;

/** One video in the player: what is played of it goes to the database piece by piece. */
export class Watching {
  private readonly spans: WatchSpans;
  private readonly every: number;
  private sentAt = 0;

  constructor(
    private readonly userId: string,
    private readonly clip: Clip,
    seconds: number
  ) {
    this.spans = new WatchSpans(seconds);
    this.every = Math.min(15, Math.max(3, seconds / 10)) * 1000;
  }

  private counts() {
    return stillCounts(this.userId, this.clip.id);
  }

  private async send(ended: boolean): Promise<number | null> {
    this.sentAt = performance.now();
    notePlayed(this.userId, this.clip, this.spans.take(), ended);
    const answer = await sendPlayed(this.userId, this.clip.id, hearPlayed);
    return typeof answer?.left === 'number' ? answer.left : null;
  }

  /** The first call starts the database's clock. */
  start() {
    if (this.counts()) this.send(false).catch(() => undefined);
  }

  progress(sample: PlayerSample) {
    const now = performance.now();
    this.spans.add(sample, now);
    // 0 is the end: `finish` has it.
    if (sample.state !== 0 && (sample.state === 2 || now - this.sentAt >= this.every)) this.flush();
  }

  flush() {
    if (this.spans.some() && this.counts()) this.send(false).catch(() => undefined);
  }

  /** The page is going away: written down, sent when the atlas opens next. */
  keep() {
    if (this.spans.some() && this.counts()) notePlayed(this.userId, this.clip, this.spans.take());
  }

  /** Seconds the person jumped over; null when none, or when the database is slow to say. */
  async finish(): Promise<number | null> {
    if (!this.counts()) return null;
    const late = new Promise<null>(resolve => setTimeout(() => resolve(null), ANSWER_MS));
    return (await Promise.race([this.send(true).catch(() => null), late])) || null;
  }
}

/** Follows the video a player shows; whatever is not sent goes when another takes its place. */
export function useWatching(lesson: KnowledgeLesson | undefined, userId: string | null) {
  const watching = useRef<Watching | null>(null);
  const { id = null, version = 1, place, durationSeconds = null } = lesson ?? {};
  useEffect(() => {
    if (!userId || !place || id === null || durationSeconds === null) return;
    const now = new Watching(userId, { id, version, place }, durationSeconds);
    watching.current = now;
    const keep = () => now.keep();
    window.addEventListener('pagehide', keep);
    return () => {
      window.removeEventListener('pagehide', keep);
      watching.current = null;
      now.flush();
    };
  }, [userId, id, version, place, durationSeconds]);
  return {
    start: () => watching.current?.start(),
    progress: (sample: PlayerSample) => watching.current?.progress(sample),
    finish: async (): Promise<number | null> => {
      if (watching.current) return watching.current.finish();
      // A database that keeps one video a place has nothing to count with.
      if (place) markKnowledge(place, 'completed');
      return null;
    }
  };
}
