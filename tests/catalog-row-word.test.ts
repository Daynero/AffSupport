// @vitest-environment jsdom

import { describe, expect, it } from 'vitest';
import type { CatalogRegistryRow } from '../apps/web/src/api/team';
import {
  catalogRowWord,
  type CatalogRowWord
} from '../apps/web/src/team/catalog-updater/catalogRowWord';
import { catalogWordTitle } from '../apps/web/src/team/catalog-updater/CatalogRowWordCell';
import { needsAttention } from '../apps/web/src/team/catalog-updater/catalogRowState';

/**
 * 091: a catalog's row says one word. Every condition the row used to spell out as a sentence is
 * read here, once and in one order, so the row cannot say two things at once.
 */

const NOW = Date.parse('2026-12-20T12:00:00Z');
const ago = (ms: number) => new Date(NOW - ms).toISOString();
const SET = '91000000-0000-4000-8000-000000000101';
const profile = (patch: Record<string, unknown>) =>
  patch as unknown as CatalogRegistryRow['profile'];

function row(patch: Partial<CatalogRegistryRow> = {}): CatalogRegistryRow {
  return {
    catalogId: '91000000-0000-4000-8000-000000000001',
    name: 'polo_v1_catalog',
    sheetUrl: 'https://docs.google.com/spreadsheets/d/x/edit',
    videoId: '91000000-0000-4000-8000-000000000002',
    videoName: 'polo.mp4',
    folderName: null,
    productCount: 4,
    createdAt: ago(86_400_000),
    lastUpdatedAt: null,
    updateCount: 0,
    inUpdater: false,
    lastUpdateError: null,
    updateInterval: null,
    nextRunAt: null,
    updatePending: false,
    updateStage: null,
    activeRoundAt: null,
    activeAttemptId: null,
    progressAttemptId: null,
    restitchOperationId: null,
    restitchProgress: null,
    restitchStage: null,
    folderDriveId: null,
    ...patch
  };
}

const round = (patch: Partial<CatalogRegistryRow> = {}) =>
  row({
    updatePending: true,
    updateStage: 'preparing',
    activeRoundAt: ago(5 * 60_000),
    activeAttemptId: '91000000-0000-4000-8000-000000000003',
    workHeartbeatAt: null,
    roundWorkerLive: false,
    roundNextAttemptAt: null,
    lastUpdateErrorAt: null,
    driveConnection: { state: 'connected', folderName: 'Root' },
    ...patch
  });

const generation = (
  state: NonNullable<CatalogRegistryRow['videoGeneration']>['state'],
  patch: Record<string, unknown> = {}
) =>
  ({
    setId: SET,
    requestedCount: 3,
    registeredCount: 1,
    state,
    ...patch
  }) as NonNullable<CatalogRegistryRow['videoGeneration']>;

interface Case {
  name: string;
  row: CatalogRegistryRow;
  queued?: boolean;
  expected: Pick<CatalogRowWord, 'word' | 'tone' | 'action'> & Partial<CatalogRowWord>;
}

const CASES: Case[] = [
  {
    name: 'a catalog of a folder the space left',
    row: row({ driveConnection: { state: 'detached', folderName: 'Old', spaceFolderName: 'New' } }),
    expected: { word: 'detached', tone: 'quiet', action: null }
  },
  {
    name: 'videos being stopped',
    row: row({ videoGeneration: generation('cancel_requested') }),
    expected: { word: 'stopping', tone: 'neutral', action: null }
  },
  {
    name: 'a press on «update» before the server answers',
    row: row({ profile: profile({ lastResult: 'failed' }), lastUpdateError: 'X' }),
    queued: true,
    expected: { word: 'queued', tone: 'neutral', action: 'stop' }
  },
  {
    name: 'background work that stalled',
    row: round({ videoGeneration: generation('accepted', { backgroundStalled: true }) }),
    expected: { word: 'waitsComputer', tone: 'attention', action: 'stop' }
  },
  {
    name: 'a wait for the computer by its code',
    row: round({ videoGeneration: generation('accepted', { waitReason: 'AGENT_REQUIRED' }) }),
    expected: { word: 'waitsComputer', tone: 'attention', action: 'stop', code: 'AGENT_REQUIRED' }
  },
  {
    name: 'a computer that has been silent for a long time while a round runs',
    row: round({ updateStage: 'waiting_video', executorSeenAt: ago(30 * 60_000) }),
    // Not a fault: it goes on when the computer wakes (owner, 2026-12-07).
    expected: { word: 'waitsComputer', tone: 'neutral', action: 'stop' }
  },
  {
    name: 'a round that kept the old video because the computer is silent',
    row: row({
      profile: profile({ lastResult: 'partial', restitch: true, restitchStatus: 'waiting' }),
      videoKept: { reason: 'COMPUTER_SILENT' } as CatalogRegistryRow['videoKept']
    }),
    expected: { word: 'waitsComputer', tone: 'attention', action: 'run' }
  },
  {
    name: 'a round standing on another error',
    row: round({ lastUpdateError: 'DRIVE_UNAVAILABLE', lastUpdateErrorAt: ago(60_000) }),
    expected: { word: 'failed', tone: 'danger', action: 'stop', code: 'DRIVE_UNAVAILABLE' }
  },
  {
    name: 'a refused re-stitch under way',
    row: round({
      updateStage: 'waiting_video',
      profile: profile({
        restitch: true,
        restitchStatus: 'blocked',
        restitchBlockedCode: 'RESTITCH_POOL_EMPTY'
      })
    }),
    expected: { word: 'failed', tone: 'danger', action: 'stop', code: 'RESTITCH_POOL_EMPTY' }
  },
  {
    name: 'the delivery check that follows a round',
    row: row({ profile: profile({ reconciliationRequired: true, lastResult: 'running' }) }),
    expected: { word: 'verifying', tone: 'neutral', action: null }
  },
  {
    name: 'a young doubt about the write is still a check',
    row: row({
      profile: profile({
        reconciliationRequired: true,
        lastResult: 'partial',
        updatedAt: ago(30_000)
      })
    }),
    expected: { word: 'verifying', tone: 'neutral', action: null }
  },
  {
    name: 'a round that re-stitches, with its count',
    row: round({
      updateStage: 'restitching',
      workHeartbeatAt: ago(5_000),
      restitchRound: { ready: 2, total: 5 },
      profile: profile({ restitch: true })
    }),
    expected: {
      word: 'restitching',
      tone: 'accent',
      action: 'stop',
      count: { ready: 2, total: 5 }
    }
  },
  {
    name: 'first videos made outside a round',
    row: row({ videoGeneration: generation('preparing') }),
    expected: {
      word: 'restitching',
      tone: 'accent',
      action: 'stop',
      count: { ready: 1, total: 3 }
    }
  },
  {
    name: 'a round that has not started anything yet',
    row: round(),
    expected: { word: 'queued', tone: 'neutral', action: 'stop' }
  },
  {
    name: 'a round that is moving',
    row: round({ updateStage: 'uploading', workHeartbeatAt: ago(5_000) }),
    expected: { word: 'updating', tone: 'accent', action: 'stop' }
  },
  {
    name: 'a result nobody could confirm',
    row: row({ profile: profile({ lastResult: 'unknown' }) }),
    expected: { word: 'unconfirmed', tone: 'attention', action: null }
  },
  {
    name: 'a delivery doubt that stood for minutes',
    row: row({
      profile: profile({
        reconciliationRequired: true,
        lastResult: 'partial',
        updatedAt: ago(10 * 60_000)
      })
    }),
    expected: { word: 'unconfirmed', tone: 'attention', action: null }
  },
  {
    name: 'an inconsistent attempt',
    row: row({ lastUpdateError: 'CATALOG_ATTEMPT_STATE_INCONSISTENT' }),
    expected: { word: 'unconfirmed', tone: 'attention', action: null }
  },
  {
    name: 'an update that failed',
    row: row({ lastUpdateError: 'DRIVE_UNAVAILABLE' }),
    expected: { word: 'failed', tone: 'danger', action: 'retry', code: 'DRIVE_UNAVAILABLE' }
  },
  {
    name: 'a next video the server refused',
    row: row({ profile: profile({ restitch: true, restitchStatus: 'blocked' }) }),
    expected: { word: 'failed', tone: 'danger', action: 'configure' }
  },
  {
    name: 'videos the server stopped itself',
    row: row({ videoGeneration: generation('canceled', { cancelCode: 'AGENT_REQUIRED' }) }),
    expected: { word: 'failed', tone: 'danger', action: 'retry', code: 'AGENT_REQUIRED' }
  },
  {
    name: 'a partial result',
    row: row({ profile: profile({ lastResult: 'partial' }), lastUpdatedAt: ago(3_600_000) }),
    expected: { word: 'partial', tone: 'attention', action: 'run' }
  },
  {
    name: 'a sheet updated while its next video is made',
    row: row({
      profile: profile({ lastResult: 'partial', restitch: true, restitchStatus: 'waiting' })
    }),
    expected: { word: 'updated', tone: 'quiet', action: 'run', keptVideo: true }
  },
  {
    name: 'the last update succeeded',
    row: row({ lastUpdatedAt: ago(3_600_000), updateCount: 3 }),
    expected: { word: 'updated', tone: 'quiet', action: 'run', at: ago(3_600_000) }
  },
  {
    name: 'a catalog nobody has updated',
    row: row(),
    expected: { word: 'new', tone: 'quiet', action: 'run' }
  }
];

describe('catalogRowWord', () => {
  it.each(CASES)('$name', ({ row: input, queued = false, expected }) => {
    expect(catalogRowWord(input, NOW, { queued })).toMatchObject(expected);
  });

  it('«queued» does not override a row that is already moving', () => {
    const moving = round({ updateStage: 'uploading', workHeartbeatAt: ago(5_000) });
    expect(catalogRowWord(moving, NOW, { queued: true }).word).toBe('updating');
  });

  it('every row gets exactly one word, and attention rows are the ones needing a person', () => {
    for (const { row: input } of CASES) {
      const result = catalogRowWord(input, NOW, { queued: false });
      expect(typeof result.word).toBe('string');
      expect(['quiet', 'neutral', 'accent', 'attention', 'danger']).toContain(result.tone);
      expect(needsAttention(input, NOW)).toBe(
        result.tone === 'attention' || result.tone === 'danger'
      );
    }
  });

  it('keeps a kept video calm: «updated» in the quiet tone, the hint in its tooltip data', () => {
    const kept = row({
      lastUpdatedAt: ago(3_600_000),
      profile: profile({ restitch: true, restitchStatus: 'preparing', lastResult: 'partial' })
    });
    const word = catalogRowWord(kept, NOW, { queued: false });
    expect(word).toMatchObject({ word: 'updated', tone: 'quiet', keptVideo: true });
    expect(word.at).toBeTruthy();
    expect(needsAttention(kept, NOW)).toBe(false);
  });

  it('says «updated» without a time for a catalog that was updated but has no stamps', () => {
    const word = catalogRowWord(row({ updateCount: 3, lastUpdatedAt: null }), NOW, {
      queued: false
    });
    expect(word).toMatchObject({ word: 'updated', tone: 'quiet' });
  });

  it('sends a refused re-stitch to the settings instead of a retry', () => {
    const blocked = row({ profile: profile({ restitch: true, restitchStatus: 'blocked' }) });
    expect(catalogRowWord(blocked, NOW, { queued: false })).toMatchObject({
      word: 'failed',
      action: 'configure'
    });
  });

  it("keeps a hanging stop on a silent computer as that computer's problem", () => {
    const stalled = row({
      updatePending: false,
      videoGeneration: generation('cancel_requested', { backgroundStalled: true })
    });
    expect(catalogRowWord(stalled, NOW, { queued: false })).toMatchObject({
      word: 'waitsComputer',
      tone: 'attention'
    });
    const quiet = row({ updatePending: false, videoGeneration: generation('cancel_requested') });
    expect(catalogRowWord(quiet, NOW, { queued: false }).word).toBe('stopping');
  });
});

describe('the sentence behind the word says one thing at a time', () => {
  const t = ((key: string) => key) as Parameters<typeof catalogWordTitle>[2];
  const said = (patch: Partial<CatalogRegistryRow>) => {
    const item = round({ updateStage: 'uploading', ...patch });
    return catalogWordTitle(item, catalogRowWord(item, NOW, { queued: false }), t, String, String);
  };
  const later = new Date(NOW + 60_000).toISOString();

  it('a round waiting for its next try does not also say it is writing', () => {
    expect(said({ roundNextAttemptAt: later })).toBe('catalogNextTryAlone');
  });

  it('a round a worker holds names its stage and no next try', () => {
    // As the server reports a held round: live lease, progress bound to the active attempt.
    expect(
      said({
        roundNextAttemptAt: later,
        roundWorkerLive: true,
        progressAttemptId: '91000000-0000-4000-8000-000000000003'
      })
    ).toBe('catalogUpdaterStageUploading');
  });
});

describe('catalogRowWord over every mix of the facts of a row', () => {
  it('always returns one known word with a tone and an action that agree', () => {
    const pending = [false, true];
    const results = ['running', 'success', 'partial', 'failed', 'unknown', undefined] as const;
    const errors = [
      null,
      'DRIVE_UNAVAILABLE',
      'AGENT_REQUIRED',
      'CATALOG_ATTEMPT_STATE_INCONSISTENT'
    ];
    const gens = [
      undefined,
      'accepted',
      'preparing',
      'unknown',
      'canceled',
      'cancel_requested'
    ] as const;
    const known = new Set([
      'new',
      'queued',
      'updating',
      'restitching',
      'verifying',
      'stopping',
      'updated',
      'partial',
      'failed',
      'unconfirmed',
      'waitsComputer',
      'detached'
    ]);
    let count = 0;
    for (const updatePending of pending)
      for (const reconciliationRequired of [false, true])
        for (const lastResult of results)
          for (const lastUpdateError of errors)
            for (const state of gens)
              for (const queued of [false, true]) {
                const input = row({
                  updatePending,
                  updateStage: updatePending ? 'preparing' : null,
                  lastUpdateError,
                  lastUpdatedAt: ago(3_600_000),
                  profile: profile({
                    restitch: true,
                    reconciliationRequired,
                    lastResult,
                    updatedAt: ago(10 * 60_000)
                  }),
                  ...(state
                    ? {
                        videoGeneration: generation(state, {
                          cancelCode: state === 'canceled' ? 'AGENT_REQUIRED' : undefined
                        })
                      }
                    : {})
                });
                const result = catalogRowWord(input, NOW, { queued });
                count++;
                const settled = catalogRowWord(input, NOW, { queued: false }).tone;
                expect(needsAttention(input, NOW)).toBe(
                  settled === 'attention' || settled === 'danger'
                );
                expect(known.has(result.word)).toBe(true);
                // A button that stops needs work to stop; one that retries needs something failed.
                if (result.action === 'retry') expect(result.word).toBe('failed');
                if (result.word === 'updated') expect(result.at).toBeTruthy();
                if (result.word === 'restitching' && result.count)
                  expect(result.count.total).toBeGreaterThan(0);
              }
    expect(count).toBe(2 * 2 * 6 * 4 * 6 * 2);
  });
});

describe('a change of content under way (091, wave 5)', () => {
  it('reads «changing» until the server names its own lock', () => {
    const quiet = row();
    expect(catalogRowWord(quiet, NOW, { queued: false, changing: true })).toMatchObject({
      word: 'changing',
      tone: 'neutral',
      action: null
    });
    expect(catalogRowWord(quiet, NOW, { queued: false }).word).not.toBe('changing');
    // A round that already holds the catalog is said by its own word, not by a second one.
    expect(catalogRowWord(round(), NOW, { queued: false, changing: true }).word).not.toBe(
      'changing'
    );
  });
});
