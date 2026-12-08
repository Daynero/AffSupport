/**
 * Whether a Mac is in a dark wake: awake for its own maintenance, not for anyone using it.
 *
 * Production 2026-12-03..12-07: a Mac that slept overnight woke on its own every 30–60 minutes
 * (the power log calls it `DarkWake … [CDNP]`, 2 to 45 seconds long). Each time, background work
 * claimed a catalog set, the server admitted a run, and the Mac slept again before the run did
 * anything. The server then gave the run up after 17 minutes of silence. 307 runs in 14 days
 * ended that way, and a variation waited for the morning anyway — the dark wake bought nothing
 * but a run that was certain to be abandoned.
 *
 * So background work does not start anything new in a dark wake. It starts on the full wake
 * (the person opens the lid, or the Mac is told to stay up), and the keep-awake hold then
 * covers it.
 *
 * The reading: the power-management root domain publishes the capabilities the system woke
 * with (`"System Capabilities"`: CPU 1, graphics 2, audio 4, network 8). A full wake has
 * graphics (15 on this generation of Macs); a dark wake has CPU and network without graphics
 * (the log's `[CDNP]` against a full wake's `[CDNVA]`).
 *
 * Fails open: on any other platform, a probe that times out, or a listing without the key, the
 * answer is "awake", which is how the worker behaved before. A wrong "dark" would stop
 * background work on a Mac in use, so only a clear reading says so.
 */

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { currentPlatform } from '../platform/platform.js';

const run = promisify(execFile);

const CAPABILITIES = /"System Capabilities"\s*=\s*(\d+)/u;
const CAPABILITY_CPU = 1;
const CAPABILITY_GRAPHICS = 2;
/** A stuck `ioreg` must not hold a background tick. */
const PROBE_TIMEOUT_MS = 2_000;
/** Several delegations tick together; one reading serves them all. */
const READING_TTL_MS = 2_000;

/** Split out so the decision is testable without a Mac in a dark wake. */
export function isDarkWakeListing(listing: string): boolean {
  const matched = CAPABILITIES.exec(listing);
  if (!matched) return false;
  const capabilities = Number(matched[1]);
  if (!Number.isInteger(capabilities) || capabilities <= 0) return false;
  return (capabilities & CAPABILITY_CPU) !== 0 && (capabilities & CAPABILITY_GRAPHICS) === 0;
}

export interface DarkWakeProbeOptions {
  platform?: NodeJS.Platform;
  /** Injectable for tests: the root domain's listing, or a rejection. */
  readListing?: () => Promise<string>;
  now?: () => number;
}

async function rootDomainListing(): Promise<string> {
  const { stdout } = await run(
    '/usr/sbin/ioreg',
    ['-r', '-d', '1', '-n', 'IOPMrootDomain', '-k', 'System Capabilities'],
    { timeout: PROBE_TIMEOUT_MS, maxBuffer: 1024 * 1024 }
  );
  return stdout;
}

export class DarkWakeProbe {
  readonly #supported: boolean;
  readonly #readListing: () => Promise<string>;
  readonly #now: () => number;
  #last: { at: number; dark: boolean } | null = null;
  #pending: Promise<boolean> | null = null;

  constructor(options: DarkWakeProbeOptions = {}) {
    this.#supported = (options.platform ?? currentPlatform()) === 'darwin';
    this.#readListing = options.readListing ?? rootDomainListing;
    this.#now = options.now ?? (() => Date.now());
  }

  /** True only when the system is certainly in a dark wake. */
  async dark(): Promise<boolean> {
    if (!this.#supported) return false;
    if (this.#last && this.#now() - this.#last.at < READING_TTL_MS) return this.#last.dark;
    this.#pending ??= this.#read().finally(() => {
      this.#pending = null;
    });
    return this.#pending;
  }

  async #read(): Promise<boolean> {
    const dark = await this.#readListing().then(isDarkWakeListing, () => false);
    this.#last = { at: this.#now(), dark };
    return dark;
  }
}
