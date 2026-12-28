import { afterEach, describe, expect, it, vi } from 'vitest';

/** The trash list takes the server's date where it has one, and keeps the row where it has none. */
const rpc = vi.fn();
vi.mock('../apps/web/src/lib/supabase', async original => ({
  ...(await original<typeof import('../apps/web/src/lib/supabase')>()),
  requireSupabaseClient: () => ({ rpc }),
  withFreshSession: (run: () => unknown) => run()
}));

afterEach(() => rpc.mockReset());

describe('when a trashed row goes', () => {
  it('is read from delete_after, and is unknown without a usable one', async () => {
    const row = {
      id: '57000000-0000-4000-8000-0000000000b1',
      name: 'old.mp4',
      kind: 'file',
      trashed_at: '2026-12-28T10:00:00.000Z',
      parent_path_hint: null
    };
    rpc.mockReturnValue(
      Promise.resolve({
        data: [
          { ...row, delete_after: '2026-12-29T10:00:00.000Z' },
          row,
          { ...row, delete_after: 'soon' },
          { ...row, delete_after: null }
        ],
        error: null
      })
    );
    const { teamApi } = await import('../apps/web/src/api/team');
    const rows = await teamApi.listTrashedMaterials({ teamId: 'team' });
    expect(rows.map(item => item.deleteAfter)).toEqual([
      '2026-12-29T10:00:00.000Z',
      null,
      null,
      null
    ]);
  });
});
