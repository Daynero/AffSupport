// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { BulkTrashGroup, TeamMaterialRow } from '@video-compressor/shared';
import { rememberSpaceBackend } from '../apps/web/src/api/space-storage';
import { useBulkTrash, type BulkTrashClient } from '../apps/web/src/team/explorer/useBulkTrash';
import { setPrivateCacheScope } from '../apps/web/src/team/private-cache-scope';

const team = '37000000-0000-4000-8000-000000000041';
const actor = '37000000-0000-4000-8000-000000000042';
const rows = Array.from(
  { length: 31 },
  (_, i) =>
    ({
      id: `37000000-0000-4000-8000-${String(i + 400).padStart(12, '0')}`,
      name: `Catalog ${i}`,
      category: 'other'
    }) as TeamMaterialRow
);

beforeEach(() => {
  localStorage.clear();
  setPrivateCacheScope(actor, 'bulk-r2-owner');
  rememberSpaceBackend(team, 'r2');
});
afterEach(() => {
  cleanup();
  setPrivateCacheScope(null, 'bulk-r2-ended');
});

/** A hosted receipt that confirms what a trash request names, as R2's trigger does. */
function hosted() {
  let group: BulkTrashGroup | undefined;
  const set = (materialId: string, state: 'unknown' | 'confirmed') => {
    const item = group!.items.find(found => found.materialId === materialId)!;
    item.state = state;
  };
  const client = {
    listBulkTrash: vi.fn(async () => (group ? [structuredClone(group)] : [])),
    startBulkTrash: vi.fn(async (_team: string, id: string, ids: string[]) => {
      group = {
        id,
        teamId: team,
        actorId: actor,
        items: ids.map(materialId => ({
          materialId,
          idempotencyKey: `${id}:${materialId}`,
          state: 'queued',
          errorCode: null
        }))
      };
      return structuredClone(group);
    }),
    prepareBulkTrashItem: vi.fn(async () => structuredClone(group!)),
    markBulkTrashRequest: vi.fn(async (_team: string, _group: string, materialId: string) => {
      if (group!.items.find(item => item.materialId === materialId)!.state !== 'confirmed')
        set(materialId, 'unknown');
    }),
    trashMaterials: vi.fn(async (_team: string, ids: string[]) => {
      for (const id of ids) set(id, 'confirmed');
    })
  } satisfies BulkTrashClient;
  const tail = {
    trashMaterial: vi.fn(async ({ materialId }: { materialId: string }) => {
      set(materialId, 'confirmed');
      return undefined;
    })
  };
  return { client, tail, states: () => group!.items.map(item => item.state) };
}

async function start(server: ReturnType<typeof hosted>) {
  const view = renderHook(() => useBulkTrash(team, 0, server.client, actor));
  const settled = vi.fn();
  await act(async () => {
    await view.result.current.start(rows, server.tail, settled);
  });
  await waitFor(() => expect(settled).toHaveBeenCalled());
}

it('sends an R2 selection in whole batches instead of one file at a time', async () => {
  const server = hosted();
  await start(server);
  expect(server.client.trashMaterials.mock.calls.map(call => call[1].length)).toEqual([20, 11]);
  expect(server.tail.trashMaterial).not.toHaveBeenCalled();
  expect(server.states().every(state => state === 'confirmed')).toBe(true);
});

it('goes file by file only for a batch the server refused', async () => {
  const server = hosted();
  server.client.trashMaterials.mockRejectedValueOnce(new Error('refused'));
  await start(server);
  expect(server.client.trashMaterials).toHaveBeenCalledTimes(2);
  expect(server.tail.trashMaterial).toHaveBeenCalledTimes(20);
  expect(server.states().every(state => state === 'confirmed')).toBe(true);
});
