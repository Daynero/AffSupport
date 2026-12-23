import { beforeEach, describe, expect, it, vi } from 'vitest';
import { spaceTariffApi } from '../apps/web/src/api/team';
import { setPaidOwner } from '../apps/web/src/credits/access';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('../apps/web/src/lib/supabase', async importOriginal => ({
  ...(await importOriginal<typeof import('../apps/web/src/lib/supabase')>()),
  requireSupabaseClient: () => ({ rpc }),
  withFreshSession: <T>(run: () => T) => run()
}));

/** One focus wakes the space surface and the header chip; the server is asked once. */
describe('get_my_space_access', () => {
  beforeEach(() => {
    rpc.mockReset();
    rpc.mockImplementation(async () => ({ data: { mode: 'showcase' }, error: null }));
  });

  it('shares a reply within one burst, and asks again afterwards', async () => {
    setPaidOwner('a');
    const [first, second] = await Promise.all([
      spaceTariffApi.getMySpaceAccess(),
      spaceTariffApi.getMySpaceAccess()
    ]);
    expect(second).toBe(first);
    expect(rpc).toHaveBeenCalledTimes(1);

    await spaceTariffApi.getMySpaceAccess();
    expect(rpc).toHaveBeenCalledTimes(2);
  });

  it('never shares it with another account', async () => {
    setPaidOwner('a');
    const first = spaceTariffApi.getMySpaceAccess();
    setPaidOwner('b');
    await Promise.all([first, spaceTariffApi.getMySpaceAccess()]);
    expect(rpc).toHaveBeenCalledTimes(2);
  });
});
