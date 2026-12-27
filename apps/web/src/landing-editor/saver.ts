import {
  readLandingState,
  type LandingEditState,
  type LandingProjectView,
  type LandingSaveRequest
} from '@video-compressor/shared';
import { errorCode } from './api';

/** `conflict`: another tab saved this landing; nothing more is written from here. */
export type SaveStatus = 'saved' | 'saving' | 'failed' | 'conflict';

type Change = Omit<LandingSaveRequest, 'revision'>;

export interface SaverCalls {
  send: (request: LandingSaveRequest) => Promise<{ revision: number }>;
  /** The project as the local app has it, opened again if it was closed there. */
  read: () => Promise<Pick<LandingProjectView, 'revision' | 'state' | 'boxes'>>;
  /** No other editor has opened this landing since: a late answer may still be written. */
  alone: () => boolean;
  status: (status: SaveStatus, code?: string) => void;
}

const QUIET_MS = 600;
const RETRY_MS = 4_000;
/** Asking again changes nothing; the next edit tries once more. */
const LASTING = new Set([
  'LANDING_NOT_FOUND',
  'LANDING_STATE_INVALID',
  'LANDING_UNREADABLE',
  'LANDING_PROJECT_VERSION'
]);

/** Equal as data: the local app writes the same fields in an order of its own. */
function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || !a || !b) return false;
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every(
      key =>
        Object.hasOwn(b, key) &&
        same((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key])
    )
  );
}
/** A Soty of before keeps no words of the pictures and leaves them out of what it gives back. */
const sameState = (sent: LandingEditState, there: Partial<LandingEditState>) => {
  const mine = there.drawn === undefined ? { ...sent, drawn: {} } : sent;
  return same(readLandingState(mine) ?? mine, readLandingState(there) ?? there);
};

/** Saves the edits one after another, a moment after the last one, and only the newest of them. */
export class LandingSaver {
  private pending: Change | null = null;
  private running: Promise<void> | null = null;
  private timer = 0;
  private status: SaveStatus = 'saved';
  private closed = false;
  /** Sent with this revision and not answered: one of them may be on the disk already. */
  private unanswered: LandingEditState[] = [];

  constructor(
    private revision: number,
    private readonly calls: SaverCalls
  ) {}

  /** Something would be lost by leaving now; after a conflict, what was made here since. */
  get dirty(): boolean {
    return this.status !== 'saved';
  }

  change(next: Change): void {
    if (this.status === 'conflict' || (this.closed && !this.calls.alone())) return;
    // Boxes wait for a save of their own; a newer state must not push them out.
    this.pending = { ...this.pending, ...next };
    this.say('saving');
    if (this.closed) void this.flush();
    else this.wait(QUIET_MS);
  }

  /** Writes what is waiting now; true when everything is on the disk. */
  async flush(): Promise<boolean> {
    window.clearTimeout(this.timer);
    while (this.running || (this.pending && this.status !== 'conflict')) {
      await (this.running ?? this.write());
      if (this.status === 'failed') return false;
    }
    return this.status === 'saved';
  }

  /** Stops the timers; what is waiting is written once more, with nobody left to tell. */
  close(): void {
    window.clearTimeout(this.timer);
    this.closed = true;
    if (this.pending && this.status !== 'conflict') void this.flush();
  }

  private wait(ms: number): void {
    window.clearTimeout(this.timer);
    this.timer = window.setTimeout(() => void this.flush(), ms);
  }

  private say(status: SaveStatus, code?: string): void {
    // A repeated try that failed the same way is not news.
    if (this.status === status) return;
    this.status = status;
    if (!this.closed) this.calls.status(status, code);
  }

  private write(): Promise<void> {
    const taken = this.pending!;
    this.pending = null;
    this.running = this.put(taken)
      .then(revision => {
        this.revision = revision;
        this.unanswered = [];
        if (!this.pending) this.say('saved');
      })
      .catch(error => {
        const code = errorCode(error);
        if (code === 'REVISION_CONFLICT') {
          this.pending = null;
          this.say('conflict', code);
          return;
        }
        this.unanswered.push(taken.state);
        this.pending = { ...taken, ...this.pending };
        this.say('failed', code);
        if (!this.closed && !LASTING.has(code)) this.wait(RETRY_MS);
      })
      .finally(() => {
        this.running = null;
      });
    return this.running;
  }

  /** Boxes come from the landing's own page: refused, they must not keep the edits off the disk. */
  private async put(taken: Change): Promise<number> {
    try {
      return await this.store(taken);
    } catch (error) {
      if (!taken.boxes || errorCode(error) !== 'LANDING_STATE_INVALID') throw error;
      delete taken.boxes;
      return this.store(taken);
    }
  }

  /** The revision this change got. */
  private async store(taken: Change): Promise<number> {
    try {
      return (await this.calls.send({ revision: this.revision, ...taken })).revision;
    } catch (error) {
      const code = errorCode(error);
      if (code !== 'REVISION_CONFLICT' && code !== 'LANDING_NOT_FOUND') throw error;
    }
    const there = await this.calls.read();
    if (there.revision !== this.revision) {
      // It was written and only the answer was lost.
      if (sameState(taken.state, there.state) && (!taken.boxes || same(taken.boxes, there.boxes)))
        return there.revision;
      if (![taken.state, ...this.unanswered].some(state => sameState(state, there.state)))
        throw new Error('REVISION_CONFLICT');
      this.revision = there.revision;
    }
    return (await this.calls.send({ revision: this.revision, ...taken })).revision;
  }
}
