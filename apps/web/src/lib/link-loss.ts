/**
 * When a doubt about the link to Soty becomes a loss, and what is remembered about it.
 *
 * A dropped stream, a refused request and a check that timed out are reasons to doubt the link,
 * not proof that it is gone: Soty restarts in a second or two, a request loses its place among
 * the browser's six connections, a busy computer answers late. Each of those used to be counted
 * and shown as a loss by whichever part of the page noticed it first. Here a doubt has one start
 * and one end. It ends in silence when a check finds Soty, and becomes a loss only when a check
 * fails after the grace — announced once, with the time measured from the first sign of trouble.
 */
import type { LinkReasonProp, LinkTransport } from '../analytics/link';

/** How long the link may be in doubt before the page says so (032 FR-002). */
export const LINK_GRACE_MS = 3_000;
/** Between checks inside the grace: Soty restarts in about a second. */
export const LINK_DOUBT_RETRY_MS = 1_000;
/** An update that has not brought Soty back by now is not "updating" any more. */
export const LINK_UPDATE_MS = 3 * 60_000;

/**
 * A doubt that old was not being checked all that time: the computer slept, or the tab was put
 * away. What was seen before says nothing now, and hours of sleep are not a break.
 */
const LINK_DOUBT_STALE_MS = 30_000;

export interface LinkLoss {
  /** The first sign of trouble, not the moment the page said so. */
  since: number;
  transport: LinkTransport;
  reason: LinkReasonProp;
  /** Shared by the loss and its recovery, so the two can be read as one break. */
  flowId: string;
}

export interface LinkDoubtInput {
  transport: LinkTransport;
  flowId: string;
  /** Soty said it was leaving to install an update. */
  updating?: boolean;
  /** Defaults to now; a check that failed has been in doubt since it began. */
  since?: number;
}

export function createLinkLoss(now: () => number = Date.now) {
  let doubt: (LinkLoss & { updating: boolean; announced: boolean }) | null = null;

  /** Why the link is down: Soty's own word about an update outlives a check that found nobody. */
  const reasonFor = (verdict: LinkReasonProp): LinkReasonProp =>
    doubt?.updating &&
    (verdict === 'not_running' || verdict === 'timeout') &&
    now() - doubt.since < LINK_UPDATE_MS
      ? 'update_in_progress'
      : verdict;

  return {
    /** The first sign keeps its time: later ones are the same trouble seen again. */
    suspect(input: LinkDoubtInput): void {
      const fresh = (since: number) => {
        const age = now() - since;
        return age >= 0 && age <= LINK_DOUBT_STALE_MS;
      };
      if (doubt && !doubt.announced && !fresh(doubt.since)) doubt = null;
      if (doubt) {
        if (input.updating) doubt.updating = true;
        return;
      }
      doubt = {
        since: input.since !== undefined && fresh(input.since) ? input.since : now(),
        transport: input.transport,
        flowId: input.flowId,
        reason: 'unknown',
        updating: input.updating === true,
        announced: false
      };
    },

    /** How much of the grace is left; none when nothing is in doubt. */
    graceLeft(): number {
      if (!doubt || doubt.announced) return 0;
      const elapsed = now() - doubt.since;
      // A clock set backwards must not stretch the grace.
      return elapsed < 0 ? 0 : Math.max(0, LINK_GRACE_MS - elapsed);
    },

    inDoubt(): boolean {
      return doubt !== null;
    },

    reasonFor,

    /** A check has failed for good. The loss the first time, null when it was already said. */
    announce(verdict: LinkReasonProp): LinkLoss | null {
      if (!doubt || doubt.announced) return null;
      doubt.announced = true;
      doubt.reason = reasonFor(verdict);
      return { ...doubt };
    },

    /** Soty is there. The loss this ends, or null when nobody was ever told of one. */
    settle(): LinkLoss | null {
      const ended = doubt?.announced ? { ...doubt } : null;
      doubt = null;
      return ended;
    }
  };
}
