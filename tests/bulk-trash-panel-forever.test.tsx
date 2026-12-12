// @vitest-environment jsdom
import React from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { BulkTrashGroup } from '@video-compressor/shared';
import { BulkTrashPanel } from '../apps/web/src/team/explorer/BulkTrashPanel';

/**
 * Owner, 2026-12-05: a catalog of a space on Soty storage is deleted at once and for good
 * (20261227220000). The catalog manager's panel said «Перенесення файлів до кошика» and «У
 * кошику» about catalogs that never wait in a trash; a Drive space keeps those words.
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

it('speaks of deleting for good in a space on Soty storage, and of the trash on Drive', () => {
  const view = render(
    <BulkTrashPanel group={group} rows={rows} uncertain={false} forever onVisible={vi.fn()} />
  );
  expect(screen.getByText('Deleting catalogs')).toBeTruthy();
  expect(screen.getByText('Deleted forever')).toBeTruthy();
  expect(view.container.textContent).not.toMatch(/trash/iu);
  cleanup();

  render(<BulkTrashPanel group={group} rows={rows} uncertain={false} onVisible={vi.fn()} />);
  expect(screen.getByText('Move files to trash')).toBeTruthy();
  expect(screen.getByText('Moved to trash')).toBeTruthy();
});

it('says the outcome, not «0 of 0», once the deleted catalogs took their lines with them', () => {
  const view = render(
    <BulkTrashPanel
      group={{ ...group, items: [] }}
      rows={[]}
      uncertain={false}
      forever
      onVisible={vi.fn()}
    />
  );
  expect(screen.getByText('Deleted forever')).toBeTruthy();
  expect(view.container.textContent).not.toMatch(/0 of 0|0 \/ 0/u);
});
