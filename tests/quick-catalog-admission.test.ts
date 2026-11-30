import { expect, it, vi } from 'vitest';
import {
  admitQuickCatalogs,
  runQuickCatalogRows
} from '../supabase/functions/drive-ops/quick-catalogs';

const teamId = 'c0790000-0000-4000-8000-000000000001';
const actorId = 'c0790000-0000-4000-8000-000000000002';
const attemptKey = 'c0790000-0000-4000-8000-000000000003';
const request = {
  teamId,
  videoMaterialId: 'c0790000-0000-4000-8000-000000000004',
  sourceLink: 'https://example.invalid/',
  productCount: 100
};

it('admits catalog requests without an account or offer and lets SQL assign child keys', async () => {
  const rpc = vi.fn(async () => ({ data: { attemptKey }, error: null }));
  await admitQuickCatalogs({ rpc }, actorId, { teamId, attemptKey, rows: [request] });
  expect(rpc).toHaveBeenCalledWith('service_admit_quick_catalogs', {
    p_team: teamId,
    p_actor: actorId,
    p_attempt_key: attemptKey,
    p_requests: [expect.objectContaining(request)]
  });
  const args = rpc.mock.calls[0] as unknown as [string, { p_requests: Record<string, unknown>[] }];
  expect(args[1].p_requests[0]).not.toHaveProperty('idempotencyKey');
});

it('settles each durable row independently after execution', async () => {
  const key = `product-catalog:${attemptKey}`;
  const row = { actorId, attemptId: attemptKey, request: { ...request, idempotencyKey: key } };
  const rpc = vi.fn(async (name: string) => ({
    data:
      name === 'service_claim_quick_catalog_rows'
        ? [
            { ...row, ordinal: 1 },
            { ...row, ordinal: 2 }
          ]
        : true,
    error: null
  }));
  const execute = vi.fn(async () => undefined);
  await expect(runQuickCatalogRows({ rpc }, execute)).resolves.toEqual({ claimed: 2, settled: 2 });
  expect(execute).toHaveBeenCalledWith(expect.objectContaining({ idempotencyKey: key }), actorId);
  expect(rpc).toHaveBeenCalledWith(
    'service_settle_quick_catalog_row',
    expect.objectContaining({ p_attempt: attemptKey, p_ordinal: 2 })
  );
});
