/* eslint-disable @typescript-eslint/ban-ts-comment */
// @ts-nocheck
import { globalImageFixture } from './fixtures/catalog-global.js';
import { ScheduleSim } from './support/schedule-sim';
import { describe, expect, it, vi } from 'vitest';
import yauzl from 'yauzl';
import { TeamFunctionError } from '../supabase/functions/_shared/errors.js';
import { catalogIdsOf } from '../supabase/functions/_shared/catalog-updater.js';
import {
  classifyCatalogReadback,
  parseClaimedCatalog,
  grownCount,
  productCountCap,
  runCatalogUpdaterTick,
  type CatalogUpdaterDeps
} from '../supabase/functions/catalog-updater/worker.js';

describe('Drive write reconciliation', () => {
  const file = {
    id: 'sheet',
    trashed: false,
    mimeType: 'application/vnd.google-apps.spreadsheet',
    version: '8',
    appProperties: {} as Record<string, string>
  };
  const expected = { fileId: 'sheet', marker: 'attempt', baselineVersion: '7' };
  it('accepts only the matching private marker as delivered', () => {
    expect(
      classifyCatalogReadback(
        { ...file, appProperties: { sotyCatalogAttempt: 'attempt' } },
        expected
      )
    ).toBe('delivered');
    expect(
      classifyCatalogReadback({ ...file, appProperties: { sotyCatalogAttempt: 'other' } }, expected)
    ).toBe('inconclusive');
  });
  it('permits replay only when Drive still has the baseline version', () => {
    expect(classifyCatalogReadback({ ...file, version: '7' }, expected)).toBe('unchanged');
    expect(classifyCatalogReadback(file, { ...expected, baselineVersion: null })).toBe(
      'inconclusive'
    );
    expect(classifyCatalogReadback({ ...file, trashed: true, version: '7' }, expected)).toBe(
      'inconclusive'
    );
  });
});

/**
 * Feature 023: one tick of the scheduled worker, with the database, Drive and the clock replaced by
 * recording fakes. What must hold: each claimed sheet is written once with its IDs one update on;
 * one sheet's failure is retried on its own and never stops the rest; a lost lease is not treated as
 * a failure; the time budget stops further claims.
 */

function claimedRow(id: string, overrides: Record<string, unknown> = {}) {
  return {
    catalog_material_id: id,
    team_id: 'team',
    attempts: 1,
    update_count: 0,
    product_count: 3,
    source_link: 'https://offer.example.test/?sub=1',
    video_link: 'https://drive.google.com/file/d/video/view?usp=sharing',
    settings_snapshot: {
      title: 'Polo',
      description: 'Knit',
      price: 10,
      imageLink: 'https://img.example.test/a.png'
    },
    drive_file_id: `drive-${id}`,
    resource_key: null,
    credential_id: 'cred',
    ...overrides
  };
}

function zipEntry(bytes: Uint8Array, name: string): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    yauzl.fromBuffer(Buffer.from(bytes), { lazyEntries: true }, (error, zip) => {
      if (error || !zip) return reject(error);
      zip.readEntry();
      zip.on('entry', entry => {
        if (entry.fileName !== name) return zip.readEntry();
        zip.openReadStream(entry, (streamError, stream) => {
          if (streamError || !stream) return reject(streamError);
          const chunks: Buffer[] = [];
          stream.on('data', chunk => chunks.push(chunk as Buffer));
          stream.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
        });
      });
    });
  });
}

/** Column A, resolved through the workbook's shared strings: IDs are text since 024 US21. */
async function sheetIds(bytes: Uint8Array): Promise<string[]> {
  const sheet = await zipEntry(bytes, 'xl/worksheets/sheet1.xml');
  const strings = [
    ...(await zipEntry(bytes, 'xl/sharedStrings.xml')).matchAll(/<si><t[^>]*>([^<]*)<\/t><\/si>/gu)
  ].map(match => match[1]!);
  return [...sheet.matchAll(/<c r="A(\d+)" t="s"><v>(\d+)<\/v><\/c>/gu)]
    .filter(match => Number(match[1]) > 2)
    .map(match => strings[Number(match[2])]!);
}

function setup(
  options: {
    batches?: unknown[][];
    failFor?: Record<string, TeamFunctionError>;
    completeFalse?: string[];
    clockStepMs?: number;
    retired?: unknown[];
    deleteFails?: string[];
    readbackMismatch?: boolean;
    readbackVersion?: string;
  } = {}
) {
  const batches = [...(options.batches ?? [[claimedRow('a'), claimedRow('b')]])];
  let clock = 0;
  const written: Array<{ fileId: string; bytes: Uint8Array }> = [];
  let lastAppProperties: Record<string, string> = {};
  const drive = {
    updateConvertedFile: vi.fn(
      async (input: {
        fileId: string;
        bytes: Uint8Array;
        appProperties?: Record<string, string>;
      }) => {
        const id = input.fileId.replace('drive-', '');
        const failure = options.failFor?.[id];
        if (failure) throw failure;
        lastAppProperties = input.appProperties ?? {};
        written.push({ fileId: input.fileId, bytes: input.bytes });
        return {
          id: input.fileId,
          mimeType: 'application/vnd.google-apps.spreadsheet',
          version: '2',
          trashed: false
        } as never;
      }
    ),
    getFile: vi.fn(
      async (fileId: string) =>
        ({
          id: fileId,
          mimeType: 'application/vnd.google-apps.spreadsheet',
          version: options.readbackVersion ?? (options.readbackMismatch ? '1' : '2'),
          appProperties: options.readbackMismatch ? {} : lastAppProperties,
          trashed: false
        }) as never
    ),
    deleteFile: vi.fn(async (fileId: string) => {
      if ((options.deleteFails ?? []).includes(fileId)) throw new TeamFunctionError('RATE_LIMITED');
      return { deleted: true };
    })
  };
  const deps: CatalogUpdaterDeps = {
    workerId: 'worker',
    openRounds: vi.fn(async () => 1),
    claim: vi.fn(async () => {
      clock += options.clockStepMs ?? 0;
      return batches.shift() ?? [];
    }),
    driveFor: vi.fn(async () => drive),
    progress: vi.fn(async () => true),
    beginWrite: vi.fn(async () => true),
    finishWrite: vi.fn(async () => true),
    recordChanges: vi.fn(async () => true),
    complete: vi.fn(async (id: string) => !(options.completeFalse ?? []).includes(id)),
    retry: vi.fn(async () => true),
    unknown: vi.fn(async () => true),
    markNeedsReauth: vi.fn(async () => undefined),
    claimRetired: vi.fn(async () => options.retired ?? []),
    authorizeCleanup: vi.fn(async () => true),
    forgetCopy: vi.fn(async () => true),
    now: () => clock,
    log: vi.fn()
  };
  return { deps, drive, written };
}

describe('a tick', () => {
  it('accepts the matching delivery marker when Drive conversion advances the version again', async () => {
    const { deps } = setup({ readbackVersion: '3', batches: [[claimedRow('a')]] });
    const result = await runCatalogUpdaterTick(deps, { budgetMs: 8000 });
    expect(result.updated).toBe(1);
    expect(deps.unknown).not.toHaveBeenCalled();
  });
  it('keeps an ambiguous timeout after Drive write unknown without replaying growth', async () => {
    const { deps, drive } = setup({ batches: [[claimedRow('a', { grow_products: true })]] });
    drive.updateConvertedFile = vi.fn(async () => {
      throw new TeamFunctionError('DRIVE_UNAVAILABLE');
    });
    await runCatalogUpdaterTick(deps, { budgetMs: 8000 });
    expect(deps.unknown).toHaveBeenCalledWith('a', 'DRIVE_UNAVAILABLE');
    expect(deps.retry).not.toHaveBeenCalled();
    expect(deps.complete).not.toHaveBeenCalled();
  });
  it('does not confirm success when Drive readback disagrees with the write', async () => {
    const { deps } = setup({ readbackMismatch: true, batches: [[claimedRow('a')]] });
    const summary = await runCatalogUpdaterTick(deps, { budgetMs: 8000 });
    expect(summary).toMatchObject({ updated: 0, failed: 1 });
    expect(deps.complete).not.toHaveBeenCalled();
    expect(deps.recordChanges).not.toHaveBeenCalled();
    expect(deps.beginWrite).toHaveBeenCalledOnce();
    expect(deps.finishWrite).not.toHaveBeenCalled();
    expect(deps.unknown).toHaveBeenCalledWith('a', 'DELIVERY_UNAVAILABLE');
    expect(deps.retry).not.toHaveBeenCalled();
  });
  it('writes original video links and retains the opt-out for later updates', async () => {
    const { deps, written } = setup({
      batches: [[claimedRow('a', { random_link_variation: false })]]
    });
    await runCatalogUpdaterTick(deps, { budgetMs: 8000 });
    expect(deps.recordChanges).toHaveBeenCalledWith(
      'a',
      expect.objectContaining({
        productIds: true,
        linksVaried: false,
        productsAdded: false
      })
    );
    expect(deps.beginWrite).toHaveBeenCalledOnce();
    expect(deps.finishWrite).toHaveBeenCalledWith('a');
    const strings = await zipEntry(written[0]!.bytes, 'xl/sharedStrings.xml');
    expect(strings).toContain('https://drive.google.com/file/d/video/view?usp=sharing');
    expect(strings).not.toContain('?v=');
    expect(deps.complete).toHaveBeenCalledWith(
      'a',
      1,
      null,
      expect.objectContaining({
        snapshot: expect.objectContaining({ randomLinkVariation: false })
      }),
      expect.any(String)
    );
    const snapshot = { ...claimedRow('b').settings_snapshot, randomLinkVariation: false };
    expect(
      parseClaimedCatalog(claimedRow('b', { settings_snapshot: snapshot }))?.randomLinkVariation
    ).toBe(false);
    expect(
      parseClaimedCatalog(
        claimedRow('b', { settings_snapshot: snapshot, random_link_variation: true })
      )?.randomLinkVariation
    ).toBe(true);
  });
  it('081: a round rebuilds every cell; what the sheet editor wrote is one-off', async () => {
    const { deps, written } = setup({ batches: [[claimedRow('a')]] });
    await runCatalogUpdaterTick(deps, { budgetMs: 8000 });
    // The round asks for nothing the editor left and writes the sheet as it builds it.
    expect(Object.keys(deps)).not.toContain('readSheetPins');
    expect(Object.keys(deps)).not.toContain('recordSheetAutos');
    const strings = await zipEntry(written[0]!.bytes, 'xl/sharedStrings.xml');
    expect(strings).toContain('in stock');
    expect(deps.complete).toHaveBeenCalledWith('a', 1, null, expect.anything(), expect.any(String));
  });

  it('shows its stages in order without waiting on them, and never after it writes or completes', async () => {
    const { deps } = setup({ batches: [[claimedRow('a')]] });
    const events: string[] = [];
    vi.mocked(deps.progress).mockImplementation(async (_id, stage) => {
      await new Promise(resolve => setTimeout(resolve, 3));
      events.push(`stage ${stage}`);
      return true;
    });
    const begin = deps.beginWrite;
    deps.beginWrite = vi.fn(async (...args: Parameters<typeof begin>) => {
      events.push('begin');
      return begin(...args);
    });
    const complete = deps.complete;
    deps.complete = vi.fn(async (...args: Parameters<typeof complete>) => {
      events.push('complete');
      return complete(...args);
    });
    await runCatalogUpdaterTick(deps, { budgetMs: 8000 });
    const stages = events.filter(e => e.startsWith('stage ')).map(e => e.slice(6));
    expect(stages).toEqual([
      'preparing',
      'refreshing',
      'building',
      'uploading',
      'verifying',
      'finalizing'
    ]);
    expect(events.indexOf('begin')).toBeGreaterThan(events.indexOf('stage uploading'));
    expect(events.indexOf('complete')).toBe(events.length - 1);
  });

  it('writes each claimed sheet once with its IDs one update on', async () => {
    const { deps, written } = setup({
      batches: [[claimedRow('a'), claimedRow('b', { update_count: 2 })]]
    });
    const summary = await runCatalogUpdaterTick(deps, { budgetMs: 8000 });
    expect(summary).toMatchObject({ rounds: 1, claimed: 2, updated: 2, failed: 0 });
    expect(deps.claim).toHaveBeenCalledWith(3, 300);
    expect(deps.progress).toHaveBeenCalledWith('a', 'preparing');
    expect(deps.progress).toHaveBeenCalledWith('a', 'finalizing');
    const byFile = Object.fromEntries(written.map(entry => [entry.fileId, entry.bytes]));
    const idsA = await sheetIds(byFile['drive-a']!);
    const idsB = await sheetIds(byFile['drive-b']!);
    // 024 US21: minted per write, so no two sheets — and no two updates — share one.
    expect(idsA).toHaveLength(3);
    expect(new Set([...idsA, ...idsB]).size).toBe(6);
    expect(idsA.every(id => /^[0-9A-Z]+-[0-9A-Z]{7}$/u.test(id))).toBe(true);
    expect(deps.complete).toHaveBeenCalledWith(
      'a',
      1,
      null,
      expect.objectContaining({ productCount: 3 }),
      expect.any(String)
    );
    expect(deps.complete).toHaveBeenCalledWith(
      'b',
      3,
      null,
      expect.objectContaining({ productCount: 3 }),
      expect.any(String)
    );
  });

  it('holds only the sheet with an uncertain Drive write and still updates the others', async () => {
    const { deps } = setup({
      batches: [[claimedRow('a'), claimedRow('b', { attempts: 2 }), claimedRow('c')]],
      failFor: { b: new TeamFunctionError('RATE_LIMITED') }
    });
    const summary = await runCatalogUpdaterTick(deps, { budgetMs: 8000 });
    expect(summary).toMatchObject({ updated: 2, failed: 1 });
    expect(deps.unknown).toHaveBeenCalledWith('b', 'RATE_LIMITED');
    expect(deps.retry).not.toHaveBeenCalled();
  });

  it('marks the credential when Google wants the space reconnected', async () => {
    const { deps } = setup({
      batches: [[claimedRow('a')]],
      failFor: { a: new TeamFunctionError('NEEDS_REAUTH') }
    });
    await runCatalogUpdaterTick(deps, { budgetMs: 8000 });
    expect(deps.markNeedsReauth).toHaveBeenCalledWith('cred');
    expect(deps.unknown).toHaveBeenCalledWith('a', 'NEEDS_REAUTH');
  });

  it('does not count a lost lease as a failure', async () => {
    const { deps } = setup({ batches: [[claimedRow('a')]], completeFalse: ['a'] });
    const summary = await runCatalogUpdaterTick(deps, { budgetMs: 8000 });
    expect(summary).toMatchObject({ updated: 0, failed: 0, skipped: 1 });
    expect(deps.retry).not.toHaveBeenCalled();
  });

  it('keeps claiming until nothing is due, and stops when the budget is spent', async () => {
    const drained = setup({ batches: [[claimedRow('a')], [claimedRow('b')], []] });
    expect((await runCatalogUpdaterTick(drained.deps, { budgetMs: 8000 })).updated).toBe(2);
    expect(drained.deps.claim).toHaveBeenCalledTimes(3);

    const slow = setup({ batches: [[claimedRow('a')], [claimedRow('b')]], clockStepMs: 5000 });
    const summary = await runCatalogUpdaterTick(slow.deps, { budgetMs: 8000 });
    expect(summary.updated).toBe(2);
    expect(slow.deps.claim).toHaveBeenCalledTimes(2);
  });

  it('says more rounds are waiting only when the budget ran out on a full claim it worked on', async () => {
    // Production 2026-11-25: six catalogs of one manual run; three waited for the next minute.
    const full = () => [claimedRow('a'), claimedRow('b'), claimedRow('c')];
    const cut = setup({ batches: [full(), full()], clockStepMs: 9000 });
    cut.deps.dispatchNext = vi.fn(async () => true);
    expect(await runCatalogUpdaterTick(cut.deps, { budgetMs: 8000 })).toMatchObject({
      updated: 3,
      backlog: true,
      continued: true
    });
    expect(cut.deps.claim).toHaveBeenCalledOnce();
    expect(cut.deps.dispatchNext).toHaveBeenCalledOnce();

    // A dispatch that fails leaves the rest to the schedule, as before.
    const unsent = setup({ batches: [full(), full()], clockStepMs: 9000 });
    unsent.deps.dispatchNext = vi.fn(async () => {
      throw new Error('pg_net unavailable');
    });
    expect(await runCatalogUpdaterTick(unsent.deps, { budgetMs: 8000 })).toMatchObject({
      updated: 3,
      backlog: true,
      continued: false
    });

    // The queue ran dry inside the budget: nothing is left for a follow-up tick. Its full
    // first claim did start a neighbour (perf/catalog-many), which the invoker does not send
    // when no round is due; the tick's end asks for no second one.
    const drained = setup({ batches: [full(), []] });
    drained.deps.dispatchNext = vi.fn(async () => true);
    expect((await runCatalogUpdaterTick(drained.deps, { budgetMs: 8000 })).backlog).toBe(false);
    expect(drained.deps.dispatchNext).toHaveBeenCalledOnce();

    // A short last claim means the queue had no more to give at that moment.
    const short = setup({ batches: [[claimedRow('a')]], clockStepMs: 9000 });
    expect((await runCatalogUpdaterTick(short.deps, { budgetMs: 8000 })).backlog).toBe(false);

    // Nothing was updated: a follow-up would only meet the same refusals.
    const refused = setup({
      batches: [full()],
      clockStepMs: 9000,
      failFor: {
        a: new TeamFunctionError('RATE_LIMITED'),
        b: new TeamFunctionError('RATE_LIMITED'),
        c: new TeamFunctionError('RATE_LIMITED')
      }
    });
    expect((await runCatalogUpdaterTick(refused.deps, { budgetMs: 8000 })).backlog).toBe(false);
  });

  it('starts a neighbour tick as soon as a claim fills every place, not after the slowest', async () => {
    // perf/catalog-many (2026-12-07): rounds due together went in waves of three.
    const full = () => [claimedRow('a'), claimedRow('b'), claimedRow('c')];
    const cut = setup({ batches: [full(), [claimedRow('d')], []] });
    let release!: () => void;
    const held = new Promise<void>(resolve => (release = resolve));
    const complete = cut.deps.complete;
    cut.deps.complete = vi.fn(async (id: string) => {
      await held;
      return complete(id);
    });
    cut.deps.dispatchNext = vi.fn(async () => true);
    const tick = runCatalogUpdaterTick(cut.deps, { budgetMs: 8000 });
    await vi.waitFor(() => expect(cut.deps.dispatchNext).toHaveBeenCalledOnce());
    expect(cut.deps.complete).toHaveBeenCalledTimes(3);
    release();
    expect(await tick).toMatchObject({ updated: 4, continued: true, backlog: false });
    expect(cut.deps.dispatchNext).toHaveBeenCalledOnce();

    // Not after a failure: a neighbour would meet the same.
    const refused = setup({ batches: [[{ catalog_material_id: 'x' }], full()] });
    refused.deps.dispatchNext = vi.fn(async () => true);
    await runCatalogUpdaterTick(refused.deps, { budgetMs: 8000 });
    expect(refused.deps.dispatchNext).not.toHaveBeenCalled();

    // A claim that gave fewer than asked: nothing else is due.
    const few = setup({ batches: [[claimedRow('a'), claimedRow('b')], []] });
    few.deps.dispatchNext = vi.fn(async () => true);
    await runCatalogUpdaterTick(few.deps, { budgetMs: 8000 });
    expect(few.deps.dispatchNext).not.toHaveBeenCalled();
  });

  it('runs R2 rounds due together side by side, about as long as one (model)', async () => {
    // The real tick on a virtual clock, with feed (R2) catalogs whose write takes 6–20 s; a
    // dispatched tick starts 0.8 s later (pg_net and the function's start); the claim leases
    // at most 12 rounds at once. «Before» is the tick of 2026-12-06, which handed on only at
    // its end, when its budget ran out on a full claim (summary.backlog).
    const model = async (early: boolean, durations: number[]) => {
      const sim = new ScheduleSim();
      const queue = durations.map((ms, index) => ({ id: `r${index}`, ms }));
      const leased = new Set<string>();
      const finished = new Map<string, number>();
      const startTick = () => {
        const cut = setup({ batches: [] });
        const ms = new Map<string, number>();
        cut.deps.now = () => sim.now;
        cut.deps.claim = vi.fn(async (limit: number) =>
          queue.splice(0, Math.min(limit, Math.max(0, 12 - leased.size))).map(round => {
            leased.add(round.id);
            ms.set(round.id, round.ms);
            return claimedRow(round.id, {
              drive_file_id: null,
              credential_id: null,
              feed_id: 'c'.repeat(32),
              feed_revision: 4
            });
          })
        );
        cut.deps.feeds = {
          prepareNonVideoUpdate: vi.fn(),
          write: vi.fn(async (item: { catalogId: string }) => sim.sleep(ms.get(item.catalogId)!)),
          verify: vi.fn(async () => undefined)
        };
        cut.deps.complete = vi.fn(async (id: string) => {
          leased.delete(id);
          finished.set(id, sim.now);
          return true;
        });
        cut.deps.dispatchNext = vi.fn(async () => {
          if (early) sim.later(800, startTick);
          return true;
        });
        void runCatalogUpdaterTick(cut.deps, { budgetMs: 8000 }).then(summary => {
          if (!early && summary.backlog) sim.later(800, startTick);
        });
      };
      sim.later(0, startTick);
      return sim.run(() => finished.size === durations.length, 600_000);
    };
    const mixed = [20, 6, 9, 15, 7, 12, 18, 8, 10, 14, 6, 11].map(seconds => seconds * 1000);
    const before = await model(false, mixed);
    const after = await model(true, mixed);
    const longest = Math.max(...mixed);
    console.info(`[model] 12 R2 rounds of 6–20 s: before ${before} ms, after ${after} ms`);
    // Before: three at a time, places idle between the waves.
    expect(before).toBeGreaterThan(2.5 * longest);
    // After: the longest round plus the hops of the neighbours that took the rest.
    expect(after).toBeLessThan(longest + 4_000);

    // Production's R2 rounds (2026-11-23 – 12-07): about 2 s of work each. Twenty at once.
    const short = Array.from({ length: 20 }, () => 2_000);
    const shortBefore = await model(false, short);
    const shortAfter = await model(true, short);
    console.info(`[model] 20 R2 rounds of 2 s: before ${shortBefore} ms, after ${shortAfter} ms`);
    expect(shortAfter).toBeLessThan(shortBefore / 2);
  });

  it('reads the sheet’s version beside the picture checks, and names failures in their old order', async () => {
    // The version read waits until the picture check has started: one after the other,
    // as before, this would never finish.
    const { deps, drive } = setup({ batches: [[claimedRow('a', { image_attempt_id: 'att' })]] });
    let started!: () => void;
    const checking = new Promise<void>(resolve => (started = resolve));
    const getFile = drive.getFile;
    let first = true;
    drive.getFile = vi.fn(async (...args: unknown[]) => {
      if (first) {
        first = false;
        await checking;
      }
      return getFile(...args);
    });
    deps.validateImageUses = vi.fn(async () => started());
    expect((await runCatalogUpdaterTick(deps, { budgetMs: 8000 })).updated).toBe(1);

    // Both fail: the version read is named, as it was when it went first.
    const both = setup({ batches: [[claimedRow('a', { image_attempt_id: 'att' })]] });
    both.drive.getFile = vi.fn(async () => {
      throw new TeamFunctionError('DRIVE_UNAVAILABLE');
    });
    both.deps.validateImageUses = vi.fn(async () => {
      throw new TeamFunctionError('GLOBAL_IMAGE_READINESS_UNKNOWN');
    });
    await runCatalogUpdaterTick(both.deps, { budgetMs: 8000 });
    expect(both.deps.retry).toHaveBeenCalledWith('a', 'DRIVE_UNAVAILABLE', expect.any(Date));
  });

  it('skips a claimed row it cannot read instead of writing a wrong sheet', async () => {
    const { deps, written } = setup({
      batches: [[claimedRow('a', { settings_snapshot: { title: 'x' } }), claimedRow('b')]]
    });
    const summary = await runCatalogUpdaterTick(deps, { budgetMs: 8000 });
    expect(summary).toMatchObject({ claimed: 1, updated: 1 });
    expect(written.map(entry => entry.fileId)).toEqual(['drive-b']);
    expect(deps.retry).toHaveBeenCalledWith('a', 'INVALID_RESPONSE', expect.any(Date));
  });
});

describe('re-stitched copies', () => {
  const strings = async (bytes: Uint8Array) => zipEntry(bytes, 'xl/sharedStrings.xml');

  it('writes the spare link and swaps to it; without a spare keeps the copy in use', async () => {
    const { deps, written } = setup({
      batches: [
        [
          claimedRow('a', {
            current_video_link: 'https://drive.google.com/file/d/old/view',
            spare_material_id: 'spare-a',
            spare_link: 'https://drive.google.com/file/d/spare/view'
          }),
          claimedRow('b', { current_video_link: 'https://drive.google.com/file/d/inuse/view' }),
          claimedRow('c')
        ]
      ]
    });
    await runCatalogUpdaterTick(deps, { budgetMs: 8000 });
    const byFile = Object.fromEntries(written.map(entry => [entry.fileId, entry.bytes]));
    const a = await strings(byFile['drive-a']!);
    expect(a).toContain('https://drive.google.com/file/d/spare/view');
    expect(a).not.toContain('file/d/old/view');
    expect(await strings(byFile['drive-b']!)).toContain(
      'https://drive.google.com/file/d/inuse/view'
    );
    expect(await strings(byFile['drive-c']!)).toContain('file/d/video/view');
    expect(deps.complete).toHaveBeenCalledWith(
      'a',
      1,
      'spare-a',
      expect.anything(),
      expect.any(String)
    );
    expect(deps.complete).toHaveBeenCalledWith('b', 1, null, expect.anything(), expect.any(String));
  });

  it('ignores a spare without a link', () => {
    expect(
      parseClaimedCatalog(claimedRow('a', { spare_material_id: 'spare-a', spare_link: null }))
        ?.spare
    ).toBeNull();
  });

  it('does not delete a claimed copy when authority is lost before the provider request', async () => {
    const { deps, drive } = setup({
      batches: [[]],
      retired: [{ material_id: 'm1', drive_file_id: 'f1', credential_id: 'cred' }]
    });
    deps.authorizeCleanup = vi.fn(async () => false);
    const summary = await runCatalogUpdaterTick(deps, { budgetMs: 8000 });
    expect(deps.authorizeCleanup).toHaveBeenCalledWith('m1', 'retired');
    expect(drive.deleteFile).not.toHaveBeenCalled();
    expect(deps.forgetCopy).not.toHaveBeenCalled();
    expect(summary.deletedCopies).toBe(0);
  });

  it('deletes only the retired copies it was handed, and records a failed try', async () => {
    const { deps, drive } = setup({
      batches: [[]],
      retired: [
        { material_id: 'm1', drive_file_id: 'f1', credential_id: 'cred' },
        { material_id: 'm2', drive_file_id: 'f2', credential_id: 'cred' },
        { material_id: 'm3' }
      ],
      deleteFails: ['f2']
    });
    const summary = await runCatalogUpdaterTick(deps, { budgetMs: 8000 });
    expect(summary.deletedCopies).toBe(1);
    expect(drive.deleteFile.mock.calls.map(call => call[0])).toEqual(['f1', 'f2']);
    expect(deps.forgetCopy).toHaveBeenCalledWith('m1', true);
    expect(deps.forgetCopy).toHaveBeenCalledWith('m2', false);
  });

  it('leaves deletions for the next tick when the budget is spent', async () => {
    const { deps } = setup({
      batches: [[claimedRow('a')], []],
      clockStepMs: 9000,
      retired: [{ material_id: 'm1', drive_file_id: 'f1', credential_id: 'cred' }]
    });
    await runCatalogUpdaterTick(deps, { budgetMs: 8000 });
    expect(deps.claimRetired).not.toHaveBeenCalled();
  });
});

describe('reading a claimed row', () => {
  it('accepts a row as the database returns it, including numeric strings', () => {
    expect(
      parseClaimedCatalog(claimedRow('a', { product_count: '3', update_count: '4' }))
    ).toMatchObject({
      catalogId: 'a',
      productCount: 3,
      updateCount: 4,
      settings: { price: 10 }
    });
  });

  it('refuses a row without a sheet or with a zero product count', () => {
    expect(parseClaimedCatalog(claimedRow('a', { drive_file_id: null }))).toBeNull();
    expect(parseClaimedCatalog(claimedRow('a', { product_count: 0 }))).toBeNull();
    expect(parseClaimedCatalog('nope')).toBeNull();
  });
});

describe('refreshing pictures (024)', () => {
  it('checks a large picture pool concurrently with a bounded Drive fan-out', async () => {
    const { deps, drive } = setup({
      batches: [[claimedRow('a', { product_count: 100, refresh_images: true })]]
    });
    let active = 0;
    let peak = 0;
    Object.assign(drive, {
      listAnyonePermissions: vi.fn(async () => {
        active += 1;
        peak = Math.max(peak, active);
        await Promise.resolve();
        active -= 1;
        return [{ id: 'p', role: 'reader' }];
      }),
      createAnyoneReaderPermission: vi.fn()
    });
    deps.drawImages = vi.fn(async () =>
      Array.from({ length: 100 }, (_, index) => ({
        driveFileId: `img-${index}`,
        resourceKey: null
      }))
    );

    await runCatalogUpdaterTick(deps, { budgetMs: 8000 });

    expect(drive.listAnyonePermissions).toHaveBeenCalledTimes(100);
    expect(peak).toBeGreaterThan(1);
    expect(peak).toBeLessThanOrEqual(8);
    expect(deps.complete).toHaveBeenCalledOnce();
  });

  it('draws the rows pictures afresh from the pool and shares them', async () => {
    const { deps, drive, written } = setup({
      batches: [[claimedRow('a', { refresh_images: true })]]
    });
    const shared = new Set<string>();
    Object.assign(drive, {
      listAnyonePermissions: vi.fn(async (fileId: string) =>
        shared.has(fileId) ? [{ id: 'p', role: 'reader' }] : []
      ),
      createAnyoneReaderPermission: vi.fn(async (fileId: string) => {
        shared.add(fileId);
        return { id: 'p', role: 'reader' };
      })
    });
    deps.drawImages = vi.fn(async () => [
      { driveFileId: 'img-1', resourceKey: null },
      { driveFileId: 'img-2', resourceKey: null },
      { driveFileId: 'img-3', resourceKey: null }
    ]);
    await runCatalogUpdaterTick(deps, { budgetMs: 8000 });
    expect(deps.drawImages).toHaveBeenCalledWith(
      'team',
      3,
      expect.objectContaining({ contractVersion: 2, scope: 'refresh' })
    );
    const sheet = await zipEntryAny(written[0]!.bytes);
    expect(sheet).toContain('id=img-2');
    expect(sheet).not.toContain('img.example.test');
  });

  it('keeps the pictures it had when the refresh is off', async () => {
    const { deps, written } = setup({
      batches: [[claimedRow('a', { refresh_images: false })]]
    });
    deps.drawImages = vi.fn(async () => [{ driveFileId: 'img-1', resourceKey: null }]);
    deps.readImageLink = vi.fn(async () => 'https://i.postimg.cc/example/new.jpg');
    await runCatalogUpdaterTick(deps, { budgetMs: 8000 });
    expect(deps.drawImages).not.toHaveBeenCalled();
    expect(deps.readImageLink).not.toHaveBeenCalled();
    expect(await zipEntryAny(written[0]!.bytes)).toContain('img.example.test');
  });

  it('replaces historical Drive images with the current space link when the image pool was removed', async () => {
    const { deps, drive, written } = setup({
      batches: [[claimedRow('a', { refresh_images: true })]]
    });
    deps.drawImages = vi.fn(async () => []);
    deps.readImageLink = vi.fn(async () => 'https://i.postimg.cc/example/new.jpg');
    await runCatalogUpdaterTick(deps, { budgetMs: 8000 });
    expect(deps.readImageLink).toHaveBeenCalledWith('team');
    const sheet = await zipEntryAny(written[0]!.bytes);
    expect(sheet).toContain('https://i.postimg.cc/example/new.jpg');
    expect(sheet).not.toContain('https://img.example.test/a.png');
    expect(deps.recordChanges).toHaveBeenCalledWith(
      'a',
      expect.objectContaining({ imagesRefreshed: true })
    );
    expect(deps.beginWrite).toHaveBeenCalledWith(
      'a',
      expect.objectContaining({
        became: expect.objectContaining({
          snapshot: expect.objectContaining({ imageLink: 'https://i.postimg.cc/example/new.jpg' })
        })
      })
    );
    expect(drive.listAnyonePermissions).toBeUndefined();
    expect(deps.complete).toHaveBeenCalledOnce();
  });

  it('does not treat a failed pool read as an empty pool or publish old images as a refresh', async () => {
    const { deps, written } = setup({ batches: [[claimedRow('a', { refresh_images: true })]] });
    deps.drawImages = vi.fn(async () => {
      throw new TeamFunctionError('DRIVE_UNAVAILABLE');
    });
    deps.readImageLink = vi.fn(async () => 'https://i.postimg.cc/example/new.jpg');
    await runCatalogUpdaterTick(deps, { budgetMs: 8000 });
    expect(written).toHaveLength(0);
    expect(deps.complete).not.toHaveBeenCalled();
    expect(deps.retry).toHaveBeenCalledOnce();
  });

  it('retains previous images when the pool and current space fallback are both empty', async () => {
    const { deps, written } = setup({ batches: [[claimedRow('a', { refresh_images: true })]] });
    deps.drawImages = vi.fn(async () => []);
    deps.readImageLink = vi.fn(async () => null);
    await runCatalogUpdaterTick(deps, { budgetMs: 8000 });
    expect(await zipEntryAny(written[0]!.bytes)).toContain('img.example.test');
  });

  it('uses the current fallback for newly added products without changing existing images when refresh is off', async () => {
    const { deps, written } = setup({
      batches: [[claimedRow('a', { refresh_images: false, grow_products: true })]]
    });
    deps.drawImages = vi.fn(async () => []);
    deps.readImageLink = vi.fn(async () => 'https://i.postimg.cc/example/new.jpg');
    await runCatalogUpdaterTick(deps, { budgetMs: 8000 });
    const sheet = await zipEntryAny(written[0]!.bytes);
    expect(sheet).toContain('img.example.test');
    expect(sheet).toContain('https://i.postimg.cc/example/new.jpg');
    expect(deps.readImageLink).toHaveBeenCalledOnce();
  });
});

describe('refreshing names, texts and prices (024, US21)', () => {
  it('draws a fresh pair and a fresh price for every row, and re-reads the name', async () => {
    const { deps, written } = setup({
      batches: [[claimedRow('a', { refresh_texts: true, price_min: 40, price_max: 40 })]]
    });
    deps.drawTexts = vi.fn(async () => [
      { title: 'Ludia Navy Twill Wide Leg Jeans', description: 'Holds its shape.' }
    ]);
    await runCatalogUpdaterTick(deps, { budgetMs: 8000 });
    expect(deps.drawTexts).toHaveBeenCalledWith('team', 3);
    const sheet = await zipEntryAny(written[0]!.bytes);
    expect(sheet).toContain('Ludia Navy Twill Wide Leg Jeans');
    expect(sheet).toContain('40,00 USD');
    expect(sheet).not.toContain('Polo');
    // The details follow the new name rather than the one the catalog was made with.
    expect(sheet).toContain('navy');
    expect(sheet).toContain('Apparel &amp; Accessories &gt; Clothing &gt; Pants');
  });

  it('keeps the price it had when the space keeps no range', async () => {
    const { deps, written } = setup({ batches: [[claimedRow('a', { refresh_texts: true })]] });
    deps.drawTexts = vi.fn(async () => [
      { title: 'Nova Sage Jersey Hoodie', description: 'Soft.' }
    ]);
    await runCatalogUpdaterTick(deps, { budgetMs: 8000 });
    expect(await zipEntryAny(written[0]!.bytes)).toContain('10,00 USD');
  });

  it('keeps the words it had when the refresh is off', async () => {
    const { deps, written } = setup({ batches: [[claimedRow('a', { refresh_texts: false })]] });
    deps.drawTexts = vi.fn(async () => [{ title: 'Other', description: 'Other.' }]);
    await runCatalogUpdaterTick(deps, { budgetMs: 8000 });
    expect(deps.drawTexts).not.toHaveBeenCalled();
    expect(await zipEntryAny(written[0]!.bytes)).toContain('Polo');
  });
});

describe('growing a catalog (024, US22)', () => {
  it('adds one to five products, with names and pictures of their own, and records the new count', async () => {
    const { deps, drive, written } = setup({
      batches: [[claimedRow('a', { grow_products: true, price_min: 12, price_max: 12 })]]
    });
    const shared = new Set<string>();
    Object.assign(drive, {
      listAnyonePermissions: vi.fn(async (fileId: string) =>
        shared.has(fileId) ? [{ id: 'p', role: 'reader' }] : []
      ),
      createAnyoneReaderPermission: vi.fn(async (fileId: string) => {
        shared.add(fileId);
        return { id: 'p', role: 'reader' };
      })
    });
    deps.drawTexts = vi.fn(async (_team: string, count: number) =>
      Array.from({ length: count }, (_, index) => ({
        title: `Ludia Navy Twill Wide Leg Jeans ${index}`,
        description: 'Holds its shape.'
      }))
    );
    deps.drawImages = vi.fn(async (_team: string, count: number) =>
      Array.from({ length: count }, (_, index) => ({
        driveFileId: `img-${index}`,
        resourceKey: null
      }))
    );
    await runCatalogUpdaterTick(deps, { budgetMs: 8000 });
    const grown = vi.mocked(deps.complete).mock.calls[0]![3] as {
      productCount: number;
      snapshot: { rows: unknown[] };
    };
    expect(grown.productCount).toBeGreaterThan(3);
    expect(grown.productCount).toBeLessThanOrEqual(8);
    // The rows travel with the count, or the next update would fall back to the single values.
    expect(grown.snapshot.rows).toHaveLength(grown.productCount);
    const ids = await sheetIds(written[0]!.bytes);
    expect(ids).toHaveLength(grown.productCount);
    expect(new Set(ids).size).toBe(grown.productCount);
    // A new product is a product: its own picture, shared by link, and its own price.
    expect(drive.createAnyoneReaderPermission).toHaveBeenCalled();
    expect(await zipEntryAny(written[0]!.bytes)).toContain('12,00 USD');
  });

  it('adds nothing when the tick is off', async () => {
    const { deps } = setup({ batches: [[claimedRow('a', { grow_products: false })]] });
    await runCatalogUpdaterTick(deps, { budgetMs: 8000 });
    expect(vi.mocked(deps.complete).mock.calls[0]![3]).toMatchObject({ productCount: 3 });
  });

  it('never grows past what a catalog may hold', () => {
    expect(grownCount(2_500, true, () => 0.99)).toBe(2_500);
    expect(grownCount(2_498, true, () => 0.99)).toBe(2_500);
    expect(grownCount(10, true, () => 0)).toBe(11);
    expect(grownCount(10, false, () => 0.99)).toBe(10);
  });

  it('grows a Drive catalog only to 400, and never shrinks one already past it (owner, 2026-12-05)', () => {
    expect(productCountCap({})).toBe(400);
    expect(productCountCap({ feed: { feedId: 'f'.repeat(32), revision: 1 } })).toBe(2_500);
    expect(grownCount(398, true, () => 0.99, null, 400)).toBe(400);
    expect(grownCount(10, true, () => 0, 1_000, 400)).toBe(400);
    expect(grownCount(400, true, () => 0.99, null, 400)).toBe(400);
    expect(grownCount(700, true, () => 0.99, 50, 400)).toBe(700);
    expect(grownCount(398, true, () => 0.99, null, 2_500)).toBe(403);
  });

  it('adds the exact number a catalog says, not a draw (owner, 2026-12-04)', () => {
    expect(grownCount(10, true, () => 0.99, 7)).toBe(17);
    expect(grownCount(10, true, () => 0, 50)).toBe(60);
    expect(grownCount(2_495, true, () => 0, 50)).toBe(2_500);
    expect(grownCount(10, false, () => 0, 7)).toBe(10);
    // A number the server would never send falls back to the draw, never to nothing.
    expect(grownCount(10, true, () => 0, 0)).toBe(11);
    // Any number up to what a catalog holds; the catalog never passes 2 500 (owner, 2026-12-05).
    expect(grownCount(10, true, () => 0, 51)).toBe(61);
    expect(grownCount(2_000, true, () => 0, 2_500)).toBe(2_500);
    expect(grownCount(10, true, () => 0, 2_501)).toBe(11);
    expect(grownCount(10, true, () => 0, 2.5)).toBe(11);
  });

  it("asks for the round's number only when the tick is on", async () => {
    const on = setup({ batches: [[claimedRow('a', { grow_products: true })]] });
    on.deps.readGrowCount = vi.fn(async () => 2);
    await runCatalogUpdaterTick(on.deps, { budgetMs: 8000 });
    expect(on.deps.readGrowCount).toHaveBeenCalledWith('a');
    expect(vi.mocked(on.deps.complete).mock.calls[0]![3]).toMatchObject({ productCount: 5 });

    const off = setup({ batches: [[claimedRow('b', { grow_products: false })]] });
    off.deps.readGrowCount = vi.fn(async () => 2);
    await runCatalogUpdaterTick(off.deps, { budgetMs: 8000 });
    expect(off.deps.readGrowCount).not.toHaveBeenCalled();
    expect(vi.mocked(off.deps.complete).mock.calls[0]![3]).toMatchObject({ productCount: 3 });
  });
});

describe('keeping product IDs (owner, 2026-12-05)', () => {
  const recorded = (calls: unknown[][]) =>
    (calls[0]![3] as { snapshot: { _catalogPublicIds: string[] } }).snapshot._catalogPublicIds;

  it('changes every ID by default and records the ones it wrote', async () => {
    const { deps, written } = setup({ batches: [[claimedRow('a')]] });
    deps.readKeptIds = vi.fn(async () => null);
    deps.readSheetIds = vi.fn(async () => ['x', 'y', 'z']);
    await runCatalogUpdaterTick(deps, { budgetMs: 8000 });
    const ids = await sheetIds(written[0]!.bytes);
    expect(new Set(ids).size).toBe(3);
    expect(ids).not.toContain('x');
    expect(deps.readSheetIds).not.toHaveBeenCalled();
    expect(deps.recordChanges).toHaveBeenCalledWith(
      'a',
      expect.objectContaining({ productIds: true })
    );
    // On record with every update, so a catalog told to keep its IDs later has them.
    expect(recorded(vi.mocked(deps.complete).mock.calls)).toEqual(ids);
    expect(
      recorded(vi.mocked(deps.beginWrite).mock.calls.map(call => [0, 0, 0, call[1].became]))
    ).toEqual(ids);
  });

  it('writes the IDs on record again and says nothing changed', async () => {
    const { deps, written } = setup({ batches: [[claimedRow('a')]] });
    deps.readKeptIds = vi.fn(async () => ({ ids: ['id-1', 'id-2', 'id-3'] }));
    deps.readSheetIds = vi.fn(async () => ['x', 'y', 'z']);
    await runCatalogUpdaterTick(deps, { budgetMs: 8000 });
    expect(deps.readKeptIds).toHaveBeenCalledWith('a');
    expect(await sheetIds(written[0]!.bytes)).toEqual(['id-1', 'id-2', 'id-3']);
    expect(deps.readSheetIds).not.toHaveBeenCalled();
    expect(deps.recordChanges).toHaveBeenCalledWith(
      'a',
      expect.objectContaining({ productIds: false })
    );
    expect(recorded(vi.mocked(deps.complete).mock.calls)).toEqual(['id-1', 'id-2', 'id-3']);
  });

  it('gives fresh IDs only to the products an update adds', async () => {
    const { deps, written } = setup({ batches: [[claimedRow('a', { grow_products: true })]] });
    deps.readGrowCount = vi.fn(async () => 2);
    deps.readKeptIds = vi.fn(async () => ({ ids: ['id-1', 'id-2', 'id-3'] }));
    await runCatalogUpdaterTick(deps, { budgetMs: 8000 });
    const ids = await sheetIds(written[0]!.bytes);
    expect(ids.slice(0, 3)).toEqual(['id-1', 'id-2', 'id-3']);
    expect(ids).toHaveLength(5);
    expect(new Set(ids).size).toBe(5);
    expect(deps.recordChanges).toHaveBeenCalledWith(
      'a',
      expect.objectContaining({ productIds: false, productsAdded: true })
    );
  });

  it('reads the sheet back when the records name no IDs', async () => {
    const { deps, written } = setup({ batches: [[claimedRow('a')]] });
    deps.readKeptIds = vi.fn(async () => ({ ids: null }));
    deps.readSheetIds = vi.fn(async () => ['x', 'y', 'z']);
    deps.takeSheetsReads = vi.fn(async () => 0);
    await runCatalogUpdaterTick(deps, { budgetMs: 8000 });
    expect(deps.takeSheetsReads).toHaveBeenCalledWith('cred', 2, expect.any(Number));
    expect(await sheetIds(written[0]!.bytes)).toEqual(['x', 'y', 'z']);
    expect(deps.recordChanges).toHaveBeenCalledWith(
      'a',
      expect.objectContaining({ productIds: false })
    );
  });

  it.each([
    ['a product named twice', ['x', 'y', 'x']],
    ['a row short', ['x', 'y']],
    ['an empty cell', ['x', '', 'z']],
    ['no tab to read', null]
  ])('does not follow a sheet with %s: fresh IDs, said and recorded', async (_name, cells) => {
    const { deps, written } = setup({ batches: [[claimedRow('a')]] });
    deps.readKeptIds = vi.fn(async () => ({ ids: null }));
    deps.readSheetIds = vi.fn(async () => cells);
    await runCatalogUpdaterTick(deps, { budgetMs: 8000 });
    const ids = await sheetIds(written[0]!.bytes);
    expect(new Set(ids).size).toBe(3);
    expect(ids).not.toContain('x');
    expect(deps.recordChanges).toHaveBeenCalledWith(
      'a',
      expect.objectContaining({ productIds: true })
    );
    expect(recorded(vi.mocked(deps.complete).mock.calls)).toEqual(ids);
    expect(deps.log).toHaveBeenCalledWith('[catalog-updater] ids to keep unknown', 'a');
  });

  it('retries the round when the choice cannot be read, and writes nothing', async () => {
    const { deps, drive } = setup({ batches: [[claimedRow('a')]] });
    deps.readKeptIds = vi.fn(async () => {
      throw new TeamFunctionError('DRIVE_UNAVAILABLE', { retryable: true });
    });
    await runCatalogUpdaterTick(deps, { budgetMs: 8000 });
    expect(drive.updateConvertedFile).not.toHaveBeenCalled();
    expect(deps.retry).toHaveBeenCalledWith('a', 'DRIVE_UNAVAILABLE', expect.any(Date));
  });

  it('takes a list of IDs only when it names every product once', () => {
    expect(catalogIdsOf(['a', 'b'], 2)).toEqual(['a', 'b']);
    expect(catalogIdsOf(['a', 'b'], 3)).toBeNull();
    expect(catalogIdsOf(['a', 'a'], 2)).toBeNull();
    expect(catalogIdsOf(['a', ' b'], 2)).toBeNull();
    expect(catalogIdsOf(['a', 7], 2)).toBeNull();
    expect(catalogIdsOf(['a', 'x'.repeat(101)], 2)).toBeNull();
    expect(catalogIdsOf(null, 2)).toBeNull();
    expect(catalogIdsOf([], 0)).toBeNull();
  });
});

describe('clearing what a deleted video left (024, US24)', () => {
  it('puts the sheet and the text in Drive’s bin, and says so to the database', async () => {
    const { deps, drive } = setup({ batches: [[]] });
    const trashed: string[] = [];
    Object.assign(drive, {
      updateFileMetadata: vi.fn(async (input: { fileId: string; trashed?: boolean }) => {
        if (input.trashed) trashed.push(input.fileId);
        return { id: input.fileId };
      })
    });
    deps.claimOrphans = vi
      .fn()
      .mockResolvedValueOnce([
        {
          material_id: 'm1',
          team_id: 'team',
          drive_file_id: 'drive-sheet',
          credential_id: 'cred',
          companion_kind: 'product_catalog',
          name: 'clip_v1_catalog'
        },
        {
          material_id: 'm2',
          team_id: 'team',
          drive_file_id: 'drive-text',
          credential_id: 'cred',
          companion_kind: 'transcript',
          name: 'clip.txt'
        }
      ])
      .mockResolvedValue([]);
    deps.clearOrphan = vi.fn(async () => true);
    const summary = await runCatalogUpdaterTick(deps, { budgetMs: 8000 });
    expect(trashed).toEqual(['drive-sheet', 'drive-text']);
    expect(deps.clearOrphan).toHaveBeenCalledWith('m1', true);
    expect(summary.clearedOrphans).toBe(2);
  });

  it('keeps the queue entry when Drive refuses', async () => {
    const { deps, drive } = setup({ batches: [[]] });
    Object.assign(drive, {
      updateFileMetadata: vi.fn(async () => {
        throw new TeamFunctionError('RATE_LIMITED');
      })
    });
    deps.claimOrphans = vi.fn().mockResolvedValueOnce([
      {
        material_id: 'm1',
        team_id: 'team',
        drive_file_id: 'drive-sheet',
        credential_id: 'cred',
        companion_kind: 'product_catalog',
        name: 'clip_v1_catalog'
      }
    ]);
    deps.clearOrphan = vi.fn(async () => false);
    const summary = await runCatalogUpdaterTick(deps, { budgetMs: 8000 });
    expect(deps.clearOrphan).toHaveBeenCalledWith('m1', false);
    expect(summary.clearedOrphans).toBe(0);
  });
});

async function zipEntryAny(bytes: Uint8Array): Promise<string> {
  const names = ['xl/sharedStrings.xml', 'xl/worksheets/sheet1.xml'];
  const parts = await Promise.all(names.map(name => zipEntry(bytes, name).catch(() => '')));
  return parts.join('\n');
}
describe('catalog refresh preparation', () => {
  it('draws texts while images are pending, then matches texts to the final pictures', async () => {
    const { deps, drive, written } = setup({
      batches: [[claimedRow('a', { product_count: 100 })]]
    });
    let resolveImages!: (
      value: Array<{ driveFileId: string; resourceKey: null; name: string }>
    ) => void;
    const pendingImages = new Promise<
      Array<{ driveFileId: string; resourceKey: null; name: string }>
    >(resolve => {
      resolveImages = resolve;
    });
    deps.drawImages = vi.fn(() => pendingImages);
    deps.drawTexts = vi.fn(async () => {
      // A sequential draw deadlocks here; resolving pictures depends on starting the text draw.
      resolveImages(
        Array.from({ length: 100 }, (_, index) => ({
          driveFileId: `img-${index}`,
          resourceKey: null,
          name: 'Hoodie_Black.png'
        }))
      );
      return Array.from({ length: 100 }, () => ({ title: 'Hoodie', description: 'Fresh' }));
    });
    Object.assign(drive, {
      listAnyonePermissions: vi.fn(async () => [{ id: 'p', role: 'reader' }]),
      createAnyoneReaderPermission: vi.fn()
    });
    const summary = await runCatalogUpdaterTick(deps, { budgetMs: 8000 });
    expect(summary.updated).toBe(1);
    expect(deps.drawTexts).toHaveBeenCalledWith('team', 100);
    const rows = deps.complete.mock.calls[0][3].snapshot.rows;
    expect(rows).toHaveLength(100);
    expect(
      rows.every(row => row.title === 'Hoodie' && row.pictureName === 'Hoodie_Black.png')
    ).toBe(true);
    expect(await sheetIds(written[0].bytes)).toHaveLength(100);
  });

  it('checks a repeated growth/refresh image once per attempt, and rechecks next round', async () => {
    const { deps, drive } = setup({
      batches: [
        [claimedRow('a', { grow_products: true })],
        [claimedRow('b', { grow_products: true })]
      ]
    });
    deps.drawImages = vi.fn(async () => [{ driveFileId: 'same-image', resourceKey: null }]);
    Object.assign(drive, {
      listAnyonePermissions: vi.fn(async () => [{ id: 'p', role: 'reader' }]),
      createAnyoneReaderPermission: vi.fn()
    });
    const summary = await runCatalogUpdaterTick(deps, { budgetMs: 8000 });
    expect(summary.updated).toBe(2);
    expect(deps.drawImages).toHaveBeenCalledTimes(4);
    expect(drive.listAnyonePermissions).toHaveBeenCalledTimes(2);
  });

  it('waits for a pending text draw before recording an image failure', async () => {
    const { deps, drive } = setup({ batches: [[claimedRow('a')]] });
    let release!: () => void;
    let failureReached!: () => void;
    const atFailure = new Promise<void>(resolve => {
      failureReached = resolve;
    });
    const texts = new Promise<Array<{ title: string; description: string }>>(resolve => {
      release = () => resolve([]);
    });
    deps.drawTexts = vi.fn(() => texts);
    deps.drawImages = vi.fn(async () => [{ driveFileId: 'image', resourceKey: null }]);
    Object.assign(drive, {
      listAnyonePermissions: vi.fn(async () => {
        failureReached();
        throw new TeamFunctionError('RATE_LIMITED');
      }),
      createAnyoneReaderPermission: vi.fn()
    });
    const pending = runCatalogUpdaterTick(deps, { budgetMs: 8000 });
    await atFailure;
    await Promise.resolve();
    expect(deps.retry).not.toHaveBeenCalled();
    release();
    const summary = await pending;
    expect(summary.failed).toBe(1);
    expect(deps.retry).toHaveBeenCalledWith('a', 'RATE_LIMITED', expect.any(Date));
    expect(drive.updateConvertedFile).not.toHaveBeenCalled();
    expect(deps.complete).not.toHaveBeenCalled();
  });
});
// @ts-nocheck — fixture mocks intentionally model only the drive surface used by each case.

describe('R2 ready dictionary integration', () => {
  it('validates retained images during a text-only round and refuses revoked URLs before writing', async () => {
    const retained = {
      kind: 'r2',
      publicationId: 'retained-publication',
      poolEntryId: 'retained-pool',
      publicUrl: 'https://media.example/retained.jpg',
      classification: {
        mode: 'unclassified',
        garment: null,
        color: null,
        reason: 'unknown',
        vocabularyVersion: 'catalog-clothing-v1'
      },
      revision: 1
    };
    const recipe = {
      title: 'Clothing item',
      description: 'Generic clothing.',
      price: 10,
      imageLink: retained.publicUrl,
      pictureImage: retained
    };
    const { deps, drive } = setup({
      batches: [
        [
          claimedRow('a', {
            refresh_images: false,
            refresh_texts: true,
            settings_snapshot: { ...recipe, rows: [recipe, recipe, recipe] }
          })
        ]
      ]
    });
    deps.drawImages = vi.fn(async () => []);
    deps.validateImageRows = vi.fn(async () => {
      throw new TeamFunctionError('IMAGE_PUBLICATION_REVOKED');
    });
    const result = await runCatalogUpdaterTick(deps, { budgetMs: 8000 });
    expect(result.updated).toBe(0);
    expect(drive.updateConvertedFile).not.toHaveBeenCalled();
    expect(deps.drawImages).not.toHaveBeenCalled();
    expect(deps.validateImageRows).toHaveBeenCalledWith('team', [retained, retained, retained]);
    expect(deps.retry).toHaveBeenCalledWith('a', 'IMAGE_PUBLICATION_REVOKED', expect.any(Date));
  });
  it('parks malformed image snapshots without starving another claimed catalog', async () => {
    const invalid = {
      title: 'Hoodie',
      description: 'Clothing',
      price: 10,
      imageLink: 'https://media.example/old.jpg',
      pictureImage: { kind: 'r2', publicUrl: 'javascript:bad' }
    };
    const { deps, drive } = setup({
      batches: [
        [
          claimedRow('bad', {
            settings_snapshot: { ...invalid, rows: [invalid, invalid, invalid] }
          }),
          claimedRow('good')
        ]
      ]
    });
    const result = await runCatalogUpdaterTick(deps, { budgetMs: 8000 });
    expect(result.failed).toBe(1);
    expect(result.updated).toBe(1);
    expect(deps.retry).toHaveBeenCalledWith('bad', 'INVALID_RESPONSE', expect.any(Date));
    expect(drive.updateConvertedFile).toHaveBeenCalledTimes(1);
    expect(drive.updateConvertedFile.mock.calls[0][0].fileId).toBe('drive-good');
  });
  const picture = (mode = 'matched') => ({
    kind: 'r2',
    publicationId: 'publication',
    poolEntryId: 'pool',
    publicUrl: 'https://media.example/image.jpg',
    revision: 1,
    classification:
      mode === 'matched'
        ? {
            mode: 'matched',
            garment: 'Hoodie',
            color: 'black',
            vocabularyVersion: 'catalog-clothing-v1'
          }
        : {
            mode: 'unclassified',
            garment: null,
            color: null,
            reason: 'unknown',
            vocabularyVersion: 'catalog-clothing-v1'
          }
  });
  it.each([
    [false, false],
    [false, true],
    [true, false],
    [true, true]
  ])(
    'keeps facts consistent with refresh images=%s and refresh texts=%s',
    async (refreshImages, refreshTexts) => {
      const old = picture();
      const fresh = {
        ...picture(),
        publicUrl: 'https://media.example/polo.jpg',
        classification: {
          mode: 'matched',
          garment: 'Polo Shirt',
          color: 'white',
          vocabularyVersion: 'catalog-clothing-v1'
        }
      };
      const recipe = {
        title: 'Black Hoodie Model',
        description: 'A black hoodie for daily wear.',
        imageLink: old.publicUrl,
        pictureImage: old,
        price: 10
      };
      const { deps } = setup({
        batches: [
          [
            claimedRow('a', {
              refresh_images: refreshImages,
              refresh_texts: refreshTexts,
              settings_snapshot: { ...recipe, rows: [recipe, recipe, recipe] }
            })
          ]
        ]
      });
      deps.drawImages = vi.fn(async () => [fresh, fresh, fresh]);
      deps.drawTexts = vi.fn(async () =>
        Array.from({ length: 3 }, () => ({
          title: 'Ivory Blazer Model',
          description: 'An ivory blazer for daily wear.'
        }))
      );
      const summary = await runCatalogUpdaterTick(deps, { budgetMs: 8000 });
      expect(summary.updated).toBe(1);
      const rows = deps.complete.mock.calls[0][3].snapshot.rows;
      expect(
        rows.every(r => r.imageLink === (refreshImages ? fresh.publicUrl : old.publicUrl))
      ).toBe(true);
      expect(rows.every(r => r.title.includes(refreshImages ? 'Polo Shirt' : 'Hoodie'))).toBe(true);
      expect(
        rows.every(r => r.description.toLowerCase().includes(refreshImages ? 'white' : 'black'))
      ).toBe(true);
      expect(deps.drawImages).toHaveBeenCalledTimes(refreshImages ? 1 : 0);
      expect(deps.drawTexts).toHaveBeenCalledTimes(refreshTexts ? 1 : 0);
    }
  );
  it('rejects revoked frozen uses before changing the existing sheet', async () => {
    const { deps, drive } = setup({
      batches: [[claimedRow('a', { image_attempt_id: 'attempt' })]]
    });
    deps.validateImageUses = vi.fn(async () => {
      throw new TeamFunctionError('IMAGE_PUBLICATION_REVOKED');
    });
    const summary = await runCatalogUpdaterTick(deps, { budgetMs: 8000 });
    expect(summary.updated).toBe(0);
    expect(drive.updateConvertedFile).not.toHaveBeenCalled();
    expect(deps.retry).toHaveBeenCalledWith('a', 'IMAGE_PUBLICATION_REVOKED', expect.any(Date));
  });
  it('uses verified public images without changing Drive image sharing', async () => {
    const { deps, drive } = setup({ batches: [[claimedRow('a')]] });
    drive.listAnyonePermissions = vi.fn(async () => []);
    drive.createAnyoneReaderPermission = vi.fn(async () => undefined);
    deps.drawImages = vi.fn(async () => [picture('unclassified')]);
    const summary = await runCatalogUpdaterTick(deps, { budgetMs: 8000 });
    expect(summary.updated).toBe(1);
    expect(drive.listAnyonePermissions).not.toHaveBeenCalled();
    expect(drive.createAnyoneReaderPermission).not.toHaveBeenCalled();
    const rows = deps.complete.mock.calls[0][3].snapshot.rows;
    expect(
      rows.every(
        r =>
          r.imageLink === 'https://media.example/image.jpg' &&
          r.pictureImage.classification.mode === 'unclassified'
      )
    ).toBe(true);
  });
  it('does not replace the catalog when image-only matching would guess custom text', async () => {
    const { deps, written } = setup({ batches: [[claimedRow('a', { refresh_texts: false })]] });
    deps.drawImages = vi.fn(async () => [picture()]);
    const summary = await runCatalogUpdaterTick(deps, { budgetMs: 8000 });
    expect(summary.updated).toBe(0);
    expect(written).toHaveLength(0);
    expect(deps.retry).toHaveBeenCalledWith('a', 'IMAGE_TEXT_PAIRING_CONFLICT', expect.any(Date));
  });
});

it('refuses legacy video replacement before any provider IO when publication owns the catalog', async () => {
  const h = setup({ batches: [[claimedRow('a')]] });
  h.deps.authorizeLegacyVideoWrite = vi.fn(async () => false);
  const result = await runCatalogUpdaterTick(h.deps, { budgetMs: 8000 });
  expect(result.updated).toBe(0);
  expect(result.failed).toBe(1);
  expect(h.deps.driveFor).not.toHaveBeenCalled();
  expect(h.deps.retry).toHaveBeenCalledWith('a', 'CATALOG_PUBLICATION_PENDING', expect.any(Date));
});

it('refreshes ordinary fields before due while preserving exact stored old video cells and leaving policy/spare alone', async () => {
  const h = setup({
    batches: [
      [
        claimedRow('a', {
          refresh_texts: true,
          spare_material_id: 'pending-copy',
          spare_link: 'https://fixture.invalid/PENDING'
        })
      ]
    ]
  });
  h.deps.authorizeLegacyVideoWrite = vi.fn(async () => false);
  const write = vi.fn(async () => {}),
    verify = vi.fn(async () => {});
  h.deps.prepareNonVideoUpdate = vi.fn(async () => ({
    contextToken: 'sealed',
    productCount: 3,
    videoCells: Array.from({ length: 3 }, (_, i) => `https://fixture.invalid/ACTIVE?row=${i}`),
    write,
    verify
  }));
  const result = await runCatalogUpdaterTick(h.deps, { budgetMs: 8000 });
  expect(result.updated).toBe(1);
  expect(h.drive.updateConvertedFile).not.toHaveBeenCalled();
  expect(write).toHaveBeenCalledTimes(1);
  expect(verify).toHaveBeenCalledTimes(1);
  const rows = write.mock.calls[0][0],
    column = 25;
  expect(rows.slice(2).map(row => row[column].v)).toEqual(
    Array.from({ length: 3 }, (_, i) => `https://fixture.invalid/ACTIVE?row=${i}`)
  );
  expect(JSON.stringify(rows)).not.toContain('/PENDING');
  expect(h.deps.beginWrite).toHaveBeenCalledWith(
    'a',
    expect.objectContaining({ nonVideoContextToken: 'sealed', swappedCopy: null })
  );
  expect(h.deps.complete).toHaveBeenCalledWith('a', expect.any(Number), null, expect.any(Object));
});
it('waits for a frozen row recipe before growth rather than silently dropping the profile flag', async () => {
  const h = setup({ batches: [[claimedRow('a', { grow_products: true })]] });
  h.deps.authorizeLegacyVideoWrite = vi.fn(async () => false);
  h.deps.prepareNonVideoUpdate = vi.fn(async () => ({
    contextToken: 'sealed',
    productCount: 3,
    videoCells: Array(3).fill(''),
    write: vi.fn(),
    verify: vi.fn()
  }));
  const result = await runCatalogUpdaterTick(h.deps, { budgetMs: 8000 });
  expect(result.updated).toBe(0);
  expect(h.deps.retry).toHaveBeenCalledWith('a', 'CATALOG_PUBLICATION_PENDING', expect.any(Date));
  expect(h.deps.beginWrite).not.toHaveBeenCalled();
});

describe('052 global update output', () => {
  for (const count of [100, 200])
    it(`refreshes all${count} rows despite a historical false image flag`, async () => {
      const { deps, drive } = setup({
        batches: [
          [
            claimedRow('global', {
              global_images: true,
              refresh_images: false,
              refresh_texts: false,
              product_count: count,
              image_attempt_id: '52000000-0000-4000-8000-000000001111'
            })
          ]
        ]
      });
      const image = {
        ...globalImageFixture(),
        classification: {
          mode: 'unclassified',
          garment: null,
          color: null,
          vocabularyVersion: 'catalog-clothing-v1',
          reason: 'unknown'
        }
      };
      deps.drawImages = vi.fn(async () => Array(count).fill(image));
      deps.readImageLink = vi.fn();
      deps.finalizeImageUses = vi.fn();
      deps.validateImageRows = vi.fn();
      const result = await runCatalogUpdaterTick(deps, { budgetMs: 8000 });
      expect(result.updated).toBe(1);
      expect(deps.drawImages).toHaveBeenCalledTimes(1);
      expect(deps.drawImages).toHaveBeenCalledWith(
        'team',
        count,
        expect.objectContaining({ contractVersion: 3, catalogId: 'global', scope: 'refresh' })
      );
      expect(deps.readImageLink).not.toHaveBeenCalled();
      expect(drive.listAnyonePermissions).toBeUndefined();
      const rows = deps.complete.mock.calls[0][3].snapshot.rows;
      expect(rows).toHaveLength(count);
      expect(
        rows.every(row => row.imageLink === image.publicUrl && row.pictureImage.kind === 'global')
      ).toBe(true);
      expect(deps.finalizeImageUses).toHaveBeenCalledWith(
        'team',
        '52000000-0000-4000-8000-000000001111',
        true
      );
    });
  it('does not publish a partial outgoing global recipe', async () => {
    const { deps, drive } = setup({
      batches: [
        [claimedRow('global', { global_images: true, refresh_images: false, product_count: 200 })]
      ]
    });
    deps.drawImages = vi.fn(async () => [globalImageFixture()]);
    const result = await runCatalogUpdaterTick(deps, { budgetMs: 8000 });
    expect(result.updated).toBe(0);
    expect(drive.updateConvertedFile).not.toHaveBeenCalled();
  });
});

describe('a run of many catalogs (2026-11-25)', () => {
  it('claims a sheet as soon as a place frees up, not when the slowest of three is done', async () => {
    const { deps, drive } = setup({
      batches: [[claimedRow('a'), claimedRow('b'), claimedRow('c')], [claimedRow('d')], []]
    });
    let releaseSlow!: () => void;
    const slow = new Promise<void>(resolve => (releaseSlow = resolve));
    const write = drive.updateConvertedFile;
    const order: string[] = [];
    // a is written only after d: with a batch that waits for its slowest, d would never be
    // claimed while a waits, and this tick would never finish.
    drive.updateConvertedFile = vi.fn(async (input: { fileId: string; bytes: Uint8Array }) => {
      if (input.fileId === 'drive-a') await slow;
      order.push(input.fileId);
      return write(input);
    });
    // Released once d is complete, so the fakes' single read-back slot is d's until then.
    const complete = deps.complete;
    deps.complete = vi.fn(async (...args: Parameters<typeof complete>) => {
      const done = await complete(...args);
      if (args[0] === 'd') releaseSlow();
      return done;
    });
    deps.claim = vi.fn(async (limit: number) => {
      const rows = [[claimedRow('a'), claimedRow('b'), claimedRow('c')], [claimedRow('d')], []][
        vi.mocked(deps.claim).mock.calls.length - 1
      ]!;
      expect(rows.length).toBeLessThanOrEqual(limit);
      return rows;
    });
    const summary = await runCatalogUpdaterTick(deps, { budgetMs: 8000 });
    expect(summary).toMatchObject({ claimed: 4, updated: 4 });
    // Only the places free at the moment are claimed: three at first, and the claim that
    // brought d asked for fewer, because a still held its place.
    const limits = vi.mocked(deps.claim).mock.calls.map(([limit]) => limit);
    expect(limits[0]).toBe(3);
    expect(limits[1]).toBeLessThan(3);
    // d was written while a was still waiting.
    expect(order.indexOf('drive-d')).toBeLessThan(order.indexOf('drive-a'));
  });

  function nonVideo(waits: number[], prepare: () => Promise<never>) {
    const ready = setup({ batches: [[claimedRow('a')]] });
    ready.deps.authorizeLegacyVideoWrite = vi.fn(async () => false);
    ready.deps.prepareNonVideoUpdate = vi.fn(prepare);
    ready.deps.takeSheetsReads = vi.fn(async () => waits.shift() ?? 0);
    ready.deps.defer = vi.fn(async () => true);
    ready.deps.sleep = vi.fn(async () => undefined);
    return ready;
  }

  it('hands a round back without a try or an error when the Drive owner’s Sheets minute is spent', async () => {
    const { deps } = nonVideo([45_000], async () => {
      throw new Error('must not read the sheet');
    });
    const summary = await runCatalogUpdaterTick(deps, { budgetMs: 8000 });
    expect(summary).toMatchObject({ updated: 0, failed: 0, skipped: 1 });
    expect(deps.takeSheetsReads).toHaveBeenCalledWith('cred', 4, 25_000);
    expect(deps.prepareNonVideoUpdate).not.toHaveBeenCalled();
    expect(deps.defer).toHaveBeenCalledWith('a', new Date(45_000));
    expect(deps.retry).not.toHaveBeenCalled();
    expect(deps.unknown).not.toHaveBeenCalled();
  });

  it('sleeps through a reserved short wait for the reads, then works as usual', async () => {
    const { deps } = nonVideo([11_000], async () => {
      throw new TeamFunctionError('SOURCE_CHANGED');
    });
    await runCatalogUpdaterTick(deps, { budgetMs: 8000 });
    // The wait was reserved: the reads are not asked for a second time.
    expect(deps.takeSheetsReads).toHaveBeenCalledOnce();
    expect(deps.sleep).toHaveBeenCalledExactlyOnceWith(11_000);
    expect(deps.prepareNonVideoUpdate).toHaveBeenCalledOnce();
    // A real refusal is still a failed try.
    expect(deps.retry).toHaveBeenCalledWith('a', 'SOURCE_CHANGED', expect.any(Date));
    expect(deps.defer).not.toHaveBeenCalled();
  });

  it('pauses a round Google told to slow down before anything was written', async () => {
    const { deps } = nonVideo([], async () => {
      throw new TeamFunctionError('RATE_LIMITED', { details: { retryAfterMs: 50_000 } });
    });
    const summary = await runCatalogUpdaterTick(deps, { budgetMs: 8000 });
    expect(summary).toMatchObject({ failed: 0, skipped: 1 });
    expect(deps.defer).toHaveBeenCalledWith('a', new Date(50_000));
    expect(deps.retry).not.toHaveBeenCalled();
  });

  it('keeps «slow down» after the write an unknown result: a lost reply never proves no write', async () => {
    const { deps } = setup({
      batches: [[claimedRow('a')]],
      failFor: { a: new TeamFunctionError('RATE_LIMITED') }
    });
    deps.defer = vi.fn(async () => true);
    await runCatalogUpdaterTick(deps, { budgetMs: 8000 });
    expect(deps.defer).not.toHaveBeenCalled();
    expect(deps.unknown).toHaveBeenCalledWith('a', 'RATE_LIMITED');
  });
});
