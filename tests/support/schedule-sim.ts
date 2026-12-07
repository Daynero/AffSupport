/**
 * A virtual clock for scheduling models (perf/catalog-many, 2026-12-07): the real drain and
 * recovery functions run unchanged, every wait goes through `sleep`, and `run` moves time from
 * one timer to the next. Minutes of batch work take milliseconds, and every run is the same.
 *
 * The code under test must use `sim.now` and `sim.sleep` (both drains accept them) and never a
 * real timer.
 */
export class ScheduleSim {
  now = 0;
  private seq = 0;
  private timers: { at: number; seq: number; fire: () => void }[] = [];

  sleep = (ms: number): Promise<void> =>
    new Promise(resolve => {
      this.timers.push({ at: this.now + Math.max(0, ms), seq: this.seq++, fire: resolve });
    });

  /** Runs `task` after `ms` of virtual time; it is not awaited by the caller. */
  later(ms: number, task: () => Promise<unknown> | unknown): void {
    this.timers.push({
      at: this.now + Math.max(0, ms),
      seq: this.seq++,
      fire: () => {
        void Promise.resolve()
          .then(task)
          .catch(() => undefined);
      }
    });
  }

  /** Repeats `task` every `periodMs`, first at `firstAtMs`, until `run` stops. */
  every(firstAtMs: number, periodMs: number, task: () => Promise<unknown> | unknown): void {
    const tick = () => {
      this.later(periodMs, tick);
      void Promise.resolve()
        .then(task)
        .catch(() => undefined);
    };
    this.timers.push({ at: firstAtMs, seq: this.seq++, fire: tick });
  }

  /** Advances time until `done()` holds or `limitMs` passes; returns the time it held. */
  async run(done: () => boolean, limitMs: number): Promise<number | null> {
    for (;;) {
      // Let every promise chain resolved by the last timer settle before the next one fires.
      for (let i = 0; i < 4; i++) await new Promise<void>(resolve => setImmediate(resolve));
      if (done()) return this.now;
      this.timers.sort((a, b) => a.at - b.at || a.seq - b.seq);
      const next = this.timers.shift();
      if (!next || next.at > limitMs) return null;
      this.now = next.at;
      next.fire();
    }
  }
}

/**
 * One core shared by whatever runs on it (an Edge isolate): `run(ms)` resolves once the caller
 * has had `ms` of CPU, every running job getting an equal share. Two jobs of 10 s on one core
 * both finish at 20 s; on two cores at 10 s.
 */
export class SimCore {
  private jobs: { remaining: number; done: () => void }[] = [];
  private since = 0;
  private generation = 0;

  constructor(private readonly sim: ScheduleSim) {}

  run(ms: number): Promise<void> {
    this.advance();
    return new Promise(resolve => {
      this.jobs.push({ remaining: Math.max(0, ms), done: resolve });
      this.reschedule();
    });
  }

  private advance() {
    const elapsed = this.sim.now - this.since;
    this.since = this.sim.now;
    if (this.jobs.length === 0) return;
    if (elapsed > 0) {
      const share = elapsed / this.jobs.length;
      for (const job of this.jobs) job.remaining -= share;
    }
    const finished = this.jobs.filter(job => job.remaining <= 1e-6);
    this.jobs = this.jobs.filter(job => job.remaining > 1e-6);
    for (const job of finished) job.done();
  }

  private reschedule() {
    const generation = ++this.generation;
    if (this.jobs.length === 0) return;
    const shortest = Math.min(...this.jobs.map(job => job.remaining));
    this.sim.later(Math.max(0, shortest) * this.jobs.length, () => {
      if (generation !== this.generation) return;
      this.advance();
      this.reschedule();
    });
  }
}
