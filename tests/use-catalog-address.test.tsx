// @vitest-environment jsdom
import { renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { CatalogRegistryRow } from '../apps/web/src/api/team';
import { useCatalogAddress } from '../apps/web/src/team/product-catalog/useCatalogAddress';
import type { CatalogUpdaterClient } from '../apps/web/src/team/catalog-updater/useCatalogUpdater';

/** 091: the Explorer asks for a catalog's address by its material id, and is answered quietly. */

const TEAM = '23000000-0000-4000-8000-0000000000bb';
const rowOf = (catalogId: string, sheetUrl: string) =>
  ({ catalogId, sheetUrl }) as unknown as CatalogRegistryRow;

function stub(rows: CatalogRegistryRow[]) {
  const listCatalogManagerSnapshot = vi.fn(async () => ({ rows, invalidRowCount: 0 }));
  return {
    client: { listCatalogManagerSnapshot } as unknown as CatalogUpdaterClient,
    listCatalogManagerSnapshot
  };
}

describe('useCatalogAddress', () => {
  it('reads the address with one snapshot and does not poll', async () => {
    const { client, listCatalogManagerSnapshot } = stub([rowOf('cat-1', 'https://feed/1.csv')]);
    const { result, rerender } = renderHook(() => useCatalogAddress(TEAM, 'cat-1', client));
    expect(result.current).toBeNull();
    await waitFor(() => expect(result.current?.url).toBe('https://feed/1.csv'));
    rerender();
    expect(listCatalogManagerSnapshot).toHaveBeenCalledTimes(1);
  });

  it('is null for a material that is not a catalog', async () => {
    const { client, listCatalogManagerSnapshot } = stub([rowOf('cat-1', 'https://feed/1.csv')]);
    const { result } = renderHook(() => useCatalogAddress(TEAM, 'a-video', client));
    await waitFor(() => expect(listCatalogManagerSnapshot).toHaveBeenCalled());
    expect(result.current).toBeNull();
  });

  it('answers at once from the list the manager already read', async () => {
    const { client } = stub([rowOf('cat-2', 'https://feed/2.csv')]);
    const first = renderHook(() => useCatalogAddress(TEAM, 'cat-2', client));
    await waitFor(() => expect(first.result.current).not.toBeNull());
    const second = renderHook(() => useCatalogAddress(TEAM, 'cat-2', client));
    expect(second.result.current?.url).toBe('https://feed/2.csv');
  });

  it('shares one read between many callers, and reads nothing while disabled', async () => {
    const { client, listCatalogManagerSnapshot } = stub([
      rowOf('cat-3', 'https://feed/3.csv'),
      rowOf('cat-4', 'https://feed/4.csv')
    ]);
    const off = renderHook(() => useCatalogAddress(TEAM, 'cat-3', client, false));
    await Promise.resolve();
    expect(listCatalogManagerSnapshot).not.toHaveBeenCalled();
    expect(off.result.current).toBeNull();
    const a = renderHook(() => useCatalogAddress(TEAM, 'cat-3', client));
    const b = renderHook(() => useCatalogAddress(TEAM, 'cat-4', client));
    await waitFor(() => expect(a.result.current?.url).toBe('https://feed/3.csv'));
    await waitFor(() => expect(b.result.current?.url).toBe('https://feed/4.csv'));
    expect(listCatalogManagerSnapshot).toHaveBeenCalledTimes(1);
  });
});
