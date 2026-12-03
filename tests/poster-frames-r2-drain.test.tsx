// @vitest-environment jsdom
import { renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const claim = vi.fn();
const request = vi.fn(async () => true);

vi.mock('../apps/web/src/api/client', () => ({
  requestSpaceDerivatives: (...args: unknown[]) => request(...(args as [])),
  requestTeamPosterFrame: vi.fn(),
  spaceDerivativesAgentReady: vi.fn(async () => true)
}));
vi.mock('../apps/web/src/api/space-storage', () => ({
  isR2Space: () => true,
  spaceStorageApi: { claimDerivativeJob: (...args: unknown[]) => claim(...(args as [])) }
}));
vi.mock('../apps/web/src/api/team', () => ({ teamApi: {} }));

const { usePosterFrames } = await import('../apps/web/src/team/explorer/usePosterFrames');

const TEAM = '17d5b2c2-fffd-49c3-a006-d86317450be0';
const rows = [
  { id: 'a', kind: 'video', previewState: 'pending' },
  { id: 'b', kind: 'image', previewState: 'pending' }
] as never[];

function visibility(state: 'visible' | 'hidden') {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
}

afterEach(() => {
  claim.mockReset();
  request.mockClear();
  visibility('visible');
});

describe('R2 picture backfill from an open folder', () => {
  it('keeps handing jobs to Soty until the space has none left, not five per look', async () => {
    visibility('visible');
    let left = 12;
    claim.mockImplementation(async () => (left-- > 0 ? { id: `job-${left}` } : null));
    renderHook(() => usePosterFrames({ teamId: TEAM, rows, enabled: true, onRendered: () => {} }));
    await waitFor(() => expect(claim).toHaveBeenCalledTimes(13));
    expect(request).toHaveBeenCalledTimes(12);
  });

  it('stops the moment the tab is hidden', async () => {
    visibility('visible');
    claim.mockImplementation(async () => {
      if (claim.mock.calls.length === 3) visibility('hidden');
      return { id: 'job' };
    });
    renderHook(() => usePosterFrames({ teamId: TEAM, rows, enabled: true, onRendered: () => {} }));
    await waitFor(() => expect(request).toHaveBeenCalledTimes(3));
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(claim).toHaveBeenCalledTimes(3);
  });
});
