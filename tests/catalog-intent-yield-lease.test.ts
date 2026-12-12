import { expect, it, vi } from 'vitest';
import { catalogIntentStore } from '../supabase/functions/drive-ops/catalog-durable';

const intent = {
  id: 'c0790000-0000-4000-8000-0000000000a1',
  variant: 1,
  state: 'planning',
  fence: '7',
  attempt: 1,
  checkpoint: {},
  result: null,
  operationId: null
};

it('gives the lease back when a step outside a Launch stops to wait', async () => {
  const rpc = vi.fn(async () => ({ data: true, error: null }));
  const store = catalogIntentStore(
    { rpc } as never,
    'c0790000-0000-4000-8000-000000000001',
    'c0790000-0000-4000-8000-000000000002',
    'c0790000-0000-4000-8000-000000000003',
    'product-catalog:c0790000-0000-4000-8000-000000000004'
  );
  await store.yieldLease?.(intent, 'c0790000-0000-4000-8000-0000000000b1');
  expect(rpc).toHaveBeenCalledWith('service_yield_catalog_intent_lease', {
    p_team: 'c0790000-0000-4000-8000-000000000001',
    p_intent: intent.id,
    p_actor: 'c0790000-0000-4000-8000-000000000003',
    p_owner: 'c0790000-0000-4000-8000-0000000000b1',
    p_fence: '7'
  });
});

it('leaves a Launch to hand its lease on itself', () => {
  const store = catalogIntentStore(
    { rpc: vi.fn() } as never,
    'c0790000-0000-4000-8000-000000000001',
    'c0790000-0000-4000-8000-000000000002',
    'c0790000-0000-4000-8000-000000000003',
    'launch:x:catalog',
    { generationId: 'g', owner: 'o', fence: '1', stage: () => 'catalog' }
  );
  expect(store.yieldLease).toBeUndefined();
});
