import { describe, expect, it, vi } from 'vitest';
import { TeamFunctionError } from '../supabase/functions/_shared/errors';
import {
  runPreviewWarmSlice,
  type PreviewWarmDependencies,
  type PreviewWarmRow
} from '../supabase/functions/_shared/preview-warm';

/**
 * Feature 011 (T040): the preview warm pass. Each claimed material ends as
 * ready (bytes stored, version recorded) or unavailable with a reason; provider
 * pressure stops the pass and leaves the rest pending for the next tick.
 *
 * Ready is recorded against the catalog's version of the file (production,
 * 2026-12-03): Drive's own number moves without the bytes moving, and a picture
 * committed against it was turned back to pending on every tick.
 */
function row(index: number, overrides: Partial<PreviewWarmRow> = {}): PreviewWarmRow {
  return {
    materialId: `material-${index}`,
    teamId: 'team-1',
    connectionId: 'connection-1',
    credentialId: 'credential-1',
    driveFileId: `drive-${index}`,
    resourceKey: null,
    driveVersion: `v${index}`,
    mimeType: 'image/png',
    ...overrides
  };
}

function dependencies(overrides: Partial<PreviewWarmDependencies> = {}) {
  const deps: PreviewWarmDependencies = {
    getFile: vi.fn(async (claimed: PreviewWarmRow) => ({
      trashed: false,
      mimeType: 'image/png',
      version: claimed.driveVersion,
      checksum: 'sum',
      thumbnailLink: 'https://lh3.googleusercontent.com/thumb'
    })),
    catalogChecksum: vi.fn(async () => null),
    fetchThumbnail: vi.fn(async () => ({
      status: 200,
      mimeType: 'image/jpeg',
      bytes: new Uint8Array(1024)
    })),
    store: vi.fn(async () => undefined),
    commit: vi.fn(async () => undefined),
    ...overrides
  };
  return deps;
}

describe('runPreviewWarmSlice', () => {
  it('stores each provider thumbnail and commits it against the version it was claimed at', async () => {
    const deps = dependencies();
    const summary = await runPreviewWarmSlice([row(1), row(2)], deps);
    expect(summary).toEqual({
      ready: 2,
      unavailable: 0,
      deferred: 0,
      behind: 0,
      stoppedEarly: null
    });
    // Versions agree: the catalog is not asked what it already answered.
    expect(deps.catalogChecksum).not.toHaveBeenCalled();
    expect(deps.store).toHaveBeenCalledTimes(2);
    expect(deps.store).toHaveBeenCalledWith(
      expect.stringMatching(/^[0-9a-f]{2}\/[0-9a-f]{64}\.thumbnail$/u),
      expect.any(Uint8Array),
      'image/jpeg',
      expect.objectContaining({ teamId: 'team-1', connectionId: 'connection-1' })
    );
    expect(deps.commit).toHaveBeenCalledWith(
      expect.objectContaining({ materialId: 'material-1' }),
      {
        state: 'ready',
        version: 'v1'
      }
    );
  });

  it('takes the same bytes under a newer Drive number as the file the catalog holds', async () => {
    const live = (version: string | null, checksum: string | null) => ({
      trashed: false,
      mimeType: 'image/png',
      version,
      checksum,
      thumbnailLink: 'https://lh3.googleusercontent.com/thumb'
    });
    const deps = dependencies({
      // Drive counts a rename or a share as a version; the bytes are the catalog's.
      getFile: vi
        .fn()
        .mockResolvedValueOnce(live('9', 'D41D8CD98F00B204E9800998ECF8427E'))
        .mockResolvedValueOnce(live(null, null)),
      catalogChecksum: vi.fn(async () => 'd41d8cd98f00b204e9800998ecf8427e')
    });
    const moved = row(1, { driveVersion: '4' });
    const unnumbered = row(2, { driveVersion: '7' });
    const summary = await runPreviewWarmSlice([moved, unnumbered], deps);
    expect(summary).toEqual({
      ready: 2,
      unavailable: 0,
      deferred: 0,
      behind: 0,
      stoppedEarly: null
    });
    // Ready against the catalog's number — the one the commit keeps and the prepared read
    // looks under — never against Drive's.
    expect(deps.commit).toHaveBeenNthCalledWith(1, moved, { state: 'ready', version: '4' });
    expect(deps.commit).toHaveBeenNthCalledWith(2, unnumbered, { state: 'ready', version: '7' });
    expect(deps.catalogChecksum).toHaveBeenCalledTimes(1);
    const paths = (deps.store as ReturnType<typeof vi.fn>).mock.calls.map(call => call[0]);
    const agreed = dependencies();
    await runPreviewWarmSlice([moved], agreed);
    expect(paths[0]).toBe((agreed.store as ReturnType<typeof vi.fn>).mock.calls[0]![0]);
  });

  it('leaves a file the catalog is behind on for the sync: no download, no store, no commit', async () => {
    const live = (checksum: string | null) => ({
      trashed: false,
      mimeType: 'video/mp4',
      version: '12',
      checksum,
      thumbnailLink: 'https://lh3.googleusercontent.com/thumb'
    });
    const deps = dependencies({
      getFile: vi
        .fn()
        .mockResolvedValueOnce(live('new-bytes')) // other bytes than the catalog knows
        .mockResolvedValueOnce(live('same')) // the catalog holds no checksum to compare
        .mockResolvedValueOnce(live(null)) // Drive gave none
        .mockResolvedValueOnce(live('same')) // a row that never had a version
        .mockResolvedValueOnce({ ...live('sum'), version: '11' }),
      catalogChecksum: vi.fn().mockResolvedValueOnce('old-bytes').mockResolvedValueOnce(null)
    });
    const rows = [
      row(1, { driveVersion: '11' }),
      row(2, { driveVersion: '11' }),
      row(3, { driveVersion: '11' }),
      row(4, { driveVersion: null }),
      row(5, { driveVersion: '11' })
    ];
    const summary = await runPreviewWarmSlice(rows, deps);
    // The four wait without costing a download; the fifth, behind them, is still served.
    expect(summary).toEqual({
      ready: 1,
      unavailable: 0,
      deferred: 0,
      behind: 4,
      stoppedEarly: null
    });
    expect(deps.fetchThumbnail).toHaveBeenCalledTimes(1);
    expect(deps.store).toHaveBeenCalledTimes(1);
    // Not committed: the lease keeps a waiting row out of the next tick's claim.
    expect(deps.commit).toHaveBeenCalledTimes(1);
    expect(deps.commit).toHaveBeenCalledWith(rows[4], { state: 'ready', version: '11' });
    expect(deps.catalogChecksum).toHaveBeenCalledTimes(2);
  });

  it('records the reason when the provider has nothing, refuses, or hands back the wrong thing', async () => {
    const deps = dependencies({
      getFile: vi
        .fn()
        .mockResolvedValueOnce({
          trashed: true,
          mimeType: 'image/png',
          version: 'v',
          checksum: null,
          thumbnailLink: 'x'
        })
        .mockResolvedValueOnce({
          trashed: false,
          mimeType: 'image/png',
          version: 'v',
          checksum: null,
          thumbnailLink: null
        })
        .mockResolvedValue({
          trashed: false,
          mimeType: 'image/png',
          version: 'v',
          checksum: null,
          thumbnailLink: 'https://lh3.googleusercontent.com/t'
        }),
      fetchThumbnail: vi
        .fn()
        .mockResolvedValueOnce({ status: 403, mimeType: 'image/jpeg', bytes: new Uint8Array(1) })
        .mockResolvedValueOnce({ status: 200, mimeType: 'text/html', bytes: new Uint8Array(1) })
        .mockResolvedValueOnce({
          status: 200,
          mimeType: 'image/jpeg',
          bytes: new Uint8Array(5 * 1024 * 1024)
        })
    });
    const summary = await runPreviewWarmSlice(
      [1, 2, 3, 4, 5].map(index => row(index, { driveVersion: 'v' })),
      deps
    );
    expect(summary).toEqual({
      ready: 0,
      unavailable: 5,
      deferred: 0,
      behind: 0,
      stoppedEarly: null
    });
    const reasons = (deps.commit as ReturnType<typeof vi.fn>).mock.calls.map(call => call[1]);
    expect(reasons).toEqual([
      { state: 'unavailable', reason: 'provider_missing' },
      { state: 'unavailable', reason: 'provider_missing' },
      { state: 'unavailable', reason: 'protected' },
      { state: 'unavailable', reason: 'unsupported' },
      { state: 'unavailable', reason: 'too_large' }
    ]);
    expect(deps.store).not.toHaveBeenCalled();
  });

  it('stops on provider pressure and leaves the rest pending, but skips a single broken file', async () => {
    const limited = dependencies({
      fetchThumbnail: vi
        .fn()
        .mockResolvedValueOnce({ status: 200, mimeType: 'image/png', bytes: new Uint8Array(10) })
        .mockRejectedValueOnce(new TeamFunctionError('RATE_LIMITED', { retryable: true }))
    });
    const summary = await runPreviewWarmSlice([row(1), row(2), row(3), row(4)], limited);
    expect(summary).toEqual({
      ready: 1,
      unavailable: 0,
      deferred: 3,
      behind: 0,
      stoppedEarly: 'RATE_LIMITED'
    });
    expect(limited.commit).toHaveBeenCalledTimes(1);

    const broken = dependencies({
      getFile: vi.fn().mockRejectedValueOnce(new Error('boom')).mockResolvedValue({
        trashed: false,
        mimeType: 'image/png',
        version: 'v',
        checksum: null,
        thumbnailLink: 'https://lh3.googleusercontent.com/t'
      })
    });
    const after = await runPreviewWarmSlice(
      [row(1, { driveVersion: 'v' }), row(2, { driveVersion: 'v' })],
      broken
    );
    expect(after).toEqual({
      ready: 1,
      unavailable: 1,
      deferred: 0,
      behind: 0,
      stoppedEarly: null
    });
    expect(broken.commit).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ materialId: 'material-1' }),
      {
        state: 'unavailable',
        reason: 'provider_missing'
      }
    );
  });
});
