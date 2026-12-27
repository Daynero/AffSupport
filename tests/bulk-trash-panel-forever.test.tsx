// @vitest-environment jsdom
import React from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { BulkTrashGroup } from '@video-compressor/shared';
import { BulkTrashPanel } from '../apps/web/src/team/explorer/BulkTrashPanel';

/**
 * 20270221110000: a deleted catalog waits in the trash for seven days, on Soty storage as on
 * Drive, so the panel of a plain delete says the trash. A delete for good does not use it.
 */

const group: BulkTrashGroup = {
  id: '22000000-0000-4000-8000-000000000001',
  teamId: '22000000-0000-4000-8000-000000000011',
  actorId: '22000000-0000-4000-8000-000000000021',
  items: [
    {
      materialId: '22000000-0000-4000-8000-000000000101',
      idempotencyKey: 'catalog-delete-key-1',
      state: 'confirmed',
      errorCode: null
    }
  ]
};
const rows = [{ id: group.items[0]!.materialId, name: 'TR 1' }];

beforeEach(() => localStorage.setItem('language', 'en'));
afterEach(() => {
  cleanup();
  localStorage.clear();
});

it('speaks of the trash, and never of deleting for good', () => {
  const view = render(
    <BulkTrashPanel group={group} rows={rows} uncertain={false} onVisible={vi.fn()} />
  );
  expect(screen.getByText('Move files to trash')).toBeTruthy();
  expect(screen.getByText('Moved to trash')).toBeTruthy();
  expect(view.container.textContent).not.toMatch(/forever/iu);
});

it('says the outcome, not «0 of 0», once the deleted catalogs took their lines with them', () => {
  const view = render(
    <BulkTrashPanel
      group={{ ...group, items: [] }}
      rows={[]}
      uncertain={false}
      onVisible={vi.fn()}
    />
  );
  expect(view.container.textContent).not.toMatch(/0 of 0|0 \/ 0/u);
});
