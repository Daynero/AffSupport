interface Turn {
  at: number;
}

/**
 * The server counts the claims and the probes of a whole computer in a rolling minute, whichever
 * space they are for. Six spaces asking at their own pace already use all of it; a seventh used
 * to be refused a permission outright, and allowed in, it would only have taken the others'
 * places at random. Here every space takes its turn in one queue: up to the limit nobody waits,
 * above it each space asks a little less often, and none is left out.
 */
export class RequestTurns {
  /** Sent requests and turns promised ahead, oldest first. */
  #turns: Turn[] = [];
  #promised = new Map<string, Turn>();
  constructor(
    readonly limit: number,
    readonly windowMs: number,
    readonly now: () => number
  ) {}
  /**
   * How long `id` still waits; zero: its turn is now. A promised turn is kept between calls,
   * however late its space comes back for it (a slow credential store, a sleep): given to the
   * queue again, it would go behind every other promise, and be late there too, forever. It is
   * only counted once more when used, since the requests before it may have left later as well.
   */
  wait(id: string): number {
    const now = this.#prune();
    const promised = this.#promised.get(id);
    if (promised) {
      if (promised.at > now) return promised.at - now;
      const past = this.#turns.filter(turn => turn !== promised && turn.at <= now);
      const blocking = past.at(-this.limit);
      promised.at =
        past.length >= this.limit && blocking ? Math.max(now, blocking.at + this.windowMs) : now;
      if (!this.#turns.includes(promised)) this.#turns.push(promised);
      this.#sort();
      return promised.at - now;
    }
    const turn = { at: this.#next(now) };
    this.#turns.push(turn);
    this.#promised.set(id, turn);
    return turn.at - now;
  }
  /** Takes a turn for a request nobody waits for (a report), if that delays no space. */
  takeFree(id: string): boolean {
    const now = this.#prune();
    if (!this.#promised.has(id) && this.#next(now) > now) return false;
    return this.wait(id) === 0;
  }
  /** The request leaves now. The returned function is called with its answer. */
  sent(id: string): () => void {
    const turn = this.#promised.get(id) ?? { at: 0 };
    this.#promised.delete(id);
    if (!this.#turns.includes(turn)) this.#turns.push(turn);
    const stamp = () => {
      turn.at = this.now();
      this.#sort();
    };
    stamp();
    // The server may have counted it at any moment before its answer.
    return stamp;
  }
  /** A request sent before this process started. */
  seed(at: number) {
    this.#turns.push({ at: Math.min(at, this.now()) });
    this.#sort();
  }
  /** Gives back a turn that was not used. */
  forget(id: string) {
    const turn = this.#promised.get(id);
    this.#promised.delete(id);
    this.#turns = this.#turns.filter(item => item !== turn);
  }
  #sort() {
    this.#turns.sort((a, b) => a.at - b.at);
  }
  #next(now: number): number {
    const blocking = this.#turns.at(-this.limit);
    // Never before a turn already promised: that one was counted without this request.
    return Math.max(
      now,
      this.#turns.at(-1)?.at ?? 0,
      this.#turns.length >= this.limit && blocking ? blocking.at + this.windowMs : 0
    );
  }
  #prune(): number {
    const now = this.now();
    this.#turns = this.#turns.filter(turn => turn.at > now - this.windowMs);
    // Further ahead than the queue can reach: the clock was set back.
    const reach = now + this.windowMs * (1 + this.#turns.length / this.limit);
    if ((this.#turns.at(-1)?.at ?? 0) > reach) {
      this.#turns = [];
      this.#promised.clear();
    }
    return now;
  }
}
