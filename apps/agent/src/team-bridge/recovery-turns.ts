/** A turn kept for a delegation that came back this late is given to the queue again. */
const TURN_GRACE_MS = 2_000;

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
  /** How long `id` still waits; zero: its turn is now. A promised turn is kept between calls. */
  wait(id: string): number {
    const now = this.#prune();
    const promised = this.#promised.get(id);
    if (promised) {
      if (promised.at > now) return promised.at - now;
      if (now - promised.at <= TURN_GRACE_MS) return 0;
      // The computer slept, or the space had something else to do. Every space holding such a
      // turn would otherwise ask in the same moment.
      this.forget(id);
    }
    const turn = { at: this.#next(now) };
    this.#turns.push(turn);
    this.#promised.set(id, turn);
    return turn.at - now;
  }
  /** Whether a request nobody waited for (a report) can go now without delaying a space. */
  free(): boolean {
    const now = this.#prune();
    return this.#next(now) <= now;
  }
  /** The request leaves now. The returned function is called with its answer. */
  sent(id: string): () => void {
    const turn = this.#promised.get(id) ?? { at: 0 };
    this.#promised.delete(id);
    if (!this.#turns.includes(turn)) this.#turns.push(turn);
    const stamp = () => {
      turn.at = this.now();
      this.#turns.sort((a, b) => a.at - b.at);
    };
    stamp();
    // The server may have counted it at any moment before its answer.
    return stamp;
  }
  /** A request sent before this process started. */
  seed(at: number) {
    this.#turns.push({ at: Math.min(at, this.now()) });
    this.#turns.sort((a, b) => a.at - b.at);
  }
  /** Gives back a turn that was not used. */
  forget(id: string) {
    const turn = this.#promised.get(id);
    this.#promised.delete(id);
    this.#turns = this.#turns.filter(item => item !== turn);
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
