// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { BulkTrashGroup } from '@video-compressor/shared';
import { BulkTrashPanel } from '../apps/web/src/team/explorer/BulkTrashPanel';
import {
  BULK_TRASH_PANEL_DELAY_MS,
  bulkTrashPanelShown
} from '../apps/web/src/team/explorer/bulkTrashPanelShown';

/**
 * 090, FR-023: a short, clean delete ends with the toast alone; the panel is for a delete that
 * runs long or leaves something undone. The rule is one function so the catalog manager can take it.
 */

const item = (state: BulkTrashGroup['items'][number]['state'], n = 1) => ({
  materialId: `22000000-0000-4000-8000-00000000010${n}`,
  idempotencyKey: `key-${n}`,
  state,
  errorCode: state === 'failed' ? 'PERMISSION_DENIED' : null
});
const group = (...states: BulkTrashGroup['items'][number]['state'][]): BulkTrashGroup => ({
  id: '22000000-0000-4000-8000-000000000001',
  teamId: '22000000-0000-4000-8000-000000000011',
  actorId: '22000000-0000-4000-8000-000000000021',
  items: states.map((state, index) => item(state, index + 1))
});

beforeEach(() => {
  localStorage.setItem('language', 'en');
  vi.useFakeTimers();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  localStorage.clear();
});

it('shows the panel only for a long delete or a delete with something undone', () => {
  expect(bulkTrashPanelShown(group('running', 'queued'), 500)).toBe(false);
  expect(bulkTrashPanelShown(group('running', 'queued'), BULK_TRASH_PANEL_DELAY_MS)).toBe(true);
  expect(bulkTrashPanelShown(group('confirmed', 'confirmed'), 10_000)).toBe(false);
  expect(bulkTrashPanelShown(group('confirmed', 'failed'), 0)).toBe(true);
  expect(bulkTrashPanelShown(group('confirmed', 'unknown'), 0)).toBe(true);
  expect(bulkTrashPanelShown(group('confirmed'), 0, { hasNotes: true })).toBe(true);
});

it('keeps a quick clean delete off the screen, closing its group quietly', () => {
  const onVisible = vi.fn();
  const onDismiss = vi.fn();
  const view = render(
    <BulkTrashPanel
      quietWhenShort
      group={group('confirmed', 'confirmed')}
      rows={[]}
      uncertain={false}
      onVisible={onVisible}
      onDismiss={onDismiss}
    />
  );
  expect(view.container.textContent).toBe('');
  expect(onDismiss).toHaveBeenCalledWith('22000000-0000-4000-8000-000000000001');
});

it('appears once the work runs past the delay, and stays after it finishes', () => {
  const props = { rows: [], uncertain: false, onVisible: vi.fn(), onDismiss: vi.fn() };
  const view = render(<BulkTrashPanel quietWhenShort group={group('running')} {...props} />);
  expect(screen.queryByText('Move files to trash')).toBeNull();
  act(() => void vi.advanceTimersByTime(BULK_TRASH_PANEL_DELAY_MS + 50));
  expect(screen.getByText('Move files to trash')).toBeTruthy();
  view.rerender(<BulkTrashPanel quietWhenShort group={group('confirmed')} {...props} />);
  expect(screen.getByText('Move files to trash')).toBeTruthy();
});

it('shows a failure at once, and draws the panel as before when not asked to be quiet', () => {
  const props = { rows: [], uncertain: false, onVisible: vi.fn() };
  render(<BulkTrashPanel quietWhenShort group={group('confirmed', 'failed')} {...props} />);
  expect(screen.getByText('Move files to trash')).toBeTruthy();
  cleanup();
  render(<BulkTrashPanel group={group('confirmed', 'confirmed')} {...props} />);
  expect(screen.getByText('Move files to trash')).toBeTruthy();
});

it('tells of a folder that was too much for one call, and only of that one', () => {
  const both = group('failed', 'failed');
  for (const one of both.items) one.errorCode = 'STORAGE_UNAVAILABLE';
  render(
    <BulkTrashPanel
      group={both}
      rows={[]}
      uncertain={false}
      outOfTime={new Set([both.items[0]!.materialId])}
      onVisible={vi.fn()}
    />
  );
  expect(screen.getAllByText(/did not finish in one go, so nothing has changed/)).toHaveLength(1);
  expect(screen.getAllByText(/Soty storage is not answering/)).toHaveLength(1);
});
