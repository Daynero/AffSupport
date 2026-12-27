interface Sent {
  at: number;
}

/**
 * The server counts the claims and the probes of a whole computer in a rolling minute, whichever
 * space they are for. Six spaces asking at their own pace already use all of it; a seventh used
 * to be refused a permission outright, and allowed in, it would only have taken the others'
 * places at random. Here every space takes its turn in one queue: up to the limit nobody waits,
 * above it each space asks a little less often, and none is left out.
 *
 * Only the order is kept. The times are counted anew on every question, because the requests
 * ahead may have left later than expected: a space slow to come back for its turn (a credential
 * store takes seconds, a computer sleeps) keeps its place, and one that is quick gains none.
 */
export class RequestTurns {
  #sent: Sent[] = [];
  /** Who waits, in the order they came, and when each was told to come back. */
  #waiting = new Map<string, number>();
  #clock = 0;
  constructor(
    readonly limit: number,
    readonly windowMs: number,
    readonly now: () => number
  ) {}
  /** How long `id` still waits; zero: its turn is now, and stays so until `sent`. */
  wait(id: string): number {
    const now = this.#tick();
    if (!this.#waiting.has(id)) this.#waiting.set(id, now);
    const at = this.#turnOf(id, now);
    this.#waiting.set(id, at);
    return at - now;
  }
  /** Takes a turn for a request nobody waits for (a report), if that delays no space. */
  takeFree(id: string): boolean {
    const now = this.#tick();
    if (this.#turnOf(id, now) > now) return false;
    return this.wait(id) === 0;
  }
  /** The request leaves now. The returned function is called once it has ended, however it did. */
  sent(id: string): () => void {
    this.#waiting.delete(id);
    const request = { at: this.#tick() };
    this.#sent.push(request);
    return () => {
      // The server may have counted it at any moment until now.
      request.at = this.#tick();
      if (!this.#sent.includes(request)) this.#sent.push(request);
    };
  }
  /** A request sent before this process started. */
  seed(at: number) {
    const now = this.#tick();
    this.#sent.push({ at: Math.min(at, now) });
  }
  /** Gives back a turn that will not be used. */
  forget(id: string) {
    this.#waiting.delete(id);
  }
  /** When the turn of `id` comes; behind everybody who waits, if it does not wait yet. */
  #turnOf(id: string, now: number): number {
    const times = this.#sent.map(request => request.at).sort((a, b) => a - b);
    const next = () => {
      const blocking = times.length >= this.limit ? times.at(-this.limit) : undefined;
      return blocking === undefined ? now : Math.max(now, blocking + this.windowMs);
    };
    for (const other of this.#waiting.keys()) {
      if (other === id) break;
      times.push(next());
    }
    return next();
  }
  #tick(): number {
    const now = this.now();
    if (now < this.#clock) {
      // The clock was set back: the same moments, told in the new time.
      const back = this.#clock - now;
      for (const request of this.#sent) request.at -= back;
      for (const [id, at] of this.#waiting) this.#waiting.set(id, at - back);
    }
    this.#clock = now;
    this.#sent = this.#sent.filter(request => request.at > now - this.windowMs);
    // Not back a whole window after its turn: paused, or asleep with all the others.
    for (const [id, at] of this.#waiting) if (at <= now - this.windowMs) this.#waiting.delete(id);
    return now;
  }
}
