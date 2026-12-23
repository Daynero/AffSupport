import type { LandingSaveRequest } from '@video-compressor/shared';
import { errorCode } from './api';

/** `conflict`: another tab saved this landing; nothing more is written from here. */
export type SaveStatus = 'saved' | 'saving' | 'failed' | 'conflict';

const QUIET_MS = 600;
const RETRY_MS = 4_000;

/** Saves the edits one after another, a moment after the last one, and only the newest of them. */
export class LandingSaver {
  private pending: Omit<LandingSaveRequest, 'revision'> | null = null;
  private running: Promise<void> | null = null;
  private timer = 0;
  private status: SaveStatus = 'saved';
  private closed = false;

  constructor(
    private revision: number,
    private readonly send: (request: LandingSaveRequest) => Promise<{ revision: number }>,
    private readonly onStatus: (status: SaveStatus, code?: string) => void
  ) {}

  /** Something would be lost by leaving now. After a conflict nothing here can be saved anyway. */
  get dirty(): boolean {
    return this.status === 'saving' || this.status === 'failed';
  }

  change(next: Omit<LandingSaveRequest, 'revision'>): void {
    if (this.status === 'conflict' || this.closed) return;
    // Boxes wait for a save of their own; a newer state must not push them out.
    this.pending = { ...this.pending, ...next };
    this.say('saving');
    this.wait(QUIET_MS);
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
    if (this.pending && this.status !== 'conflict') void this.flush();
    this.closed = true;
  }

  private wait(ms: number): void {
    window.clearTimeout(this.timer);
    this.timer = window.setTimeout(() => void this.flush(), ms);
  }

  private say(status: SaveStatus, code?: string): void {
    // A repeated try that failed the same way is not news.
    if (this.status === status) return;
    this.status = status;
    if (!this.closed) this.onStatus(status, code);
  }

  private write(): Promise<void> {
    const taken = this.pending!;
    this.pending = null;
    this.running = this.send({ revision: this.revision, ...taken })
      .then(({ revision }) => {
        this.revision = revision;
        if (!this.pending) this.say('saved');
      })
      .catch(error => {
        const code = errorCode(error);
        if (code === 'REVISION_CONFLICT') {
          this.pending = null;
          this.say('conflict', code);
          return;
        }
        this.pending = { ...taken, ...this.pending };
        this.say('failed', code);
        if (!this.closed) this.wait(RETRY_MS);
      })
      .finally(() => {
        this.running = null;
      });
    return this.running;
  }
}
