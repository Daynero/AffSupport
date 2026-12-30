import { useEffect, useRef, useState } from 'react';
import {
  PROCESS_INTERRUPTED,
  RESTITCH_CONTRACT_VERSION,
  RESTITCH_TAIL_VIDEO_CAPABILITY,
  restitchEndKind,
  type TeamAgentProcessRequest,
  type TeamRestitchDefaults
} from '@video-compressor/shared';
import { onAgentLinked } from '../../api/agent-link';
import { analytics } from '../../analytics/service';
import {
  cancelTeamAgentProcess,
  spaceVariantAgent,
  startTeamAgentProcess,
  type SpaceVariantAgent
} from '../../api/client';
import { rememberSpaceRun } from '../../api/space-operations';
import { spaceStorageApi, type SpaceCatalogVariantRun } from '../../api/space-storage';
import { teamApi } from '../../api/team';
import { ensureRestitchImages } from '../restitch/images';
import {
  prepareRestitchScreens,
  restitchScreensFor,
  type RestitchScreensDeps,
  type RestitchScreensOutcome
} from '../restitch/screens';

/**
 * 057 T100 (research.md R15): the re-stitched variations of a catalog being created in an R2
 * space are made by the member's own agent, handed over from this page one at a time.
 *
 * The server owns everything that matters — which variations exist, the settings and the
 * duration each one uses, the run it is on, at most three runs each — and answers it through
 * space-storage `/catalog-variants/run`. This only draws each variation's pictures (as a single
 * re-stitch does) and gives the run to the agent, which reads the source from the space and
 * writes the output back to it; the run's finalize registers the output with the catalog. A run
 * outlives the page: a reloaded page hands the same run over again, and an agent already doing
 * it says so (WRONG_STATE) instead of starting twice. With the page closed, the member's delegated
 * agent finishes the rest in the background (T107); a variation it holds answers `background`
 * here, and the page waits for it instead of making it a second time. An agent that went away
 * with a run in its hands is waited for the same way: the run is not closed, and is handed over
 * again when Soty answers (`UNANSWERED`).
 *
 * "One at a time" was the whole cost of a batch: five catalogs of one video were five runs end
 * to end, each waiting for the one before it to finish uploading. An agent that keeps its runs
 * apart (`teamRestitchParallel`) is handed a few together — it reads the video once for all of
 * them and prepares its body once — and an older one keeps getting them one after another.
 *
 * T119: a Launch's page runs the same passes over each of its sets (one per video), so an R2
 * Launch runs on the member's open Soty in the foreground as a Drive one does. A computer whose
 * Soty is not reachable stops a pass quietly (AGENT_UNREACHABLE): background work may be making
 * them, and when nothing is, the server's progress says so (`waitReason: AGENT_REQUIRED`).
 */

export interface SpaceCatalogVariantsDeps {
  run: typeof spaceStorageApi.runCatalogVariant;
  /** What Soty on this computer can do now, and whether it takes several runs at once. */
  agent: () => Promise<SpaceVariantAgent>;
  prepareScreens: (
    teamId: string,
    defaults: TeamRestitchDefaults
  ) => Promise<RestitchScreensOutcome | { kind: 'emptied' }>;
  ensureImages: typeof ensureRestitchImages;
  process: (request: TeamAgentProcessRequest) => ReturnType<typeof startTeamAgentProcess>;
  cancel: (teamId: string, operationId: string) => Promise<unknown>;
  /** Stops this computer's run of an operation now (its FFmpeg), not at the next look. */
  stop?: (operationId: string) => Promise<unknown>;
  remember: (operationId: string) => void;
  /** The wait between two looks at an agent that did not answer. */
  pause: (ms: number, signal: AbortSignal) => Promise<void>;
}

const defaultDeps: SpaceCatalogVariantsDeps = {
  run: input => spaceStorageApi.runCatalogVariant(input),
  agent: () => spaceVariantAgent(),
  prepareScreens: (teamId, defaults) =>
    prepareVariantScreens(teamId, defaults, restitchScreensFor(restitchEndKind(defaults))),
  ensureImages: (teamId, defaults) => ensureRestitchImages(teamId, defaults),
  process: request => startTeamAgentProcess(request),
  cancel: (teamId, operationId) => teamApi.cancelOperation(teamId, operationId),
  stop: operationId => cancelTeamAgentProcess(operationId),
  remember: rememberSpaceRun,
  pause: (ms, signal) =>
    new Promise(resolve => {
      const done = () => {
        clearTimeout(timer);
        signal.removeEventListener('abort', done);
        resolve();
      };
      const timer = setTimeout(done, ms);
      signal.addEventListener('abort', done, { once: true });
    })
};

export type SpaceCatalogVariantsOutcome =
  /** Every variation has its output; the creation can be resumed. */
  | { kind: 'done' }
  /** Some are being made elsewhere (an earlier page's run): read again later. */
  | { kind: 'waiting' }
  /** A variation cannot be made (three runs failed) or the creation was canceled. */
  | { kind: 'ended' }
  /** This computer cannot make them now; the code says why. */
  | { kind: 'stopped'; code: string };

/** The reason a run failed on this computer, as a code only (never a path or a message). */
function trackVariantRunFailed(operationId: string, code: string): void {
  try {
    analytics.track('operation_failed', {
      flow_id: operationId,
      flow_step: 'catalog_variant_run',
      outcome: 'failure',
      error_code: /^[A-Z][A-Z0-9_]{1,63}$/u.test(code) ? code : 'PROCESS_FAILED'
    });
  } catch {
    /* Diagnostics never change the run. */
  }
}

function codeOf(error: unknown): string {
  if (error && typeof error === 'object' && 'code' in error && typeof error.code === 'string')
    return error.code;
  return error instanceof Error ? error.message : 'PROCESS_FAILED';
}

/**
 * The code of a pass that stopped because Soty on this computer is not reachable: not a failure
 * to show, the server's progress says when nothing else makes the variations.
 */
export const SPACE_VARIANTS_UNREACHABLE = 'AGENT_UNREACHABLE';

/** Codes that say this computer, not this run, is the problem: trying the next run is pointless. */
const STOPPING = new Set([
  'AGENT_UPDATE_REQUIRED',
  'AGENT_REQUIRED',
  'AGENT_UNREACHABLE',
  'UPDATE_PENDING',
  'DISK_FULL',
  'RESTITCH_POOL_EMPTY',
  'RESTITCH_SOURCE_FORBIDDEN',
  'RESTITCH_INVALID',
  'PERMISSION_DENIED',
  'STORAGE_QUOTA_EXCEEDED'
]);

/**
 * Codes that say Soty gave no verdict on the run it was handed: it went away with the run in
 * its hands (quit, crashed, restarted for an update), it came back and does not know this page
 * yet, or it did not answer in time. Nothing failed that a next run would do better.
 *
 * Such a run used to be closed like one that failed, and the next one opened at once — against
 * an agent that was still down. A restart of a few seconds spent all three runs of every
 * variation in hand, after which the creation could never finish (perf-bench, 2026-12-07: five
 * catalogs of one video, the agent killed and started again, fifteen runs canceled in nine
 * seconds). The run is the server's to close, not this pass's: it stays open, and the pass that
 * finds Soty again is handed the same run.
 *
 * `ENTITLEMENT_REQUIRED` is the same answer a moment later: Soty has the page's new token and
 * not yet its account check, which the page hands over next. A pass that asks in between is
 * refused the route, not the run.
 */
const UNANSWERED = new Set([
  'CONNECTION_FAILED',
  'PAIRING_REQUIRED',
  'TIMEOUT',
  'ENTITLEMENT_REQUIRED',
  // The same going away, said by a Soty that had the time to say it.
  PROCESS_INTERRUPTED
]);

/*
 * Runs nobody waits for any more (096). A batch or a row canceled in the quick window left the
 * variations it had handed to Soty running for 5–90 s more: ending the window's session only
 * stopped new hand-overs. A set is waited for by every live runner session that lists it — the
 * quick window, a Launch, the catalog dialog — so one canceled row cannot stop a neighbour's:
 * a run stops only once its set is asked to stop and no live session lists it.
 */
const consumers = new Map<string, Set<object>>();
const inFlight = new Map<
  string,
  { teamId: string; setId: string; deps: SpaceCatalogVariantsDeps }
>();
const stopAsked = new Set<string>();

/**
 * Whether this page has handed one of these sets to Soty here and the run is still going. The
 * server hears of such a run only when it uploads, so a long stitch on a busy Mac reads as a
 * quiet computer there (owner, prod 2026-12-21: «Відкрийте Soty» while it was stitching).
 */
export function variantRunsHere(setIds: readonly string[]): boolean {
  if (!setIds.length) return false;
  for (const run of inFlight.values()) if (setIds.includes(run.setId)) return true;
  return false;
}
/** Runs this module stopped: their end is not a failure (no «Помилка», no stop code). */
const stoppedRuns = new Set<string>();

/** Asked to stop, and no live session waits for it: no new run of it starts. */
function abandoned(setId: string): boolean {
  return stopAsked.has(setId) && !consumers.get(setId)?.size;
}

function stopOrphans() {
  for (const [operationId, run] of inFlight) {
    if (!abandoned(run.setId)) continue;
    inFlight.delete(operationId);
    stoppedRuns.add(operationId);
    void run.deps.stop?.(operationId).catch(() => undefined);
    void run.deps.cancel(run.teamId, operationId).catch(() => undefined);
  }
  // The ask stays until the set is wanted again (listSets): a run the server opens after it —
  // its answer was on the way — is closed as it arrives, not handed to Soty.
}

/** Sets a session canceled: it does not take them up again on a render that still lists them. */
const released = new WeakMap<object, Set<string>>();

function listSets(owner: object, listed: readonly string[]) {
  const gone = released.get(owner);
  // Forgotten once it left the session's list: a set that comes back later is taken up clean.
  if (gone) for (const setId of gone) if (!listed.includes(setId)) gone.delete(setId);
  const setIds = gone ? listed.filter(setId => !gone.has(setId)) : listed;
  for (const [setId, owners] of consumers) {
    if (setIds.includes(setId) || !owners.delete(owner) || owners.size) continue;
    consumers.delete(setId);
  }
  for (const setId of setIds) {
    let owners = consumers.get(setId);
    if (!owners) consumers.set(setId, (owners = new Set()));
    owners.add(owner);
    // Wanted again: whatever asked it to stop no longer speaks for it.
    if (owners.size) stopAsked.delete(setId);
  }
  stopOrphans();
}

/**
 * The person canceled the work these sets were for, in the session `owner` names (the runner's
 * `owner`): that session no longer waits for them. A set nobody else waits for is abandoned —
 * this computer's runs of it stop now and none starts — and one another live session still
 * lists is left alone, with nothing remembered: that session closing later is an ordinary
 * close, and its runs go on. A session that lists an abandoned set later starts it clean.
 */
export function stopVariantRuns(teamId: string, setIds: readonly string[], owner: object) {
  let gone = released.get(owner);
  if (!gone) released.set(owner, (gone = new Set()));
  for (const setId of setIds) {
    gone.add(setId);
    const owners = consumers.get(setId);
    owners?.delete(owner);
    if (owners?.size) continue;
    consumers.delete(setId);
    stopAsked.add(setId);
  }
  stopOrphans();
  void teamId;
}

/** Tests only. */
export function resetVariantRunsForTests() {
  consumers.clear();
  inFlight.clear();
  stopAsked.clear();
  stoppedRuns.clear();
}

/**
 * The page's draw of one variation's pictures. A set that emptied while the work ran is told apart
 * from the other empty answers: only the first draw (nothing excluded) means so. A redraw that
 * finds nothing left means this computer refused the pictures, which stays a stop, as on the server.
 */
export async function prepareVariantScreens(
  teamId: string,
  defaults: TeamRestitchDefaults,
  screensDeps: RestitchScreensDeps
): Promise<RestitchScreensOutcome | { kind: 'emptied' }> {
  let emptied = false;
  try {
    return await prepareRestitchScreens(teamId, defaults, {
      ...screensDeps,
      draw: async (team, options) => {
        try {
          return await screensDeps.draw(team, options);
        } catch (error) {
          if (!options?.exclude?.length && codeOf(error) === 'RESTITCH_POOL_EMPTY') emptied = true;
          throw error;
        }
      }
    });
  } catch (error) {
    if (emptied) return { kind: 'emptied' };
    throw error;
  }
}

/** Soty's standard ending, field for field what `private.launch_restitch_draw` puts in place. */
function standardEnding(settings: TeamRestitchDefaults): TeamRestitchDefaults {
  return {
    ...settings,
    startEnabled: false,
    endEnabled: true,
    automaticEndFrame: true,
    sourceMode: 'drive',
    startImageIds: [],
    endImageIds: [],
    builtin: {
      version: 1,
      start: settings.startEnabled !== false || settings.builtin?.start === true,
      end: settings.endEnabled !== false || settings.builtin?.end === true
    }
  };
}

async function makeOne(
  teamId: string,
  answer: Extract<SpaceCatalogVariantRun, { state: 'run' }>,
  deps: SpaceCatalogVariantsDeps
): Promise<void> {
  // Soty's standard pictures (a space with none of its own, `automaticEndFrame`): there is no
  // pool to draw from — the agent renders the video's own last frame, as a Launch's draw says.
  const drawn =
    answer.defaults.automaticEndFrame === true
      ? ({ kind: 'ready', screens: [] } as const)
      : await deps.prepareScreens(teamId, answer.defaults);
  if (drawn.kind === 'too-old') throw new Error('AGENT_UPDATE_REQUIRED');
  if (drawn.kind === 'legacy') await deps.ensureImages(teamId, answer.defaults);
  const settings = drawn.kind === 'emptied' ? standardEnding(answer.defaults) : answer.defaults;
  const screens =
    drawn.kind === 'emptied' ? [] : drawn.kind === 'ready' ? drawn.screens : undefined;
  deps.remember(answer.operationId);
  const finished = await deps.process({
    operationId: answer.operationId,
    toolId: 'restitch',
    options: {
      defaults: settings,
      prepared: null,
      ...(answer.tailVideos?.length ? { tailVideos: answer.tailVideos } : {}),
      ...(screens ? { screens, teamId } : {})
    },
    sourceGrant: answer.sourceGrant,
    finalizeGrant: answer.finalizeGrant
  });
  if (finished.state !== 'succeeded' || !finished.materialId) throw new Error('PROCESS_FAILED');
}

/**
 * How many variations are with the agent at once, when it takes more than one.
 *
 * Measured on five catalogs of one 42 MB video over a 100/50 Mbit line: one at a time 89.7 s,
 * two 79.0 s, three 70.1 s. The agent's own part of a variation whose body is already prepared
 * is about five seconds of stream copies; what the runs share is the uplink, so each lane more
 * buys less, and a fourth would mostly make every upload slower. Three it is.
 */
export const SPACE_VARIANTS_TOGETHER = 3;

/**
 * The waits before an agent that did not answer is asked again within the same pass.
 *
 * One missed answer used to cost the whole pass and the twenty seconds before the next one —
 * measured on the stand: one look failed as a batch of five catalogs began, and they sat for
 * 20 s before their first variation started. An agent that is merely late answers a second or
 * two later; one that is not running costs three seconds per pass, a few seconds apart.
 */
export const SPACE_VARIANTS_REACH_RETRY_MS: readonly number[] = [1000, 2000];

async function reachAgent(
  deps: SpaceCatalogVariantsDeps,
  signal: AbortSignal
): Promise<SpaceVariantAgent> {
  let agent = await deps.agent();
  for (const wait of SPACE_VARIANTS_REACH_RETRY_MS) {
    if (agent.restitch !== 'unreachable' || signal.aborted) break;
    await deps.pause(wait, signal);
    if (signal.aborted) break;
    agent = await deps.agent();
  }
  return agent;
}

type VariationResult = 'made' | 'registered' | 'waiting' | 'ended' | { stopped: string };

/** What the lanes of one pass share. */
interface Pass {
  teamId: string;
  signal: AbortSignal;
  deps: SpaceCatalogVariantsDeps;
  /** 086: this computer's agent can cut a video tail, so the server may hand candidates. */
  tailVideo?: boolean;
  onMade?: () => void;
  /** No new run is opened once the pass stopped or the page left. */
  halted(): boolean;
  /** One question to the server at a time: see `runSpaceVariantSets`. */
  ask<T>(work: () => Promise<T>): Promise<T>;
  /** Runs of this pass the agent is making now. */
  making(): number;
  /** Settles when one of them ends, either way. */
  oneEnded(): Promise<void>;
  made<T>(work: () => Promise<T>): Promise<T>;
}

/** One variation: as many runs as the server allows; it says when there are no more. */
async function makeVariation(pass: Pass, setId: string, index: number): Promise<VariationResult> {
  const { deps } = pass;
  for (;;) {
    if (abandoned(setId)) return 'ended';
    let answer: SpaceCatalogVariantRun | null;
    try {
      answer = await pass.ask(async () =>
        pass.halted()
          ? null
          : deps.run({
              teamId: pass.teamId,
              setId,
              index,
              toolContractVersion: RESTITCH_CONTRACT_VERSION,
              ...(pass.tailVideo ? { tailVideo: RESTITCH_TAIL_VIDEO_CAPABILITY } : {})
            })
      );
    } catch (error) {
      const code = codeOf(error);
      // The name is held by a run of this very pass (a server that does not step over held
      // names yet): it is free, or a file the plan counts, as soon as that run ends.
      if (code === 'NAME_CONFLICT' && pass.making() > 0) {
        await pass.oneEnded();
        continue;
      }
      return { stopped: code };
    }
    if (answer === null) return 'waiting';
    if (answer.state !== 'run') {
      if (answer.state === 'registered') return 'registered';
      // The member's agent is making it in the background (T107): look again later.
      if (answer.state === 'background') return 'waiting';
      return 'ended';
    }
    const run = answer;
    if (abandoned(setId)) {
      await deps.cancel(pass.teamId, run.operationId).catch(() => undefined);
      return 'ended';
    }
    inFlight.set(run.operationId, { teamId: pass.teamId, setId, deps });
    try {
      await pass.made(() => makeOne(pass.teamId, run, deps));
      pass.onMade?.();
      return 'made';
    } catch (error) {
      // Stopped here because nobody waits for it: an end, not a failure, and no new run.
      if (stoppedRuns.delete(run.operationId)) return 'ended';
      const code = codeOf(error);
      // The agent is already making this one (a page before this one handed it over).
      if (code === 'WRONG_STATE') return 'waiting';
      if (STOPPING.has(code)) return { stopped: code };
      // Soty is gone, not the run: the pass stops as for an agent that does not answer, and
      // the run waits for it, open.
      if (UNANSWERED.has(code)) return { stopped: SPACE_VARIANTS_UNREACHABLE };
      // This run failed on this computer: it is closed, and the server opens the next one.
      // The close carries no code, so the reason is told here, once per run — three of them
      // end a variation as PROCESS_FAILED and, before this, nothing said why (Ksander Alee,
      // 2026-12-21: three runs of about forty-five seconds each, closed without a word).
      trackVariantRunFailed(run.operationId, code);
      await deps.cancel(pass.teamId, run.operationId).catch(() => undefined);
    } finally {
      inFlight.delete(run.operationId);
      stoppedRuns.delete(run.operationId);
    }
    if (abandoned(setId)) return 'ended';
  }
}

/** One pass over the set's variations, in order; each is made at most once per pass and try. */
export function runSpaceCatalogVariants(
  input: {
    teamId: string;
    setId: string;
    count: number;
    signal: AbortSignal;
    /** After each variation that this pass made. */
    onMade?: () => void;
  },
  deps: SpaceCatalogVariantsDeps = defaultDeps
): Promise<SpaceCatalogVariantsOutcome> {
  return runSpaceVariantSets(
    {
      teamId: input.teamId,
      sets: [{ setId: input.setId, count: input.count }],
      signal: input.signal,
      ...(input.onMade ? { onMade: input.onMade } : {})
    },
    deps
  );
}

/** How long a pass that found work elsewhere, or stopped, waits before it looks again. */
export const SPACE_VARIANTS_RETRY_MS = 20_000;

/** The first wait after a pass that found no agent; each such pass in a row doubles it… */
export const SPACE_VARIANTS_UNREACHABLE_RETRY_MS = 2000;

/**
 * …up to this. It used to grow to the usual twenty seconds, and with the three seconds a pass
 * spends asking that was a look every twenty-three: Soty, started again, answered the page's
 * old token with a 401 and waited that long to be asked a second time (perf-bench, 2026-12-07:
 * the first run 34 s and 54 s after Soty started). A look is one request to this computer, and
 * a refused one costs nothing, so the page keeps looking closely for as long as it waits.
 */
export const SPACE_VARIANTS_UNREACHABLE_RETRY_MAX_MS = 5000;

/**
 * How long the passes must have found no Soty before the page says it waits for it. An agent
 * that restarts — an update, a crash and a start — is back sooner, and a note that came and
 * went within a second or two read as a fault: an ordinary restart shows nothing, and the note
 * goes the moment a pass reaches Soty (owner, 2026-12-07).
 */
export const SPACE_VARIANTS_AWAY_PATIENCE_MS = 5000;

/** Since when the passes have found no Soty, and the look at the clock when that is long enough. */
type SotyLost = { since: number; timer: ReturnType<typeof setTimeout> | null };

function forgetSotyLost(lost: { current: SotyLost | null }): void {
  if (lost.current?.timer) clearTimeout(lost.current.timer);
  lost.current = null;
}

/**
 * The wait after a pass that found no agent in a tab nobody is looking at. The close looks are
 * for a person in front of the page — Soty restarting, or started because the page said it
 * waits. A tab left in the background with no Soty would ask every five seconds for hours; it
 * asks rarely instead, and at once when it is shown again (coordinator, 2026-12-08).
 */
export const SPACE_VARIANTS_HIDDEN_RETRY_MS = 30_000;

const tabHidden = () => typeof document !== 'undefined' && document.visibilityState === 'hidden';

/**
 * How long to wait before the next pass. `unreachableInARow` counts the passes, this one
 * included, that ended without an answer from Soty: 2 s, 4 s, then 5 s each time — or 30 s
 * each time while the tab is `hidden`.
 */
export function spaceVariantsRetryMs(
  outcome: SpaceCatalogVariantsOutcome,
  unreachableInARow: number,
  hidden = false
): number {
  if (outcome.kind !== 'stopped' || outcome.code !== SPACE_VARIANTS_UNREACHABLE)
    return SPACE_VARIANTS_RETRY_MS;
  if (hidden) return SPACE_VARIANTS_HIDDEN_RETRY_MS;
  return Math.min(
    SPACE_VARIANTS_UNREACHABLE_RETRY_MAX_MS,
    SPACE_VARIANTS_UNREACHABLE_RETRY_MS * 2 ** Math.max(0, unreachableInARow - 1)
  );
}

/** One set of variations to make: the dialog's one, or one per video of a Launch (T119). */
export interface SpaceVariantSetWork {
  setId: string;
  count: number;
}

/**
 * One pass over the sets: every variation in order, set by set, a few at a time when the agent
 * takes them so. The first that stops (or an abort) decides the outcome; a set that ended is
 * left, and the others go on.
 *
 * Set by set and not round-robin on purpose: the variations of one set are of one video, so
 * the lanes share its download and its prepared body instead of starting three videos at once.
 *
 * The server is asked for one run at a time even when three are being made. Opening a run
 * makes the space's «Restitched» folder on first use and reserves the output's name, and two
 * first asks at once would each find no folder and make one.
 *
 * `sets` may be a function: the page's list changes while a pass runs (a set that is made
 * leaves it, a new video joins), and a lane that is free takes the next variation of the list
 * as it is then. That is what keeps the number of runs with the agent bounded — the pass is
 * never started again beside itself to pick up a change.
 *
 * `changed` tells a lane with nothing to take that the list is no longer what it read. Without
 * it such a lane looked again only when another lane was free: the server admits the rows of a
 * batch a few seconds apart, so a pass that began with two sets made those two, and the three
 * that joined 0.3 s later waited twelve seconds for the first to end with a lane idle all the
 * while (perf-bench, 2026-12-07, five catalogs of one video).
 */
export async function runSpaceVariantSets(
  input: {
    teamId: string;
    sets: readonly SpaceVariantSetWork[] | (() => readonly SpaceVariantSetWork[]);
    signal: AbortSignal;
    onMade?: () => void;
    /** Soty answered this pass: whatever follows, the page is not waiting for a computer. */
    onReached?: () => void;
    /** Settles when the list `sets` reads has changed since this was asked. */
    changed?: () => Promise<void>;
  },
  deps: SpaceCatalogVariantsDeps = defaultDeps
): Promise<SpaceCatalogVariantsOutcome> {
  const agent = await reachAgent(deps, input.signal);
  if (agent.restitch === 'unreachable')
    return { kind: 'stopped', code: SPACE_VARIANTS_UNREACHABLE };
  input.onReached?.();
  if (agent.restitch !== 'yes') return { kind: 'stopped', code: 'AGENT_UPDATE_REQUIRED' };

  const listed =
    typeof input.sets === 'function'
      ? input.sets
      : () => input.sets as readonly SpaceVariantSetWork[];
  /** Every set this pass met, with how many of its variations a lane has taken. */
  const seen = new Map<string, { taken: number; waiting: boolean; ended: boolean }>();
  const take = (): {
    setId: string;
    index: number;
    set: { waiting: boolean; ended: boolean };
  } | null => {
    for (const work of listed()) {
      let set = seen.get(work.setId);
      if (!set) seen.set(work.setId, (set = { taken: 0, waiting: false, ended: false }));
      if (set.ended || set.taken >= work.count) continue;
      return { setId: work.setId, index: set.taken++, set };
    }
    return null;
  };
  const halt: { code: string | null } = { code: null };
  let asking: Promise<unknown> = Promise.resolve();
  let making = 0;
  let ended = deferred();
  const pass: Pass = {
    teamId: input.teamId,
    signal: input.signal,
    deps,
    ...(agent.tailVideo ? { tailVideo: true } : {}),
    ...(input.onMade ? { onMade: input.onMade } : {}),
    halted: () => halt.code !== null || input.signal.aborted,
    ask: work => {
      const answer = asking.then(work);
      asking = answer.catch(() => undefined);
      return answer;
    },
    making: () => making,
    oneEnded: () => ended.promise,
    made: async work => {
      making += 1;
      try {
        return await work();
      } finally {
        making -= 1;
        const done = ended;
        ended = deferred();
        done.resolve();
      }
    }
  };
  /** Lanes with a variation in hand, and what settles each time one of them is free again. */
  let working = 0;
  let turned = deferred();
  const lane = async () => {
    while (!pass.halted()) {
      const item = take();
      if (!item) {
        // Nothing to take now, but the list may grow: it is read again when it changes, and
        // when another lane is free (a set whose run failed gives its variation back).
        if (working === 0) return;
        await Promise.race([turned.promise, ...(input.changed ? [input.changed()] : [])]);
        continue;
      }
      working += 1;
      let result: VariationResult;
      try {
        result = await makeVariation(pass, item.setId, item.index);
      } finally {
        working -= 1;
        const done = turned;
        turned = deferred();
        done.resolve();
      }
      if (result === 'waiting') item.set.waiting = true;
      else if (result === 'ended') item.set.ended = true;
      else if (typeof result === 'object') halt.code ??= result.stopped;
    }
  };
  await Promise.all(Array.from({ length: agent.together ? SPACE_VARIANTS_TOGETHER : 1 }, lane));

  if (halt.code !== null) return { kind: 'stopped', code: halt.code };
  if (input.signal.aborted) return { kind: 'waiting' };
  const sets = [...seen.values()];
  // A set that ended says so even when one of its variations is being made elsewhere.
  if (sets.some(set => set.waiting && !set.ended)) return { kind: 'waiting' };
  return sets.some(set => set.ended) ? { kind: 'ended' } : { kind: 'done' };
}

const listKey = (sets: readonly SpaceVariantSetWork[]) =>
  sets.map(set => `${set.setId}:${set.count}`).join(',');

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve = () => {};
  const promise = new Promise<void>(done => (resolve = done));
  return { promise, resolve };
}

/**
 * Runs passes while the page shows an R2 creation whose variations are not all made — the
 * catalog dialog's set, or each set of a Launch (T119). Leaving stops new hand-overs (a run
 * already with the agent goes on).
 *
 * One pass at a time, and a change of the list never starts a second one. It used to: every set
 * that finished changed the list, the pass was left and a new one began while the old one's run
 * was still with the agent — which answered "already making it", and the new pass waited twenty
 * seconds on that. With several runs handed over at once each such restart would also have
 * added its own three. The running pass reads the list as it is each time a lane is free; a
 * new one starts only when none runs — at once when the list changed, after the wait when the
 * last one found work elsewhere or stopped.
 *
 * Answers whether the page is waiting for Soty: a pass ended without an answer from it (it is
 * not running, or went away with runs in its hands), no pass has reached it since, and that has
 * lasted SPACE_VARIANTS_AWAY_PATIENCE_MS. The passes go on by themselves, 2 s, 4 s… apart; the
 * answer is for the screen, which must say that it waits for the person's computer instead of
 * counting «0 of 1» as if work were being done (owner, 2026-12-07).
 */
export function useSpaceCatalogVariantRunner(input: {
  active: boolean;
  teamId: string;
  sets: readonly SpaceVariantSetWork[];
  onMade(): void;
  onStopped(code: string): void;
  /** Tests only: the pass's collaborators. */
  deps?: SpaceCatalogVariantsDeps;
  /** Who this session is, for `stopVariantRuns`; a session of its own when not given. */
  owner?: object;
}): boolean {
  const running = useRef(false);
  const unreachable = useRef(0);
  const [tick, setTick] = useState(0);
  const [away, setAway] = useState(false);
  const lost = useRef<SotyLost | null>(null);
  const latest = useRef(input);
  latest.current = input;
  const { active, teamId } = input;
  const key = listKey(input.sets);
  // A lane of the running pass that found nothing to take is told when the list changes.
  const listChanged = useRef(deferred());
  useEffect(() => {
    const before = listChanged.current;
    listChanged.current = deferred();
    before.resolve();
  }, [key]);
  // This session waits for the sets it lists while it is active (096): a canceled neighbour's
  // stop leaves them running.
  const ownSession = useRef({});
  const owner = input.owner ?? ownSession.current;
  const setIds = active ? input.sets.map(set => set.setId).join(',') : '';
  useEffect(() => {
    listSets(owner, setIds ? setIds.split(',') : []);
  }, [setIds, owner]);
  useEffect(() => () => listSets(owner, []), [owner]);

  // Leaving (the creation is no longer shown, another space, the page closes) ends the session:
  // its pass opens no more runs, and its pending look is dropped.
  const session = useRef<{
    controller: AbortController;
    timer: ReturnType<typeof setTimeout> | null;
  } | null>(null);
  useEffect(() => {
    if (!active) return;
    const own = {
      controller: new AbortController(),
      timer: null as ReturnType<typeof setTimeout> | null
    };
    session.current = own;
    return () => {
      own.controller.abort();
      if (own.timer) clearTimeout(own.timer);
      if (session.current === own) session.current = null;
      // What the last session learned about Soty says nothing of the next one.
      forgetSotyLost(lost);
      setAway(false);
    };
  }, [active, teamId]);

  // The page is linked to Soty again — it restarted, and the page has its new token and has
  // passed its account check. The look that was waiting its turn is taken now: the passes are
  // a few seconds apart, and Soty back between two of them stood idle until the second.
  useEffect(
    () =>
      onAgentLinked(() => {
        const own = session.current;
        if (!own || own.controller.signal.aborted) return;
        unreachable.current = 0;
        // No wait to cut short: a pass is asking (it asks again within two seconds), or none
        // is due.
        if (!own.timer) return;
        clearTimeout(own.timer);
        own.timer = null;
        setTick(value => value + 1);
      }),
    []
  );

  // Back on the tab: a page that looked for Soty rarely while nobody saw it looks at once.
  useEffect(() => {
    const shown = () => {
      const own = session.current;
      if (tabHidden() || !own || own.controller.signal.aborted) return;
      // Only a wait for Soty is cut short: work that is elsewhere is not nearer for being seen.
      if (!own.timer || unreachable.current === 0) return;
      clearTimeout(own.timer);
      own.timer = null;
      setTick(value => value + 1);
    };
    document.addEventListener('visibilitychange', shown);
    return () => document.removeEventListener('visibilitychange', shown);
  }, []);

  useEffect(() => {
    const own = session.current;
    if (!active || !key || !own || running.current) return;
    running.current = true;
    if (own.timer) clearTimeout(own.timer);
    own.timer = null;
    // The list as the pass last read it: a change it never saw starts the next pass at once.
    let read = key;
    void runSpaceVariantSets(
      {
        teamId,
        sets: () => {
          if (session.current !== own) return [];
          read = listKey(latest.current.sets);
          return latest.current.sets;
        },
        signal: own.controller.signal,
        onMade: () => latest.current.onMade(),
        onReached: () => {
          if (own.controller.signal.aborted) return;
          forgetSotyLost(lost);
          setAway(false);
        },
        changed: () => listChanged.current.promise
      },
      latest.current.deps
    )
      .then(outcome => {
        if (own.controller.signal.aborted) return;
        latest.current.onMade();
        if (outcome.kind === 'stopped') latest.current.onStopped(outcome.code);
        const unanswered =
          outcome.kind === 'stopped' && outcome.code === SPACE_VARIANTS_UNREACHABLE;
        unreachable.current = unanswered ? unreachable.current + 1 : 0;
        if (unanswered) {
          // The page says it waits once Soty has not been found for the patience — and says it
          // on a pass's answer, never on the clock while a pass is asking. The look at the clock
          // falls just where the second pass asks for the last time (2 s + 1 s + 2 s): on the
          // clock alone, an agent back by then made the note come and go within the second.
          const now = Date.now();
          const since = (lost.current ??= { since: now, timer: null });
          const left = since.since + SPACE_VARIANTS_AWAY_PATIENCE_MS - now;
          if (left <= 0) setAway(true);
          else
            since.timer ??= setTimeout(() => {
              since.timer = null;
              if (lost.current === since && !running.current) setAway(true);
            }, left);
        }
        if (outcome.kind === 'waiting' || outcome.kind === 'stopped')
          own.timer = setTimeout(
            () => setTick(value => value + 1),
            spaceVariantsRetryMs(outcome, unreachable.current, tabHidden())
          );
      })
      .finally(() => {
        running.current = false;
        // A session that began while this pass was ending its runs starts its own now; so does
        // a list that changed after the last lane looked.
        const now = session.current;
        if (now && (now !== own || listKey(latest.current.sets) !== read))
          setTick(value => value + 1);
      });
  }, [active, teamId, key, tick]);
  return active && away;
}
