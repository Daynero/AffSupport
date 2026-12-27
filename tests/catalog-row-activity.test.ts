import { describe, expect, it } from 'vitest';
import type { CatalogRegistryRow } from '../apps/web/src/api/team';
import { parseCatalogManagerRuntime } from '../apps/web/src/api/catalog-manager-runtime';
import {
  LIVE_WINDOW_MS,
  catalogComputerSilent,
  catalogDriveStanding,
  catalogRowActivity,
  catalogVideosAutoStopped,
  catalogVideosStoppable
} from '../apps/web/src/team/catalog-updater/catalogRowActivity';
import {
  needsAttention,
  videoKept,
  videoWaitsForComputer
} from '../apps/web/src/team/catalog-updater/catalogRowState';

/**
 * 072 П5: one answer for what a catalog row is doing — the stop button, the lock on its settings,
 * the bar and whether the bar moves. The owner saw «run» beside work still under way.
 */

const NOW = Date.parse('2026-11-25T12:00:00Z');
const ago = (ms: number) => new Date(NOW - ms).toISOString();
const SET = '72000000-0000-4000-8000-000000000101';

function row(patch: Partial<CatalogRegistryRow> = {}): CatalogRegistryRow {
  return {
    catalogId: '72000000-0000-4000-8000-000000000001',
    name: 'polo_v1_catalog',
    sheetUrl: 'https://docs.google.com/spreadsheets/d/x/edit',
    videoId: '72000000-0000-4000-8000-000000000002',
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
    activeAttemptId: '72000000-0000-4000-8000-000000000003',
    // A current server: the runtime fields are there, null when nothing was seen.
    workHeartbeatAt: null,
    roundWorkerLive: false,
    roundNextAttemptAt: null,
    lastUpdateErrorAt: null,
    driveConnection: { state: 'connected', folderName: 'Root' },
    ...patch
  });

describe('catalogRowActivity', () => {
  it('an idle catalog has nothing to stop and nothing to lock', () => {
    expect(catalogRowActivity(row(), NOW)).toMatchObject({ active: false, stop: null });
  });

  it('a round is stopped from the row; with a fresh sign of life its bar moves', () => {
    const activity = catalogRowActivity(round({ workHeartbeatAt: ago(30_000) }), NOW);
    expect(activity).toMatchObject({ active: true, stop: 'round', motion: 'live', code: null });
    expect(catalogRowActivity(round({ roundWorkerLive: true }), NOW).motion).toBe('live');
  });

  it('a sign of life older than the window is a still bar, with the next try when known', () => {
    const stale = round({
      workHeartbeatAt: ago(LIVE_WINDOW_MS + 1),
      roundNextAttemptAt: new Date(NOW + 60_000).toISOString()
    });
    expect(catalogRowActivity(stale, NOW)).toMatchObject({
      motion: 'waiting',
      retryAt: new Date(NOW + 60_000).toISOString()
    });
    // A time already past is not offered as «next try».
    expect(catalogRowActivity(round({ roundNextAttemptAt: ago(1000) }), NOW).retryAt).toBeNull();
  });

  // Root cause of «still updating, but the button says run»: work outside the round.
  it('videos made outside a round show Stop (not run)', () => {
    const creating = row({
      videoGeneration: { setId: SET, requestedCount: 2, registeredCount: 0, state: 'preparing' }
    });
    expect(catalogRowActivity(creating, NOW)).toMatchObject({ active: true, stop: 'videos' });
  });

  // Production 2026-12-04: first videos handed to a computer that was gone could not be stopped.
  it('the first videos can be stopped while they wait or are made, not while they stop', () => {
    const at = (state: NonNullable<CatalogRegistryRow['videoGeneration']>['state']) =>
      row({
        videoGeneration: { setId: SET, requestedCount: 1, registeredCount: 0, state, canStop: true }
      });
    for (const state of ['accepted', 'preparing', 'unknown'] as const)
      expect(catalogVideosStoppable(at(state))).toBe(true);
    for (const state of ['cancel_requested', 'canceled', 'ready'] as const)
      expect(catalogVideosStoppable(at(state))).toBe(false);
    // Only the catalog's creator is told `canStop`; nobody else is offered a stop that would be
    // answered «no permission».
    const others = row({
      videoGeneration: { setId: SET, requestedCount: 1, registeredCount: 0, state: 'accepted' }
    });
    expect(catalogVideosStoppable(others)).toBe(false);
    expect(catalogRowActivity(others, NOW)).toMatchObject({ active: true, stop: 'videos' });
    expect(catalogVideosStoppable(row())).toBe(false);
  });

  it('a set the server stopped itself is told apart from a stop a person pressed', () => {
    const stopped = (patch: Partial<CatalogRegistryRow> = {}, cancelCode?: string) =>
      row({
        videoGeneration: {
          setId: SET,
          requestedCount: 1,
          registeredCount: 0,
          state: 'canceled',
          ...(cancelCode ? { cancelCode } : {})
        },
        ...patch
      });
    expect(catalogVideosAutoStopped(stopped({}, 'AGENT_REQUIRED'))).toBe('AGENT_REQUIRED');
    expect(catalogVideosAutoStopped(stopped())).toBeNull();
    // A round already running in its place speaks for itself.
    expect(catalogVideosAutoStopped(stopped({ updatePending: true }, 'AGENT_REQUIRED'))).toBeNull();
    // Stopped videos are not work under way: the row offers «run» again.
    expect(catalogRowActivity(stopped({}, 'AGENT_REQUIRED'), NOW).active).toBe(false);
  });

  it('the delivery check after a round is the same update and cannot be stopped', () => {
    const verifying = row({
      profile: {
        reconciliationRequired: true,
        lastResult: 'running'
      } as CatalogRegistryRow['profile']
    });
    expect(catalogRowActivity(verifying, NOW)).toMatchObject({
      active: true,
      stop: 'verifying',
      motion: 'live'
    });
  });

  it('an error written during this round stands in the row; an older one does not', () => {
    const failing = round({
      lastUpdateError: 'DRIVE_UNAVAILABLE',
      lastUpdateErrorAt: ago(60_000)
    });
    expect(catalogRowActivity(failing, NOW)).toMatchObject({
      motion: 'problem',
      code: 'DRIVE_UNAVAILABLE'
    });
    expect(needsAttention(failing, NOW)).toBe(true);
    const earlier = round({
      lastUpdateError: 'DRIVE_UNAVAILABLE',
      lastUpdateErrorAt: ago(60 * 60_000)
    });
    expect(catalogRowActivity(earlier, NOW).motion).toBe('waiting');
    expect(needsAttention(earlier, NOW)).toBe(false);
    // A worker trying again right now is live work, not a standing error.
    expect(catalogRowActivity({ ...failing, roundWorkerLive: true }, NOW).motion).toBe('live');
  });

  it('a wait reason, a stalled computer and a refused re-stitch hold whatever moved before', () => {
    const waiting = round({
      workHeartbeatAt: ago(10_000),
      videoGeneration: {
        setId: SET,
        requestedCount: 1,
        registeredCount: 0,
        state: 'accepted',
        waitReason: 'AGENT_REQUIRED'
      }
    });
    expect(catalogRowActivity(waiting, NOW)).toMatchObject({
      motion: 'problem',
      code: 'AGENT_REQUIRED'
    });
    const unknownCode = round({
      videoGeneration: {
        setId: SET,
        requestedCount: 1,
        registeredCount: 0,
        state: 'accepted',
        waitReason: 'SOMETHING_NEWER'
      }
    });
    expect(catalogRowActivity(unknownCode, NOW).code).toBe('SOMETHING_NEWER');
    const stalled = round({
      videoGeneration: {
        setId: SET,
        requestedCount: 1,
        registeredCount: 0,
        state: 'accepted',
        backgroundStalled: true
      }
    });
    expect(catalogRowActivity(stalled, NOW)).toMatchObject({
      motion: 'stalled',
      code: 'AGENT_STALLED'
    });
    const refused = round({
      updateStage: 'waiting_video',
      profile: {
        restitch: true,
        restitchStatus: 'blocked',
        restitchBlockedCode: 'RESTITCH_POOL_EMPTY'
      } as CatalogRegistryRow['profile']
    });
    expect(catalogRowActivity(refused, NOW)).toMatchObject({
      motion: 'problem',
      code: 'RESTITCH_POOL_EMPTY'
    });
  });

  it('an older server without the runtime fields falls back to the round’s own report', () => {
    const legacy = row({
      updatePending: true,
      activeRoundAt: ago(60_000),
      activeAttemptId: 'a',
      progressAttemptId: 'a'
    });
    expect(catalogRowActivity(legacy, NOW).motion).toBe('live');
    expect(catalogRowActivity({ ...legacy, progressAttemptId: null }, NOW).motion).toBe('waiting');
  });
});

describe('catalogComputerSilent', () => {
  it('a round waiting for its video says so once the computer making it is silent', () => {
    const waiting = { updateStage: 'waiting_video' } as const;
    expect(
      catalogComputerSilent(round({ ...waiting, executorSeenAt: ago(30 * 60_000) }), NOW)
    ).toBe(true);
    // Seen within the window, never seen (another state says why), or an older server: no.
    expect(catalogComputerSilent(round({ ...waiting, executorSeenAt: ago(60_000) }), NOW)).toBe(
      false
    );
    expect(catalogComputerSilent(round({ ...waiting, executorSeenAt: null }), NOW)).toBe(false);
    expect(catalogComputerSilent(round(waiting), NOW)).toBe(false);
    // Not waiting for a video, or no round at all.
    expect(
      catalogComputerSilent(
        round({ updateStage: 'refreshing', executorSeenAt: ago(30 * 60_000) }),
        NOW
      )
    ).toBe(false);
    expect(catalogComputerSilent(row({ executorSeenAt: ago(30 * 60_000) }), NOW)).toBe(false);
  });
  it('an R2 catalog, whose row has no Drive connection, says so too (beta R2-A)', () => {
    const runtime = parseCatalogManagerRuntime({
      catalog_id: 'x',
      executor_seen_at: ago(9 * 60_000)
    });
    expect(runtime).toMatchObject({ executorSeenAt: ago(9 * 60_000), driveConnection: null });
    expect(catalogComputerSilent(round({ updateStage: 'waiting_video', ...runtime }), NOW)).toBe(
      true
    );
  });
});

describe('catalogDriveStanding', () => {
  it('a catalog of a folder the space no longer uses is not a «reconnect Drive» case', () => {
    expect(
      catalogDriveStanding(
        row({
          lastUpdateError: 'NEEDS_REAUTH',
          driveConnection: {
            state: 'detached',
            folderName: 'Old',
            spaceFolderName: 'New'
          }
        })
      )
    ).toBe('other_folder');
  });
  it('a Drive failure whose connection works again is offered a retry', () => {
    expect(
      catalogDriveStanding(
        row({ lastUpdateError: 'NEEDS_REAUTH', driveConnection: { state: 'connected' } })
      )
    ).toBe('restored');
    expect(
      catalogDriveStanding(
        row({ lastUpdateError: 'NEEDS_REAUTH', driveConnection: { state: 'needs_reauth' } })
      )
    ).toBe('reconnect');
    expect(catalogDriveStanding(row({ lastUpdateError: 'NEEDS_REAUTH' }))).toBeNull();
  });
});

describe('parseCatalogManagerRuntime', () => {
  it('an older server sends nothing and the row keeps its fallbacks', () => {
    expect(parseCatalogManagerRuntime({ catalog_id: 'x' })).toEqual({});
  });
  it('keeps what is well-formed and drops the rest', () => {
    expect(
      parseCatalogManagerRuntime({
        drive_connection: { state: 'detached', folderName: 'Old', spaceFolderName: 7 },
        work_heartbeat_at: 'not a date',
        round_next_attempt_at: '2026-11-25T12:01:00Z',
        round_worker_live: 'yes'
      })
    ).toEqual({
      lastUpdateErrorAt: null,
      workHeartbeatAt: null,
      roundNextAttemptAt: '2026-11-25T12:01:00Z',
      roundWorkerLive: false,
      executorSeenAt: null,
      videoKept: null,
      driveConnection: { state: 'detached', folderName: 'Old' }
    });
    expect(
      parseCatalogManagerRuntime({ drive_connection: { state: 'Not A State' } }).driveConnection
    ).toBeNull();
  });
});

describe('needsAttention', () => {
  // Owner, 2026-12-05: «Відео попереднє» is the sheet updated while the next video is made.
  const kept = row({
    inUpdater: true,
    profile: {
      restitch: true,
      restitchStatus: 'preparing',
      lastResult: 'partial'
    } as CatalogRegistryRow['profile']
  });

  it('does not count a catalog that kept its video while the next one is made', () => {
    expect(videoKept(kept)).toBe(true);
    expect(needsAttention(kept, NOW)).toBe(false);
  });

  it('counts a catalog whose video stayed because the computer does not answer', () => {
    // Production 2026-12-10 (space ec7bc82c): «Previous video» for two days, the computer gone.
    const silent = {
      ...kept,
      ...parseCatalogManagerRuntime({
        video_kept: { reason: 'COMPUTER_SILENT', computerSeenAt: '2026-12-07T19:35:00+00:00' }
      })
    };
    expect(silent.videoKept).toEqual({
      reason: 'COMPUTER_SILENT',
      computerSeenAt: '2026-12-07T19:35:00+00:00'
    });
    expect(
      parseCatalogManagerRuntime({
        video_kept: { reason: 'COMPUTER_SILENT', blockCode: 'RATE_LIMITED' }
      }).videoKept
    ).toEqual({ reason: 'COMPUTER_SILENT', blockCode: 'RATE_LIMITED' });
    expect(
      parseCatalogManagerRuntime({
        video_kept: { reason: 'COMPUTER_SILENT', blockCode: 'invalid/provider data' }
      }).videoKept
    ).toEqual({ reason: 'COMPUTER_SILENT' });
    expect(videoWaitsForComputer(silent)).toBe(true);
    expect(needsAttention(silent, NOW)).toBe(true);
    // A held publication is the person's own choice: the row stays calm.
    const held = {
      ...kept,
      ...parseCatalogManagerRuntime({ video_kept: { reason: 'PUBLICATION_HELD' } })
    };
    expect(videoWaitsForComputer(held)).toBe(false);
    expect(needsAttention(held, NOW)).toBe(false);
    // A value this web does not know is dropped, never the row.
    expect(
      parseCatalogManagerRuntime({ video_kept: { reason: 'SOMETHING_NEW' } }).videoKept
    ).toBeNull();
    expect(
      parseCatalogManagerRuntime({ video_kept: { reason: 'COMPUTER_SILENT', computerSeenAt: 'x' } })
        .videoKept
    ).toEqual({ reason: 'COMPUTER_SILENT' });
  });

  it('still counts a partial round without re-stitch, with an error or with a refused re-stitch', () => {
    const profile = kept.profile!;
    expect(needsAttention({ ...kept, profile: { ...profile, restitch: false } }, NOW)).toBe(true);
    expect(needsAttention({ ...kept, lastUpdateError: 'DRIVE_UNAVAILABLE' }, NOW)).toBe(true);
    expect(
      needsAttention({ ...kept, profile: { ...profile, restitchStatus: 'blocked' } }, NOW)
    ).toBe(true);
    expect(needsAttention({ ...kept, profile: { ...profile, lastResult: 'failed' } }, NOW)).toBe(
      true
    );
  });
});
