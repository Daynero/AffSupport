// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  SPACE_VARIANTS_AWAY_PATIENCE_MS,
  SPACE_VARIANTS_HIDDEN_RETRY_MS,
  SPACE_VARIANTS_REACH_RETRY_MS,
  SPACE_VARIANTS_RETRY_MS,
  SPACE_VARIANTS_TOGETHER,
  SPACE_VARIANTS_UNREACHABLE,
  SPACE_VARIANTS_UNREACHABLE_RETRY_MAX_MS,
  prepareVariantScreens,
  runSpaceCatalogVariants,
  runSpaceVariantSets,
  spaceVariantsRetryMs,
  useSpaceCatalogVariantRunner,
  type SpaceCatalogVariantsDeps,
  type SpaceVariantSetWork
} from '../apps/web/src/team/product-catalog/spaceCatalogVariants';
import { TeamApiError } from '../apps/web/src/api/team';
import { spaceLaunchVariantSets } from '../apps/web/src/team/launches/useSpaceLaunchVariants';
import { reportAgentLinked } from '../apps/web/src/api/agent-link';
import { analytics } from '../apps/web/src/analytics/service';

/**
 * 057 T099: the page that created an R2 catalog with variations hands them to the member's
 * agent one at a time. The server says what each variation needs; the page draws its pictures and
 * gives the run to the agent, closes a run that failed so the server opens the next, waits on a
 * run an earlier page already handed over, and stops on what this computer cannot do.
 */

const TEAM = '05797000-0000-4000-8000-000000000001';
const SET = '05797000-0000-4000-8000-000000000002';
const op = (index: number, attempt = 1) =>
  `05797000-0000-4000-8000-0000000001${index}${attempt}`.slice(0, 36);
const grant = (purpose: string) => ({
  ticket: 't'.repeat(43),
  purpose,
  expiresAt: '2026-11-28T12:00:00.000Z',
  maxRangeBytes: 33554432,
  maxUses: 10
});
const defaults = {
  operation: 'restitch',
  startImageIds: [],
  endImageIds: [],
  sourceMode: 'drive',
  fitMode: 'cover',
  finalDurationMode: 'custom',
  customFinalDurationSeconds: 2520,
  configured: true,
  updatedAt: '',
  updatedBy: null
};
const runAnswer = (index: number, attempt = 1) => ({
  state: 'run' as const,
  index,
  operationId: op(index, attempt),
  sourceGrant: grant('process_input'),
  finalizeGrant: grant('finalize'),
  defaults
});

function deps(overrides: Partial<SpaceCatalogVariantsDeps> = {}) {
  const made: string[] = [];
  const base: SpaceCatalogVariantsDeps = {
    run: vi.fn(async ({ index }) => runAnswer(index)) as never,
    // An agent from before `teamRestitchParallel`: one variation at a time, as it always was.
    agent: vi.fn(async () => ({ restitch: 'yes' as const, together: false })),
    pause: vi.fn(async () => undefined),
    prepareScreens: vi.fn(async () => ({
      kind: 'ready' as const,
      screens: [{ slot: 'end', materialId: 'p' } as never]
    })),
    ensureImages: vi.fn(async () => undefined),
    process: vi.fn(async request => {
      made.push(request.operationId);
      return { operationId: request.operationId, state: 'succeeded', materialId: 'out' } as never;
    }),
    cancel: vi.fn(async () => undefined),
    remember: vi.fn()
  };
  return { deps: { ...base, ...overrides }, made };
}

const input = (onMade = vi.fn()) => ({
  teamId: TEAM,
  setId: SET,
  count: 3,
  signal: new AbortController().signal,
  onMade
});

describe('handing an R2 catalog’s variations to the agent', () => {
  it('makes each in turn with the server’s settings and its own pictures', async () => {
    const f = deps();
    const onMade = vi.fn();
    expect(await runSpaceCatalogVariants(input(onMade), f.deps)).toEqual({ kind: 'done' });
    expect(f.made).toEqual([op(0), op(1), op(2)]);
    expect(onMade).toHaveBeenCalledTimes(3);
    expect(f.deps.run).toHaveBeenCalledWith({
      teamId: TEAM,
      setId: SET,
      index: 0,
      toolContractVersion: 2
    });
    // Remembered as a space run before the agent is called: it is handed space-storage.
    expect(f.deps.remember).toHaveBeenCalledWith(op(0));
    expect(vi.mocked(f.deps.process).mock.calls[0]![0]).toEqual({
      operationId: op(0),
      toolId: 'restitch',
      options: {
        defaults,
        prepared: null,
        screens: [{ slot: 'end', materialId: 'p' }],
        teamId: TEAM
      },
      sourceGrant: grant('process_input'),
      finalizeGrant: grant('finalize')
    });
  });

  it('tells the code of a run that failed on this computer before it closes the run', async () => {
    const track = vi.spyOn(analytics, 'track').mockImplementation(() => undefined as never);
    let attempts = 0;
    try {
      const f = deps({
        run: vi.fn(async ({ index }) =>
          attempts < 1 ? runAnswer(index, ++attempts) : { state: 'failed' as const, index }
        ) as never,
        process: vi.fn(async () => {
          throw Object.assign(new Error('x'), { code: 'FFMPEG_FAILED' });
        })
      });
      await runSpaceCatalogVariants({ ...input(), count: 1 }, f.deps);
      expect(track).toHaveBeenCalledWith(
        'operation_failed',
        expect.objectContaining({
          flow_step: 'catalog_variant_run',
          outcome: 'failure',
          error_code: 'FFMPEG_FAILED'
        })
      );
      expect(f.deps.cancel).toHaveBeenCalledWith(TEAM, op(0, 1));
    } finally {
      track.mockRestore();
    }
  });

  it('skips what is made, and closes a failed run so the server opens the next one', async () => {
    let attempt = 0;
    const f = deps({
      run: vi.fn(async ({ index }) =>
        index === 0
          ? { state: 'registered' as const, index, outputMaterialId: SET }
          : index === 1
            ? runAnswer(1, ++attempt)
            : runAnswer(index)
      ) as never,
      process: vi.fn(async request => {
        if (request.operationId === op(1, 1)) throw new Error('PROCESS_FAILED');
        return { operationId: request.operationId, state: 'succeeded', materialId: 'out' } as never;
      })
    });
    expect(await runSpaceCatalogVariants(input(), f.deps)).toEqual({ kind: 'done' });
    expect(f.deps.cancel).toHaveBeenCalledWith(TEAM, op(1, 1));
    expect(vi.mocked(f.deps.process).mock.calls.map(([request]) => request.operationId)).toEqual([
      op(1, 1),
      op(1, 2),
      op(2)
    ]);
  });

  it('waits on a variation the background agent holds and makes the rest (T106)', async () => {
    const f = deps({
      run: vi.fn(async ({ index }) =>
        index === 1 ? { state: 'background' as const, index } : runAnswer(index)
      ) as never
    });
    expect(await runSpaceCatalogVariants(input(), f.deps)).toEqual({ kind: 'waiting' });
    expect(f.made).toEqual([op(0), op(2)]);
    expect(f.deps.cancel).not.toHaveBeenCalled();
  });

  it('waits on a run the agent is already making, and ends when one cannot be made', async () => {
    const busy = deps({
      process: vi.fn(async request => {
        if (request.operationId === op(0)) throw new Error('WRONG_STATE');
        return { operationId: request.operationId, state: 'succeeded', materialId: 'out' } as never;
      })
    });
    expect(await runSpaceCatalogVariants(input(), busy.deps)).toEqual({ kind: 'waiting' });
    expect(busy.deps.cancel).not.toHaveBeenCalled();
    const ended = deps({
      run: vi.fn(async ({ index }) => ({ state: 'failed' as const, index })) as never
    });
    expect(await runSpaceCatalogVariants(input(), ended.deps)).toEqual({ kind: 'ended' });
    expect(ended.deps.process).not.toHaveBeenCalled();
  });

  it('stops on what this computer cannot do, before or during a run', async () => {
    const old = deps({
      agent: vi.fn(async () => ({ restitch: 'too-old' as const, together: false }))
    });
    expect(await runSpaceCatalogVariants(input(), old.deps)).toEqual({
      kind: 'stopped',
      code: 'AGENT_UPDATE_REQUIRED'
    });
    expect(old.deps.run).not.toHaveBeenCalled();
    const full = deps({
      process: vi.fn(async () => {
        throw Object.assign(new Error('x'), { code: 'STORAGE_QUOTA_EXCEEDED' });
      })
    });
    expect(await runSpaceCatalogVariants(input(), full.deps)).toEqual({
      kind: 'stopped',
      code: 'STORAGE_QUOTA_EXCEEDED'
    });
    expect(full.deps.cancel).not.toHaveBeenCalled();
  });

  it('stops quietly when Soty on this computer is not reachable (T119)', async () => {
    const away = deps({
      agent: vi.fn(async () => ({ restitch: 'unreachable' as const, together: false }))
    });
    // Not «update Soty»: background work may make them, and the server says when nothing does.
    expect(await runSpaceCatalogVariants(input(), away.deps)).toEqual({
      kind: 'stopped',
      code: SPACE_VARIANTS_UNREACHABLE
    });
    expect(away.deps.run).not.toHaveBeenCalled();
  });

  it('leaves the run open when Soty goes away with it, and is handed the same run again', async () => {
    // perf-bench, 2026-12-07: the agent was killed and started again while a batch was being
    // made. Each run in its hands was closed as failed and the next one opened against an agent
    // that was still down: three runs a variation, gone in nine seconds, and nothing left to
    // make the catalogs with.
    let soty: 'gone' | 'restarted' | 'unchecked' | 'answers' = 'gone';
    const f = deps({
      process: vi.fn(async request => {
        // No answer at all; then an answer that this page was paired before the restart; then,
        // with the new token in hand, that its account check has not reached Soty yet.
        if (soty === 'gone') throw new Error('CONNECTION_FAILED');
        if (soty === 'restarted') throw new Error('PAIRING_REQUIRED');
        if (soty === 'unchecked') throw new Error('ENTITLEMENT_REQUIRED');
        return { operationId: request.operationId, state: 'succeeded', materialId: 'out' } as never;
      })
    });
    for (const state of ['gone', 'restarted', 'unchecked'] as const) {
      soty = state;
      expect(await runSpaceCatalogVariants(input(), f.deps)).toEqual({
        kind: 'stopped',
        code: SPACE_VARIANTS_UNREACHABLE
      });
    }
    // Three passes, and each asked for one run — the first variation's, which the server keeps
    // open. Nothing was closed: the variation has all its runs left.
    expect(f.deps.cancel).not.toHaveBeenCalled();
    expect(vi.mocked(f.deps.run).mock.calls.map(([asked]) => asked.index)).toEqual([0, 0, 0]);
    soty = 'answers';
    expect(await runSpaceCatalogVariants(input(), f.deps)).toEqual({ kind: 'done' });
    expect(vi.mocked(f.deps.process).mock.calls.map(([request]) => request.operationId)).toEqual([
      op(0),
      op(0),
      op(0),
      op(0),
      op(1),
      op(2)
    ]);
    expect(f.deps.cancel).not.toHaveBeenCalled();
  });

  it('asks an agent that did not answer again before it gives the pass up', async () => {
    // Measured on the stand: one look failed as five catalogs began, and they sat for 20 s.
    let looks = 0;
    const late = deps({
      agent: vi.fn(async () =>
        ++looks < 3
          ? { restitch: 'unreachable' as const, together: false }
          : { restitch: 'yes' as const, together: false }
      )
    });
    expect(await runSpaceCatalogVariants(input(), late.deps)).toEqual({ kind: 'done' });
    expect(late.made).toEqual([op(0), op(1), op(2)]);
    expect(vi.mocked(late.deps.pause).mock.calls.map(([ms]) => ms)).toEqual([
      ...SPACE_VARIANTS_REACH_RETRY_MS
    ]);
    // An agent that is not there costs the pass those looks and no more.
    const gone = deps({
      agent: vi.fn(async () => ({ restitch: 'unreachable' as const, together: false }))
    });
    await runSpaceCatalogVariants(input(), gone.deps);
    expect(gone.deps.agent).toHaveBeenCalledTimes(1 + SPACE_VARIANTS_REACH_RETRY_MS.length);
  });

  it('looks again soon after a pass that found no agent, and every five seconds from then on', () => {
    // It used to back off to the usual twenty seconds: Soty, started again, then waited up to
    // twenty-three for the pass that would find it (perf-bench, 2026-12-07).
    const away = { kind: 'stopped', code: SPACE_VARIANTS_UNREACHABLE } as const;
    expect([1, 2, 3, 4, 5, 90].map(row => spaceVariantsRetryMs(away, row))).toEqual([
      2000,
      4000,
      SPACE_VARIANTS_UNREACHABLE_RETRY_MAX_MS,
      SPACE_VARIANTS_UNREACHABLE_RETRY_MAX_MS,
      SPACE_VARIANTS_UNREACHABLE_RETRY_MAX_MS,
      SPACE_VARIANTS_UNREACHABLE_RETRY_MAX_MS
    ]);
    expect(SPACE_VARIANTS_UNREACHABLE_RETRY_MAX_MS).toBe(5000);
    // In a tab nobody is looking at, rarely — however long it has been looking.
    expect([1, 3, 90].map(row => spaceVariantsRetryMs(away, row, true))).toEqual([
      SPACE_VARIANTS_HIDDEN_RETRY_MS,
      SPACE_VARIANTS_HIDDEN_RETRY_MS,
      SPACE_VARIANTS_HIDDEN_RETRY_MS
    ]);
    expect(SPACE_VARIANTS_HIDDEN_RETRY_MS).toBe(30_000);
    expect(spaceVariantsRetryMs({ kind: 'waiting' }, 0, true)).toBe(SPACE_VARIANTS_RETRY_MS);
    // Work that is elsewhere, or a stop that is not about reach, waits as it did.
    expect(spaceVariantsRetryMs({ kind: 'waiting' }, 0)).toBe(SPACE_VARIANTS_RETRY_MS);
    expect(spaceVariantsRetryMs({ kind: 'stopped', code: 'DISK_FULL' }, 3)).toBe(
      SPACE_VARIANTS_RETRY_MS
    );
  });

  it('a space on Soty’s standard pictures draws none: the agent renders the end frame itself', async () => {
    // Beta acceptance 2026-11-28: a new R2 space has no pictures of its own, its effective settings
    // say `automaticEndFrame`, and the page asked draw_restitch_screens anyway, which answered
    // RESTITCH_POOL_EMPTY: no variation of an R2 catalog could start in a fresh space.
    const automatic = { ...defaults, startEnabled: false, automaticEndFrame: true };
    const f = deps();
    vi.mocked(f.deps.run).mockImplementation(
      async ({ index }) => ({ ...runAnswer(index), defaults: automatic }) as never
    );
    await runSpaceCatalogVariants(input(), f.deps);
    expect(f.deps.prepareScreens).not.toHaveBeenCalled();
    expect(vi.mocked(f.deps.process).mock.calls[0]![0].options).toEqual({
      defaults: automatic,
      prepared: null,
      screens: [],
      teamId: TEAM
    });
  });

  it('a set that emptied during the work gets Soty’s standard ending, as on the server', async () => {
    const draw = vi.fn(async () => {
      throw new TeamApiError('RESTITCH_POOL_EMPTY', false);
    });
    const f = deps({
      prepareScreens: (teamId, known) =>
        prepareVariantScreens(teamId, known, {
          draw,
          grant: vi.fn() as never,
          capable: async () => 'yes'
        })
    });
    expect(await runSpaceCatalogVariants({ ...input(), count: 1 }, f.deps)).toEqual({
      kind: 'done'
    });
    expect(vi.mocked(f.deps.process).mock.calls[0]![0].options).toEqual({
      defaults: {
        ...defaults,
        startEnabled: false,
        endEnabled: true,
        automaticEndFrame: true,
        startImageIds: [],
        endImageIds: [],
        builtin: { version: 1, start: true, end: true }
      },
      prepared: null,
      screens: [],
      teamId: TEAM
    });
  });

  it('a redraw that finds nothing left still stops: the pictures were refused', async () => {
    const picture = { slot: 'end', materialId: 'p', checksum: 'c' };
    const draw = vi.fn(async (_team: string, options?: { exclude?: readonly string[] }) => {
      if (options?.exclude?.length) throw new TeamApiError('RESTITCH_POOL_EMPTY', false);
      return { sourceMode: 'drive', screens: [picture] } as never;
    });
    await expect(
      prepareVariantScreens(TEAM, defaults as never, {
        draw,
        refusals: async () => [picture] as never,
        grant: vi.fn() as never,
        capable: async () => 'yes'
      })
    ).rejects.toMatchObject({ code: 'RESTITCH_POOL_EMPTY' });
  });

  it('syncs the owner’s library first when the space draws no pool pictures', async () => {
    const f = deps({ prepareScreens: vi.fn(async () => ({ kind: 'legacy' as const })) });
    await runSpaceCatalogVariants({ ...input(), count: 1 }, f.deps);
    expect(f.deps.ensureImages).toHaveBeenCalledWith(TEAM, defaults);
    expect(vi.mocked(f.deps.process).mock.calls[0]![0].options).toEqual({
      defaults,
      prepared: null
    });
  });
});

describe('handing an R2 Launch’s variations to this computer’s Soty (T119)', () => {
  const OTHER = '05797000-0000-4000-8000-000000000003';
  it('makes every set of the Launch in turn, one machine per variation', async () => {
    const f = deps({
      run: vi.fn(async ({ setId, index }) =>
        setId === OTHER && index === 0
          ? { state: 'background' as const, index }
          : { ...runAnswer(index), operationId: setId === SET ? op(index) : op(index, 2) }
      ) as never
    });
    const outcome = await runSpaceVariantSets(
      {
        teamId: TEAM,
        sets: [
          { setId: SET, count: 2 },
          { setId: OTHER, count: 2 }
        ],
        signal: new AbortController().signal
      },
      f.deps
    );
    // The variation background work holds is left to it; the page looks again later.
    expect(outcome).toEqual({ kind: 'waiting' });
    expect(f.made).toEqual([op(0), op(1), op(1, 2)]);
    expect(vi.mocked(f.deps.run).mock.calls.map(([call]) => [call.setId, call.index])).toEqual([
      [SET, 0],
      [SET, 1],
      [OTHER, 0],
      [OTHER, 1]
    ]);
  });

  it('stops at the first set this computer cannot make', async () => {
    const away = deps({
      agent: vi.fn(async () => ({ restitch: 'unreachable' as const, together: false }))
    });
    expect(
      await runSpaceVariantSets(
        {
          teamId: TEAM,
          sets: [
            { setId: SET, count: 1 },
            { setId: OTHER, count: 1 }
          ],
          signal: new AbortController().signal
        },
        away.deps
      )
    ).toEqual({ kind: 'stopped', code: SPACE_VARIANTS_UNREACHABLE });
    // Asked once per pass (and its quick repeats), not once per set.
    expect(away.deps.agent).toHaveBeenCalledTimes(1 + SPACE_VARIANTS_REACH_RETRY_MS.length);
    expect(away.deps.run).not.toHaveBeenCalled();
  });

  it('hands over only an R2 generation’s unfinished sets while it prepares', () => {
    const generation = (state: string, video: Record<string, unknown> | null) =>
      ({ id: 'g', state, videoGeneration: video }) as never;
    const video = {
      setId: SET,
      requestedCount: 3,
      registeredCount: 1,
      state: 'preparing',
      spaceSets: [
        { setId: SET, requestedCount: 2, registeredCount: 2 },
        { setId: OTHER, requestedCount: 1, registeredCount: 0 }
      ]
    };
    expect(spaceLaunchVariantSets(generation('accepted', video))).toEqual([
      { setId: OTHER, count: 1 }
    ]);
    // A Drive generation names no space sets; a canceled or finished one hands nothing over.
    expect(
      spaceLaunchVariantSets(generation('accepted', { ...video, spaceSets: undefined }))
    ).toEqual([]);
    expect(spaceLaunchVariantSets(generation('cancel_requested', video))).toEqual([]);
    expect(spaceLaunchVariantSets(generation('accepted', { ...video, state: 'ready' }))).toEqual(
      []
    );
    expect(spaceLaunchVariantSets(generation('accepted', null))).toEqual([]);
  });
});

/**
 * Several variations with the agent at once. A fake agent that holds every run until the test
 * lets it go shows which runs are with it together.
 */
function heldAgent(overrides: Partial<SpaceCatalogVariantsDeps> = {}) {
  const held = new Map<string, (failure?: Error) => void>();
  const order: string[] = [];
  let peak = 0;
  let asks = 0;
  let peakAsks = 0;
  const f = deps({
    agent: vi.fn(async () => ({ restitch: 'yes' as const, together: true })),
    run: vi.fn(async ({ setId, index }) => {
      asks += 1;
      peakAsks = Math.max(peakAsks, asks);
      await Promise.resolve();
      asks -= 1;
      return { ...runAnswer(index), operationId: `${setId}#${index}` };
    }) as never,
    process: vi.fn(
      request =>
        new Promise((resolve, reject) => {
          order.push(request.operationId);
          held.set(request.operationId, failure => {
            held.delete(request.operationId);
            if (failure) reject(failure);
            else resolve({ operationId: request.operationId, state: 'succeeded', materialId: 'o' });
          });
          peak = Math.max(peak, held.size);
        })
    ) as never,
    ...overrides
  });
  return {
    deps: f.deps,
    held,
    order,
    peak: () => peak,
    peakAsks: () => peakAsks,
    /** Lets the promise jobs of the pass run until it is waiting on the agent again. */
    settle: async () => {
      for (let turn = 0; turn < 200; turn++) await Promise.resolve();
    }
  };
}

describe('handing several variations to the agent at once', () => {
  const A = '05797000-0000-4000-8000-00000000000a';
  const B = '05797000-0000-4000-8000-00000000000b';
  const pass = (sets: SpaceVariantSetWork[] | (() => SpaceVariantSetWork[])) => ({
    teamId: TEAM,
    sets,
    signal: new AbortController().signal
  });

  it('keeps three with the agent, set by set, and asks the server for one run at a time', async () => {
    const agent = heldAgent();
    const done = runSpaceVariantSets(
      pass([
        { setId: A, count: 4 },
        { setId: B, count: 2 }
      ]),
      agent.deps
    );
    await agent.settle();
    // The first three are of one video: they share its download and its prepared body.
    expect([...agent.held.keys()]).toEqual([`${A}#0`, `${A}#1`, `${A}#2`]);
    agent.held.get(`${A}#1`)!();
    await agent.settle();
    expect([...agent.held.keys()]).toEqual([`${A}#0`, `${A}#2`, `${A}#3`]);
    agent.held.get(`${A}#0`)!();
    agent.held.get(`${A}#2`)!();
    await agent.settle();
    expect([...agent.held.keys()]).toEqual([`${A}#3`, `${B}#0`, `${B}#1`]);
    for (const release of [...agent.held.values()]) release();
    expect(await done).toEqual({ kind: 'done' });
    expect(agent.order).toEqual([`${A}#0`, `${A}#1`, `${A}#2`, `${A}#3`, `${B}#0`, `${B}#1`]);
    expect(agent.peak()).toBe(SPACE_VARIANTS_TOGETHER);
    // Opening a run makes the «Restitched» folder on first use and reserves the output's name.
    expect(agent.peakAsks()).toBe(1);
  });

  it('closes none of the runs Soty held when it went away, and opens no other', async () => {
    const agent = heldAgent();
    const done = runSpaceVariantSets(pass([{ setId: A, count: 5 }]), agent.deps);
    await agent.settle();
    expect(agent.held.size).toBe(SPACE_VARIANTS_TOGETHER);
    // The agent is killed: every run in its hands loses its connection at the same moment.
    for (const drop of [...agent.held.values()]) drop(new Error('CONNECTION_FAILED'));
    expect(await done).toEqual({ kind: 'stopped', code: SPACE_VARIANTS_UNREACHABLE });
    expect(agent.deps.cancel).not.toHaveBeenCalled();
    // The three it held and not a fourth: none of the lanes went on to the next variation.
    expect(agent.order).toEqual([`${A}#0`, `${A}#1`, `${A}#2`]);
    expect(agent.deps.run).toHaveBeenCalledTimes(SPACE_VARIANTS_TOGETHER);
  });

  it('gives an agent from before the capability one variation at a time', async () => {
    const agent = heldAgent({
      agent: vi.fn(async () => ({ restitch: 'yes' as const, together: false }))
    });
    const done = runSpaceVariantSets(pass([{ setId: A, count: 3 }]), agent.deps);
    for (const id of [`${A}#0`, `${A}#1`, `${A}#2`]) {
      await agent.settle();
      // Its findings were one slot for all runs: two videos at once could swap them.
      expect([...agent.held.keys()]).toEqual([id]);
      agent.held.get(id)!();
    }
    expect(await done).toEqual({ kind: 'done' });
    expect(agent.peak()).toBe(1);
  });

  it('opens no more runs once one says this computer cannot make them', async () => {
    const agent = heldAgent();
    const done = runSpaceVariantSets(pass([{ setId: A, count: 6 }]), agent.deps);
    await agent.settle();
    agent.held.get(`${A}#0`)!(Object.assign(new Error('x'), { code: 'DISK_FULL' }));
    await agent.settle();
    // The two already with the agent go on; nothing new joins them.
    expect([...agent.held.keys()]).toEqual([`${A}#1`, `${A}#2`]);
    for (const release of [...agent.held.values()]) release();
    expect(await done).toEqual({ kind: 'stopped', code: 'DISK_FULL' });
    expect(agent.order).toHaveLength(3);
    expect(agent.deps.cancel).not.toHaveBeenCalled();
  });

  it('takes the next variation from the list as it is when a lane is free', async () => {
    const agent = heldAgent();
    let list: SpaceVariantSetWork[] = [{ setId: A, count: 1 }];
    const done = runSpaceVariantSets(
      pass(() => list),
      agent.deps
    );
    await agent.settle();
    expect([...agent.held.keys()]).toEqual([`${A}#0`]);
    // A second video joins while the first is being made; the made one leaves the list.
    list = [{ setId: B, count: 3 }];
    agent.held.get(`${A}#0`)!();
    await agent.settle();
    // Every lane is back at work, not only the one that was busy.
    expect([...agent.held.keys()]).toEqual([`${B}#0`, `${B}#1`, `${B}#2`]);
    for (const release of [...agent.held.values()]) release();
    expect(await done).toEqual({ kind: 'done' });
  });

  it('waits for a run of its own to end when the server still refuses a held name', async () => {
    // A server from before the fix refuses the second variation of one video NAME_CONFLICT
    // while the first holds the name. That is not a stop: the name frees when the run ends.
    const agent = heldAgent();
    let refusals = 0;
    let firstEnded = false;
    vi.mocked(agent.deps.run).mockImplementation(async ({ setId, index }) => {
      if (index > 0 && !firstEnded) {
        refusals += 1;
        throw Object.assign(new Error('x'), { code: 'NAME_CONFLICT' });
      }
      return { ...runAnswer(index), operationId: `${setId}#${index}` } as never;
    });
    const done = runSpaceVariantSets(pass([{ setId: A, count: 2 }]), agent.deps);
    await agent.settle();
    expect([...agent.held.keys()]).toEqual([`${A}#0`]);
    expect(refusals).toBe(1);
    firstEnded = true;
    agent.held.get(`${A}#0`)!();
    await agent.settle();
    expect([...agent.held.keys()]).toEqual([`${A}#1`]);
    agent.held.get(`${A}#1`)!();
    expect(await done).toEqual({ kind: 'done' });
    // With nothing of its own in the way the refusal is what it was: a stop.
    const alone = heldAgent({
      run: vi.fn(async () => {
        throw Object.assign(new Error('x'), { code: 'NAME_CONFLICT' });
      }) as never
    });
    expect(await runSpaceVariantSets(pass([{ setId: A, count: 2 }]), alone.deps)).toEqual({
      kind: 'stopped',
      code: 'NAME_CONFLICT'
    });
  });
});

describe('the page’s runner of passes', () => {
  const A = '05797000-0000-4000-8000-00000000000a';
  const B = '05797000-0000-4000-8000-00000000000b';
  const C = '05797000-0000-4000-8000-00000000000c';
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  function mount(agent: ReturnType<typeof heldAgent>, sets: SpaceVariantSetWork[]) {
    const onMade = vi.fn();
    const onStopped = vi.fn();
    const hook = renderHook(
      (props: { active: boolean; sets: SpaceVariantSetWork[] }) =>
        useSpaceCatalogVariantRunner({
          active: props.active,
          teamId: TEAM,
          sets: props.sets,
          onMade,
          onStopped,
          deps: agent.deps
        }),
      { initialProps: { active: true, sets } }
    );
    const settle = () => act(() => agent.settle());
    return { hook, onMade, onStopped, settle };
  }

  it('never starts a second pass beside the first when the list changes', async () => {
    const agent = heldAgent();
    const one = (setId: string) => ({ setId, count: 1 });
    const page = mount(agent, [one(A), one(B), one(C)]);
    await page.settle();
    expect([...agent.held.keys()]).toEqual([`${A}#0`, `${B}#0`, `${C}#0`]);
    // The first is made and leaves the list. The pass used to be left and begun again here:
    // the agent answered "already making" for the two still with it, and each restart would
    // now add three runs of its own.
    await act(async () => agent.held.get(`${A}#0`)!());
    page.hook.rerender({ active: true, sets: [one(B), one(C)] });
    await page.settle();
    expect([...agent.held.keys()]).toEqual([`${B}#0`, `${C}#0`]);
    expect(agent.order).toEqual([`${A}#0`, `${B}#0`, `${C}#0`]);
    expect(agent.deps.agent).toHaveBeenCalledTimes(1);
    expect(page.onMade).toHaveBeenCalledTimes(1);
    await act(async () => {
      for (const release of [...agent.held.values()]) release();
    });
    await page.settle();
    expect(agent.peak()).toBe(3);
  });

  it('gives a free lane the sets that join the list, without waiting for another lane', async () => {
    // perf-bench, 2026-12-07 (five catalogs of one video): the server admitted the rows a few
    // seconds apart. The pass began with two sets; three more joined 0.3 s later, and their
    // variations started twelve seconds on, when the first one ended — a lane idle all the time.
    const D = '05797000-0000-4000-8000-00000000000d';
    const E = '05797000-0000-4000-8000-00000000000e';
    const agent = heldAgent();
    const one = (setId: string) => ({ setId, count: 1 });
    const page = mount(agent, [one(A), one(B)]);
    await page.settle();
    expect([...agent.held.keys()]).toEqual([`${A}#0`, `${B}#0`]);
    page.hook.rerender({ active: true, sets: [one(A), one(B), one(C), one(D), one(E)] });
    await page.settle();
    // The third lane takes one at once, and no more than the three lanes are ever with Soty.
    expect([...agent.held.keys()]).toEqual([`${A}#0`, `${B}#0`, `${C}#0`]);
    // The same pass: it was not left and begun again to see the change.
    expect(agent.deps.agent).toHaveBeenCalledTimes(1);
    await act(async () => agent.held.get(`${A}#0`)!());
    page.hook.rerender({ active: true, sets: [one(B), one(C), one(D), one(E)] });
    await page.settle();
    expect([...agent.held.keys()]).toEqual([`${B}#0`, `${C}#0`, `${D}#0`]);
    await act(async () => {
      for (const release of [...agent.held.values()]) release();
    });
    await page.settle();
    await act(async () => {
      for (const release of [...agent.held.values()]) release();
    });
    await page.settle();
    expect(agent.order).toEqual([`${A}#0`, `${B}#0`, `${C}#0`, `${D}#0`, `${E}#0`]);
    expect(agent.peak()).toBe(SPACE_VARIANTS_TOGETHER);
    expect(agent.deps.agent).toHaveBeenCalledTimes(1);
  });

  it('starts the next pass at once for a list that changed after the last one ended', async () => {
    const agent = heldAgent();
    const page = mount(agent, [{ setId: A, count: 1 }]);
    await page.settle();
    await act(async () => agent.held.get(`${A}#0`)!());
    await page.settle();
    expect(agent.deps.agent).toHaveBeenCalledTimes(1);
    page.hook.rerender({ active: true, sets: [{ setId: B, count: 1 }] });
    await page.settle();
    expect([...agent.held.keys()]).toEqual([`${B}#0`]);
    expect(agent.deps.agent).toHaveBeenCalledTimes(2);
  });

  it('looks for an agent that is not there after 2 s, 4 s, … and says so quietly each time', async () => {
    vi.useFakeTimers();
    const agent = heldAgent({
      agent: vi.fn(async () => ({ restitch: 'unreachable' as const, together: false }))
    });
    const page = mount(agent, [{ setId: A, count: 1 }]);
    const looksPerPass = 1 + SPACE_VARIANTS_REACH_RETRY_MS.length;
    await page.settle();
    expect(agent.deps.agent).toHaveBeenCalledTimes(looksPerPass);
    expect(page.onStopped).toHaveBeenLastCalledWith(SPACE_VARIANTS_UNREACHABLE);
    await act(() => vi.advanceTimersByTimeAsync(1999));
    expect(agent.deps.agent).toHaveBeenCalledTimes(looksPerPass);
    await act(() => vi.advanceTimersByTimeAsync(1));
    await page.settle();
    expect(agent.deps.agent).toHaveBeenCalledTimes(2 * looksPerPass);
    await act(() => vi.advanceTimersByTimeAsync(3999));
    expect(agent.deps.agent).toHaveBeenCalledTimes(2 * looksPerPass);
    await act(() => vi.advanceTimersByTimeAsync(1));
    await page.settle();
    expect(agent.deps.agent).toHaveBeenCalledTimes(3 * looksPerPass);
  });

  it('hands the same runs over again two seconds after Soty went away, and closes none', async () => {
    vi.useFakeTimers();
    const agent = heldAgent();
    const page = mount(agent, [{ setId: A, count: 2 }]);
    await page.settle();
    expect([...agent.held.keys()]).toEqual([`${A}#0`, `${A}#1`]);
    await act(async () => {
      for (const drop of [...agent.held.values()]) drop(new Error('CONNECTION_FAILED'));
    });
    await page.settle();
    // Said as an agent that is not there is said: quietly, with the next look two seconds away.
    expect(page.onStopped).toHaveBeenLastCalledWith(SPACE_VARIANTS_UNREACHABLE);
    expect(agent.held.size).toBe(0);
    // The screen is told nothing yet: an agent that restarts is back before it would matter.
    expect(page.hook.result.current).toBe(false);
    await act(() => vi.advanceTimersByTimeAsync(1999));
    expect(agent.held.size).toBe(0);
    expect(page.hook.result.current).toBe(false);
    // Soty is back by then (it was a restart): the runs it lost are the runs it gets.
    await act(() => vi.advanceTimersByTimeAsync(1));
    await page.settle();
    expect([...agent.held.keys()]).toEqual([`${A}#0`, `${A}#1`]);
    // It answered within the five seconds: the screen never said it waited, and will not say
    // it later for that restart either.
    expect(page.hook.result.current).toBe(false);
    await act(() => vi.advanceTimersByTimeAsync(SPACE_VARIANTS_AWAY_PATIENCE_MS));
    expect(page.hook.result.current).toBe(false);
    await act(async () => {
      for (const release of [...agent.held.values()]) release();
    });
    await page.settle();
    expect(agent.order).toEqual([`${A}#0`, `${A}#1`, `${A}#0`, `${A}#1`]);
    expect(agent.deps.cancel).not.toHaveBeenCalled();
  });

  it('says the page waits for Soty until a pass reaches it, and forgets it with the creation', async () => {
    vi.useFakeTimers();
    let there = false;
    const agent = heldAgent({
      agent: vi.fn(async () =>
        there
          ? { restitch: 'yes' as const, together: true }
          : { restitch: 'unreachable' as const, together: false }
      )
    });
    const page = mount(agent, [{ setId: A, count: 1 }]);
    // Before the first pass has its answer nothing is known, and nothing is said.
    expect(page.hook.result.current).toBe(false);
    await page.settle();
    // Soty is not running on this computer. For five seconds that may still be a restart.
    expect(page.hook.result.current).toBe(false);
    expect(agent.held.size).toBe(0);
    await act(() => vi.advanceTimersByTimeAsync(2000));
    await page.settle();
    expect(page.hook.result.current).toBe(false);
    await act(() => vi.advanceTimersByTimeAsync(SPACE_VARIANTS_AWAY_PATIENCE_MS - 2001));
    expect(page.hook.result.current).toBe(false);
    // Five seconds without it: the screen is to say it waits, not «0 of 1».
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(page.hook.result.current).toBe(true);
    await act(() => vi.advanceTimersByTimeAsync(1000));
    await page.settle();
    expect(page.hook.result.current).toBe(true);
    // The creation is closed: what was learned about Soty is not carried to the next one.
    page.hook.rerender({ active: false, sets: [{ setId: A, count: 1 }] });
    expect(page.hook.result.current).toBe(false);
    there = true;
    page.hook.rerender({ active: true, sets: [{ setId: A, count: 1 }] });
    expect(page.hook.result.current).toBe(false);
    await page.settle();
    expect([...agent.held.keys()]).toEqual([`${A}#0`]);
    expect(page.hook.result.current).toBe(false);
  });

  it('says nothing for an agent that is back when the pass asks at the fifth second', async () => {
    // The real pauses: a pass that finds no Soty asks again 1 s and 2 s later, and the next
    // pass begins 2 s after it. So the second pass asks for the last time five seconds after
    // Soty went — exactly when the page would start saying that it waits. Read off the clock,
    // an agent that had restarted by then made the note come and go within the second.
    vi.useFakeTimers();
    let there = true;
    const agent = heldAgent({
      agent: vi.fn(async () =>
        there
          ? { restitch: 'yes' as const, together: true }
          : { restitch: 'unreachable' as const, together: false }
      ),
      pause: vi.fn((ms: number) => new Promise<undefined>(done => setTimeout(done, ms)))
    });
    const page = mount(agent, [{ setId: A, count: 1 }]);
    await page.settle();
    expect([...agent.held.keys()]).toEqual([`${A}#0`]);
    there = false;
    await act(async () => agent.held.get(`${A}#0`)!(new Error('CONNECTION_FAILED')));
    await page.settle();
    expect(page.onStopped).toHaveBeenLastCalledWith(SPACE_VARIANTS_UNREACHABLE);
    // 2 s: the second pass begins, and asks. (A step of its own: the pass begins when the
    // act that fired its timer is over.)
    await act(() => vi.advanceTimersByTimeAsync(2000));
    await page.settle();
    // 3 s: it asks again. Soty starts a second later.
    await act(() => vi.advanceTimersByTimeAsync(2000));
    await page.settle();
    expect(agent.deps.agent).toHaveBeenCalledTimes(3);
    expect(agent.held.size).toBe(0);
    there = true;
    // 4 999 ms: the pass is waiting to ask for the last time.
    await act(() => vi.advanceTimersByTimeAsync(999));
    expect(agent.deps.agent).toHaveBeenCalledTimes(3);
    expect(page.hook.result.current).toBe(false);
    // 5 000 ms: the clock says five seconds, and the pass's last question is on its way.
    // Nothing is rendered on the clock's word…
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(page.hook.result.current).toBe(false);
    // …the pass answers for itself: Soty is there, and the run it lost is the run it gets.
    await page.settle();
    expect([...agent.held.keys()]).toEqual([`${A}#0`]);
    expect(page.hook.result.current).toBe(false);
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(page.hook.result.current).toBe(false);
  });

  it('says the page waits when the pass that asks at the fifth second finds no Soty either', async () => {
    vi.useFakeTimers();
    let there = true;
    const agent = heldAgent({
      agent: vi.fn(async () =>
        there
          ? { restitch: 'yes' as const, together: true }
          : { restitch: 'unreachable' as const, together: false }
      ),
      pause: vi.fn((ms: number) => new Promise<undefined>(done => setTimeout(done, ms)))
    });
    const page = mount(agent, [{ setId: A, count: 1 }]);
    await page.settle();
    there = false;
    await act(async () => agent.held.get(`${A}#0`)!(new Error('CONNECTION_FAILED')));
    await page.settle();
    const away = { kind: 'stopped', code: SPACE_VARIANTS_UNREACHABLE } as const;
    // 2 s: the second pass begins; it asks at 2 s, 3 s and 5 s.
    await act(() => vi.advanceTimersByTimeAsync(spaceVariantsRetryMs(away, 1)));
    await page.settle();
    await act(() => vi.advanceTimersByTimeAsync(2999));
    await page.settle();
    expect(agent.deps.agent).toHaveBeenCalledTimes(3);
    expect(page.hook.result.current).toBe(false);
    // 5 000 ms: its last question is not answered either, and with that the page waits.
    await act(() => vi.advanceTimersByTimeAsync(1));
    await page.settle();
    expect(agent.deps.agent).toHaveBeenCalledTimes(4);
    expect(page.hook.result.current).toBe(true);
    // It stays said while the passes go on…
    await act(() => vi.advanceTimersByTimeAsync(spaceVariantsRetryMs(away, 2)));
    await page.settle();
    await act(() => vi.advanceTimersByTimeAsync(3000));
    await page.settle();
    expect(agent.deps.agent).toHaveBeenCalledTimes(7);
    expect(page.hook.result.current).toBe(true);
    // …and goes the moment one of them reaches Soty.
    there = true;
    await act(() => vi.advanceTimersByTimeAsync(spaceVariantsRetryMs(away, 3)));
    await page.settle();
    expect([...agent.held.keys()]).toEqual([`${A}#0`]);
    expect(page.hook.result.current).toBe(false);
  });

  it('takes its next look the moment the page is linked to Soty again, not at its turn', async () => {
    // perf-bench, 2026-12-07: Soty was killed and started again while a batch was being made.
    // Its first run came 34 s and 54 s after it started: a pass that asked between the restart
    // and the page's re-pairing was answered 401, and the next pass was twenty-three seconds
    // away. The page's link to Soty knows the moment it is whole again, and says so.
    vi.useFakeTimers();
    let there = false;
    const agent = heldAgent({
      agent: vi.fn(async () =>
        there
          ? { restitch: 'yes' as const, together: true }
          : { restitch: 'unreachable' as const, together: false }
      )
    });
    const page = mount(agent, [{ setId: A, count: 1 }]);
    const looksPerPass = 1 + SPACE_VARIANTS_REACH_RETRY_MS.length;
    await page.settle();
    await act(() => vi.advanceTimersByTimeAsync(2000));
    await page.settle();
    await act(() => vi.advanceTimersByTimeAsync(4000));
    await page.settle();
    // Three passes found no Soty; the fourth is five seconds away.
    expect(agent.deps.agent).toHaveBeenCalledTimes(3 * looksPerPass);
    await act(() => vi.advanceTimersByTimeAsync(1000));
    expect(agent.deps.agent).toHaveBeenCalledTimes(3 * looksPerPass);
    there = true;
    await act(async () => reportAgentLinked());
    await page.settle();
    expect([...agent.held.keys()]).toEqual([`${A}#0`]);
    expect(agent.deps.agent).toHaveBeenCalledTimes(3 * looksPerPass + 1);
    // The wait that was cut short begins no second pass beside this one, and a link reported
    // while a pass is with Soty begins none either.
    await act(async () => reportAgentLinked());
    await act(() => vi.advanceTimersByTimeAsync(SPACE_VARIANTS_RETRY_MS));
    await page.settle();
    expect(agent.deps.agent).toHaveBeenCalledTimes(3 * looksPerPass + 1);
    expect(agent.order).toEqual([`${A}#0`]);
  });

  it('looks every thirty seconds in a tab nobody sees, and at once when the tab is shown', async () => {
    // Every five seconds is for a person in front of the page. A tab left in the background
    // with no Soty on the computer would go on asking like that for hours.
    vi.useFakeTimers();
    let seen: DocumentVisibilityState = 'hidden';
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => seen });
    const turn = (to: DocumentVisibilityState) =>
      act(async () => {
        seen = to;
        document.dispatchEvent(new Event('visibilitychange'));
      });
    try {
      const agent = heldAgent({
        agent: vi.fn(async () => ({ restitch: 'unreachable' as const, together: false }))
      });
      const page = mount(agent, [{ setId: A, count: 1 }]);
      const looksPerPass = 1 + SPACE_VARIANTS_REACH_RETRY_MS.length;
      await page.settle();
      expect(agent.deps.agent).toHaveBeenCalledTimes(looksPerPass);
      await act(() => vi.advanceTimersByTimeAsync(SPACE_VARIANTS_HIDDEN_RETRY_MS - 1));
      expect(agent.deps.agent).toHaveBeenCalledTimes(looksPerPass);
      await act(() => vi.advanceTimersByTimeAsync(1));
      await page.settle();
      expect(agent.deps.agent).toHaveBeenCalledTimes(2 * looksPerPass);
      // Ten seconds into the next wait the person comes back to the tab.
      await act(() => vi.advanceTimersByTimeAsync(10_000));
      await turn('visible');
      await page.settle();
      expect(agent.deps.agent).toHaveBeenCalledTimes(3 * looksPerPass);
      // Seen, the page looks closely again…
      await act(() => vi.advanceTimersByTimeAsync(SPACE_VARIANTS_UNREACHABLE_RETRY_MAX_MS));
      await page.settle();
      expect(agent.deps.agent).toHaveBeenCalledTimes(4 * looksPerPass);
      // …and hiding the tab starts no look of its own.
      await turn('hidden');
      await page.settle();
      expect(agent.deps.agent).toHaveBeenCalledTimes(4 * looksPerPass);
    } finally {
      delete (document as unknown as Record<string, unknown>).visibilityState;
    }
  });

  it('starts its waits short again after a link, and hears nothing once the creation is closed', async () => {
    vi.useFakeTimers();
    const agent = heldAgent({
      agent: vi.fn(async () => ({ restitch: 'unreachable' as const, together: false }))
    });
    const page = mount(agent, [{ setId: A, count: 1 }]);
    const looksPerPass = 1 + SPACE_VARIANTS_REACH_RETRY_MS.length;
    await page.settle();
    await act(() => vi.advanceTimersByTimeAsync(2000));
    await page.settle();
    await act(() => vi.advanceTimersByTimeAsync(4000));
    await page.settle();
    expect(agent.deps.agent).toHaveBeenCalledTimes(3 * looksPerPass);
    // Linked, and gone again before the pass asked (Soty quit as it started).
    await act(async () => reportAgentLinked());
    await page.settle();
    expect(agent.deps.agent).toHaveBeenCalledTimes(4 * looksPerPass);
    // The next look is two seconds away, as after the first pass that found nothing.
    await act(() => vi.advanceTimersByTimeAsync(1999));
    expect(agent.deps.agent).toHaveBeenCalledTimes(4 * looksPerPass);
    await act(() => vi.advanceTimersByTimeAsync(1));
    await page.settle();
    expect(agent.deps.agent).toHaveBeenCalledTimes(5 * looksPerPass);
    // The creation is closed: a link is nothing to it.
    page.hook.rerender({ active: false, sets: [{ setId: A, count: 1 }] });
    await act(async () => reportAgentLinked());
    await act(() => vi.advanceTimersByTimeAsync(SPACE_VARIANTS_RETRY_MS));
    await page.settle();
    expect(agent.deps.agent).toHaveBeenCalledTimes(5 * looksPerPass);
  });

  it('opens no run after the creation is no longer shown, and lets the ones in flight end', async () => {
    const agent = heldAgent();
    const sets = [{ setId: A, count: 5 }];
    const page = mount(agent, sets);
    await page.settle();
    expect(agent.held.size).toBe(3);
    page.hook.rerender({ active: false, sets });
    await act(async () => {
      for (const release of [...agent.held.values()]) release();
    });
    await page.settle();
    expect(agent.order).toHaveLength(3);
    // Shown again: a new pass, and only after the old one has let go of the agent.
    page.hook.rerender({ active: true, sets });
    await page.settle();
    expect(agent.deps.agent).toHaveBeenCalledTimes(2);
    expect(agent.held.size).toBe(3);
  });
});

describe('086: the video tail on the page own run', () => {
  it('asks for candidates only of an agent that can cut a tail, and hands them on', async () => {
    const video = {
      source: 'global' as const,
      id: 'v1',
      contentId: 'c'.repeat(43),
      sizeBytes: 1000,
      durationSeconds: 30,
      transfer: { transferUrl: 'https://x.test/tail', grant: grant('tail_range') }
    };
    for (const tailVideo of [true, false]) {
      const { deps: d } = deps({
        agent: vi.fn(async () => ({ restitch: 'yes' as const, together: false, tailVideo })),
        run: vi.fn(async ({ index }) => ({
          ...runAnswer(index),
          tailVideos: tailVideo ? [video] : []
        })) as never
      });
      await runSpaceCatalogVariants({ ...input(), count: 1 }, d);
      const asked = (d.run as ReturnType<typeof vi.fn>).mock.calls[0]![0];
      if (tailVideo) expect(asked.tailVideo).toBe(1);
      else expect(asked).not.toHaveProperty('tailVideo');
      const options = (d.process as ReturnType<typeof vi.fn>).mock.calls[0]![0].options;
      if (tailVideo) expect(options.tailVideos).toEqual([video]);
      else expect(options).not.toHaveProperty('tailVideos');
    }
  });
});
