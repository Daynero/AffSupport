import { expect, it, vi } from 'vitest';
import {
  admitQuickCatalogs,
  runQuickCatalogRows
} from '../supabase/functions/drive-ops/quick-catalogs';
import { catalogNameFromSnapshot } from '../supabase/functions/drive-ops/product-catalog';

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

it('names each catalog from the accepted row, without an offer in quick mode', async () => {
  const rpc = vi.fn(async (name: string) => ({
    data:
      name === 'service_claim_quick_catalog_rows'
        ? [
            {
              actorId,
              attemptId: attemptKey,
              ordinal: 3,
              request: {
                ...request,
                idempotencyKey: `product-catalog:${attemptKey}`,
                nameSnapshot: {
                  date: '2026-12-01',
                  catalog: [
                    { kind: 'field', field: 'offer' },
                    { kind: 'separator', text: '-' },
                    { kind: 'field', field: 'ordinal' },
                    { kind: 'separator', text: '-' },
                    { kind: 'field', field: 'creative' },
                    { kind: 'field', field: 'creativeCount' }
                  ]
                }
              }
            }
          ]
        : true,
    error: null
  }));
  let generated: string | undefined;
  await runQuickCatalogRows({ rpc }, async request => {
    // Frozen with the request, so a resume or a read that finishes it names it the same.
    expect(request.nameTemplate).toMatchObject({ date: '2026-12-01', ordinal: 3 });
    generated = catalogNameFromSnapshot(request.nameTemplate!, {
      fileName: 'Clip.mp4',
      variant: 2,
      creativeCount: 3
    });
  });
  expect(generated).toBe('3-Clip+2');
});

it('waits for re-stitched variations without spending a claim, and reports their progress', async () => {
  const calls: Array<[string, Record<string, unknown>]> = [];
  const rpc = vi.fn(async (name: string, args: Record<string, unknown>) => {
    calls.push([name, args]);
    return {
      data:
        name === 'service_claim_quick_catalog_rows'
          ? [
              {
                actorId,
                attemptId: attemptKey,
                ordinal: 1,
                request: { ...request, idempotencyKey: `product-catalog:${attemptKey}` }
              }
            ]
          : true,
      error: null
    };
  });
  await runQuickCatalogRows({ rpc }, async () => ({
    outcome: 'preparing_video',
    catalogIntentId: attemptKey,
    videoSetId: attemptKey,
    requestedCount: 2,
    registeredCount: 1,
    state: 'preparing'
  }));
  expect(
    calls.find(([name]) => name === 'service_note_quick_catalog_row_progress')?.[1]
  ).toMatchObject({ p_done: 1, p_total: 2 });
  expect(calls.find(([name]) => name === 'service_settle_quick_catalog_row')?.[1]).toMatchObject({
    p_code: null,
    p_yield: true
  });
});
