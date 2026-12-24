// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  parseSpaceStorageItemsPage,
  parseSpaceStorageView,
  type OwnSpaceStorage,
  type SpaceStorageView
} from '@video-compressor/shared';
import { clearSpaceStorageCaches, rememberSpaceBackend } from '../apps/web/src/api/space-storage';
import { ToastProvider } from '../apps/web/src/components/toast';
import { formatStorage } from '../apps/web/src/format';
import { publishSpaceStorageSignal } from '../apps/web/src/team/storage/spaceSignals';
import type { StorageItemsClient } from '../apps/web/src/team/storage/StorageItemsList';
import { StorageMeterPanel } from '../apps/web/src/team/storage/StorageMeterPanel';
import { SpaceStorageWarning } from '../apps/web/src/team/storage/SpaceStorageWarning';
import { clearSpaceStorageReads } from '../apps/web/src/team/storage/useSpaceStorage';

/**
 * «Пам'ять простору» as a buyer among buyers sees it: their files, a soft word when they take
 * noticeably more than the others, a plain one when something is about to stop them — and none of
 * the space's own numbers. The owner keeps the whole, with the way to «Хто скільки займає».
 */

const TEAM = '05791360-0000-4000-8000-0000000000aa';
const GB = 1_000_000_000;
const KINDS = ['materials', 'catalogs', 'process', 'attachments', 'versions', 'trash'] as const;

const segments = (gb: number) =>
  KINDS.map((category, index) => ({
    category,
    bytes: index === 0 ? BigInt(gb * GB) : 0n,
    objects: index === 0 ? 1 : 0,
    sharedBytes: 0n
  }));
const own = (gb: number, more: Partial<OwnSpaceStorage> = {}): SpaceStorageView => ({
  scope: 'own',
  own: {
    usedBytes: BigInt(gb * GB),
    segments: segments(gb),
    overPercent: null,
    limit: null,
    limitRoomBytes: null,
    teamRoom: null,
    ...more
  }
});
const whole = (people: boolean): SpaceStorageView => ({
  scope: 'space',
  people,
  summary: {
    capacityBytes: BigInt(360 * GB),
    usedBytes: BigInt(310 * GB),
    reservedBytes: 0n,
    revision: 1,
    poolBytes: 0n,
    segments: segments(310)
  }
});
const list = (): StorageItemsClient & { storageItems: ReturnType<typeof vi.fn> } => ({
  storageItems: vi.fn(async () => ({
    category: null,
    items: [
      {
        kind: 'file' as const,
        id: '05791360-0000-4000-8000-000000000001',
        name: 'Clip.mp4',
        category: 'process' as const,
        bytes: BigInt(6 * GB),
        sharedBytes: 0n,
        freedBytes: BigInt(6 * GB),
        authorId: null,
        authorName: null,
        at: null,
        parentFolderId: null,
        materialKind: 'video',
        mimeType: 'video/mp4',
        trashed: false
      }
    ],
    total: 12,
    nextCursor: null
  })),
  mutate: vi.fn(async () => ({})),
  emptyTrash: vi.fn(async () => ({}))
});

async function panel(view: SpaceStorageView, itemsClient = list()) {
  const shown = { view };
  render(
    <ToastProvider>
      <StorageMeterPanel
        teamId={TEAM}
        client={{ storageView: async () => shown.view }}
        itemsClient={itemsClient}
        canDelete
      />
    </ToastProvider>
  );
  await screen.findByTestId('space-storage-panel');
  return { shown, itemsClient, text: () => screen.getByTestId('space-storage-panel').textContent! };
}
const meter = () => document.querySelector<HTMLElement>('.ui-storage-meter')!;
const heat = () => Number(meter().style.getPropertyValue('--storage-heat'));

beforeEach(() => {
  localStorage.setItem('language', 'en');
  rememberSpaceBackend(TEAM, 'r2');
});
afterEach(() => {
  cleanup();
  clearSpaceStorageCaches();
  clearSpaceStorageReads();
  localStorage.clear();
  history.replaceState(null, '', '/');
});

describe('a buyer among buyers', () => {
  it('sees their own files, and neither the space’s size nor its free room', async () => {
    const { text } = await panel(own(46));
    expect(text()).toContain('Your files 46 GB');
    expect(text()).not.toMatch(/Free|Used|360| of /u);
    expect(text()).not.toContain('average');
    expect(meter().dataset.marked).toBe('false');
    expect(meter().dataset.level).toBe('ok');
    expect(screen.queryByRole('button', { name: 'Who takes how much' })).toBeNull();
  });

  it('is told of the average softly, and more warmly the further they are above it', async () => {
    const { shown, text } = await panel(own(46, { overPercent: 20 }));
    expect(text()).toContain('20% above the team’s average');
    expect(meter().dataset.marked).toBe('true');
    expect(Number(meter().style.getPropertyValue('--storage-mark'))).toBeCloseTo(1 / 1.2);
    const calm = heat();
    expect(calm).toBeLessThan(0.2);
    // Not a warning: nothing is being stopped.
    expect(document.querySelector('.ui-storage-meter-level')).toBeNull();

    for (const [over, words] of [
      [100, 'Twice the team’s average'],
      [200, 'Three times the team’s average'],
      [300, 'Several times the team’s average']
    ] as const) {
      shown.view = own(90, { overPercent: over });
      act(() => publishSpaceStorageSignal(TEAM, { kind: 'usage' } as never));
      await waitFor(() => expect(text()).toContain(words));
      expect(heat()).toBe(1);
    }
    shown.view = own(40);
    act(() => publishSpaceStorageSignal(TEAM, { kind: 'usage' } as never));
    await waitFor(() => expect(meter().dataset.marked).toBe('false'));
    expect(heat()).toBe(0);
  });

  it('opens their biggest files of every kind, without authors or a shared trash', async () => {
    const { itemsClient } = await panel(own(46, { overPercent: 20 }));
    fireEvent.click(screen.getByRole('button', { name: 'Largest files' }));
    await screen.findByText('Clip.mp4');
    expect(itemsClient.storageItems).toHaveBeenLastCalledWith(
      expect.objectContaining({ teamId: TEAM, category: null, own: true, sort: 'size' })
    );
    expect(screen.getByRole('heading', { name: 'Largest files' })).toBeTruthy();
    expect(screen.getByText('Processing results', { selector: '.space-storage-row span' }));
    fireEvent.click(screen.getByRole('button', { name: 'Full list · 12' }));
    expect(await screen.findByRole('radio', { name: 'Date' })).toBeTruthy();
    expect(screen.queryByRole('radio', { name: 'Author' })).toBeNull();

    fireEvent.click(document.querySelector('button[data-entry]')!);
    await waitFor(() =>
      expect(itemsClient.storageItems).toHaveBeenLastCalledWith(
        expect.objectContaining({ category: 'materials', own: true })
      )
    );
    expect(screen.queryByRole('button', { name: 'Empty trash' })).toBeNull();
  });

  it('hears plainly what is about to stop them, the nearest first', async () => {
    const { shown, text } = await panel(
      own(47, { limit: 'near', limitRoomBytes: BigInt(3 * GB), teamRoom: 'low' })
    );
    expect(text()).toContain('3 GB left of your limit');
    for (const [more, words] of [
      [{ limit: 'reached', limitRoomBytes: 0n, teamRoom: 'full' }, 'Your limit is used up'],
      [{ limit: 'near' }, 'Your limit is almost used up'],
      [{ teamRoom: 'full' }, 'The team is out of space'],
      [{ teamRoom: 'low' }, 'The team is almost out of space']
    ] as const) {
      shown.view = own(47, more);
      act(() => publishSpaceStorageSignal(TEAM, { kind: 'usage' } as never));
      await waitFor(() => expect(text()).toContain(words));
    }
  });

  it('is warned before bytes that would pass their limit, and not about the team’s numbers', async () => {
    const view = own(40, { limitRoomBytes: BigInt(10 * GB) });
    const client = { storageView: async () => view };
    const { rerender, container } = render(
      <SpaceStorageWarning teamId={TEAM} client={client} addBytes={9 * GB} />
    );
    await act(async () => {});
    expect(container.textContent).toBe('');
    rerender(<SpaceStorageWarning teamId={TEAM} client={client} addBytes={12 * GB} />);
    expect(container.textContent).toContain('Doesn’t fit in your limit');
    expect(container.textContent).toContain('Takes ≈ 12 GB, 10 GB left.');
  });
});

describe('the owner', () => {
  it('sees the whole space and goes from it to who takes how much', async () => {
    const { text } = await panel(whole(true));
    expect(text()).toContain('Used 310 GB of 360 GB');
    expect(meter().dataset.marked).toBeUndefined();
    expect(screen.queryByRole('button', { name: 'Largest files' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Who takes how much' }));
    await waitFor(() =>
      expect(location.pathname + location.search + location.hash).toBe(
        `/billing?space=${TEAM}#people`
      )
    );
  });

  it('has nowhere to go from a space with one buyer', async () => {
    await panel(whole(false));
    expect(screen.queryByRole('button', { name: 'Who takes how much' })).toBeNull();
  });
});

describe('sizes of storage', () => {
  it('are in the gigabytes a plan is sold in', () => {
    expect(formatStorage(20 * GB, 'en')).toBe('20 GB');
    expect(formatStorage(20 * GB, 'uk')).toBe('20 ГБ');
    expect(formatStorage(46.34 * GB, 'uk')).toBe('46,3 ГБ');
    expect(formatStorage(999, 'en')).toBe('999 B');
    expect(formatStorage(0, 'en')).toBe('0 B');
  });
});

describe('the server’s answer', () => {
  const answer = {
    scope: 'own',
    usedBytes: '5',
    segments: [{ category: 'materials', bytes: '5', objects: 1, sharedBytes: '0' }],
    overPercent: 20,
    limit: null,
    limitRoomBytes: null,
    teamRoom: 'low'
  };
  it('is read whole or not at all', () => {
    expect(parseSpaceStorageView(answer)).toMatchObject({
      ok: true,
      value: { scope: 'own', own: { usedBytes: 5n, overPercent: 20, teamRoom: 'low' } }
    });
    for (const wrong of [
      { scope: 'other' },
      { usedBytes: '6' },
      { overPercent: 10 },
      { overPercent: 340 },
      { limit: 'soon' },
      { limitRoomBytes: '-1' },
      { teamRoom: 'ok' }
    ])
      expect(parseSpaceStorageView({ ...answer, ...wrong }).ok).toBe(false);
    expect(parseSpaceStorageView(null).ok).toBe(false);
  });

  it('may list files of every category together', () => {
    const page = { category: null, items: [], total: 0, nextCursor: null };
    expect(parseSpaceStorageItemsPage(page).ok).toBe(true);
    expect(parseSpaceStorageItemsPage({ ...page, category: 'other' }).ok).toBe(false);
  });
});
