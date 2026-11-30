// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { setPrivateCacheScope } from '../apps/web/src/team/private-cache-scope';
import {
  CatalogCreatedPublicationStatus,
  forgetCatalogPublications
} from '../apps/web/src/team/product-catalog/CatalogCreatedPublicationStatus';
import type { CatalogPublicationSnapshot } from '@video-compressor/shared';
const actor = '47000000-0000-4000-8000-000000000001',
  catalog = '47000000-0000-4000-8000-000000000002';
const snapshot: CatalogPublicationSnapshot = {
  catalogId: catalog,
  revision: 1,
  mode: 'scheduled',
  dueAt: '2030-01-01T12:00:00Z',
  timeZone: 'UTC',
  target: { kind: 'source', materialId: actor, sourceVersion: '1' },
  job: { id: actor, state: 'waiting', revision: 1, writerFence: null },
  active: null,
  serverNow: Date.now(),
  providerCas: 'unsupported'
};
beforeEach(() => {
  localStorage.setItem('language', 'en');
  setPrivateCacheScope(actor, 'owner');
});
afterEach(() => {
  cleanup();
  forgetCatalogPublications();
  localStorage.clear();
});
it('keeps the line’s room while it is read, and shows what was read last at once next time', async () => {
  // Beta 2026-11-19 (058): the line arrived half a second into every opening of a launch
  // and pushed the rest of the result down.
  let answer!: (value: CatalogPublicationSnapshot) => void;
  const read = vi.fn().mockImplementation(() => new Promise(resolve => (answer = resolve)));
  const first = render(
    <CatalogCreatedPublicationStatus teamId={actor} catalogId={catalog} read={read} />
  );
  const pending = first.container.querySelector('.catalog-publication-line')!;
  expect(pending.classList.contains('is-pending')).toBe(true);
  expect(pending.getAttribute('aria-busy')).toBe('true');
  await waitFor(() => expect(read).toHaveBeenCalledOnce());
  await act(async () => answer({ ...snapshot, writerMode: 'video_columns' }));
  expect(screen.getByText(/Creative-link publication is scheduled for/)).toBeTruthy();
  first.unmount();

  // Opened again: the line is there in the first frame, and the read still runs under it.
  const again = vi.fn().mockImplementation(() => new Promise(() => {}));
  render(<CatalogCreatedPublicationStatus teamId={actor} catalogId={catalog} read={again} />);
  expect(screen.getByText(/Creative-link publication is scheduled for/)).toBeTruthy();
  await waitFor(() => expect(again).toHaveBeenCalledOnce());
});
it('does not say publication is pending when immediate creation has no publication job', async () => {
  const read = vi.fn().mockResolvedValue({
    ...snapshot,
    revision: 0,
    mode: 'immediate',
    dueAt: null,
    timeZone: null,
    job: null
  });
  const view = render(
    <CatalogCreatedPublicationStatus teamId={actor} catalogId={catalog} read={read} />
  );
  await waitFor(() => expect(read).toHaveBeenCalledOnce());
  await waitFor(() => expect(view.container.querySelector('.catalog-publication-line')).toBeNull());
});

it('shows source-only scheduled publication separately from the created table', async () => {
  const read = vi.fn().mockResolvedValue(snapshot);
  render(<CatalogCreatedPublicationStatus teamId={actor} catalogId={catalog} read={read} />);
  expect(await screen.findByText(/Creative-link publication is scheduled for/)).toBeTruthy();
  expect(screen.getByText(/cannot safely update catalog cells/)).toBeTruthy();
  expect(screen.queryByText('The last creative-link publication was verified.')).toBeNull();
});
it('shows the planned time without an obsolete unsupported warning when the narrow writer is enabled', async () => {
  const read = vi.fn().mockResolvedValue({ ...snapshot, writerMode: 'video_columns' });
  render(<CatalogCreatedPublicationStatus teamId={actor} catalogId={catalog} read={read} />);
  expect(await screen.findByText(/Creative-link publication is scheduled for/)).toBeTruthy();
  expect(screen.queryByText(/cannot safely update catalog cells/)).toBeNull();
  expect(screen.queryByText('The last creative-link publication was verified.')).toBeNull();
});
it('suppresses a previous actor publication read after scope changes', async () => {
  let resolve!: (value: CatalogPublicationSnapshot) => void;
  const read = vi.fn().mockImplementation(
    () =>
      new Promise(r => {
        resolve = r;
      })
  );
  render(<CatalogCreatedPublicationStatus teamId={actor} catalogId={catalog} read={read} />);
  await waitFor(() => expect(read).toHaveBeenCalledOnce());
  const original = resolve;
  await act(async () => {
    setPrivateCacheScope(catalog, 'viewer');
    original(snapshot);
  });
  expect(screen.queryByText(/Creative-link publication is scheduled for/)).toBeNull();
});
it('does not call a past, unverified due time "scheduled"', async () => {
  // Beta 2026-11-09: the result card said "scheduled for 8 Nov 23:18" an hour after that time.
  const read = vi.fn().mockResolvedValue({
    ...snapshot,
    writerMode: 'video_columns',
    dueAt: '2026-11-08T21:18:00Z',
    serverNow: Date.parse('2026-11-08T22:30:00Z'),
    job: { ...snapshot.job!, state: 'unknown' }
  });
  render(<CatalogCreatedPublicationStatus teamId={actor} catalogId={catalog} read={read} />);
  expect(
    await screen.findByText(/has passed, but the write to the table is not confirmed/)
  ).toBeTruthy();
  expect(screen.queryByText(/Creative-link publication is scheduled for/)).toBeNull();
});
it('says it waits for the videos when the time has come but the set is still being made', async () => {
  const read = vi.fn().mockResolvedValue({
    ...snapshot,
    writerMode: 'video_columns',
    dueAt: '2026-11-09T07:00:00Z',
    serverNow: Date.parse('2026-11-09T07:03:00Z'),
    targetObservation: { basis: 'indexed', state: 'preparing' },
    job: { ...snapshot.job!, state: 'retry_wait' }
  });
  render(<CatalogCreatedPublicationStatus teamId={actor} catalogId={catalog} read={read} />);
  expect(await screen.findByText(/Waiting for all videos to be ready/)).toBeTruthy();
  expect(screen.queryByText(/not confirmed yet/)).toBeNull();
});
it('names the scheduled time in the app language, 24-hour, with a city instead of a zone id', async () => {
  const read = vi.fn().mockResolvedValue({ ...snapshot, timeZone: 'Europe/Kiev' });
  render(<CatalogCreatedPublicationStatus teamId={actor} catalogId={catalog} read={read} />);
  const status = await screen.findByText(/Creative-link publication is scheduled for/);
  expect(status.textContent).toMatch(/14:00/);
  expect(status.textContent).toMatch(/\(Kyiv\)/);
  expect(status.textContent).not.toMatch(/Europe\/Kiev|AM|PM/);
});
it('stops promising the time once the canceled creation held the publication', async () => {
  // 1.4.3 QA S6b: after «Скасувати створення відео» the card still said
  // «заплановано на … 20:20 (Київ)» while the publication was held.
  const read = vi.fn().mockResolvedValue({ ...snapshot, writerMode: 'video_columns' });
  const { rerender } = render(
    <CatalogCreatedPublicationStatus
      teamId={actor}
      catalogId={catalog}
      read={read}
      refresh="preparing:0"
    />
  );
  expect(await screen.findByText(/Creative-link publication is scheduled for/)).toBeTruthy();
  read.mockResolvedValue({
    ...snapshot,
    writerMode: 'video_columns',
    mode: 'held',
    dueAt: null,
    timeZone: null,
    job: { ...snapshot.job!, state: 'held' }
  });
  rerender(
    <CatalogCreatedPublicationStatus
      teamId={actor}
      catalogId={catalog}
      read={read}
      refresh="canceled:0"
      videoCanceled
    />
  );
  expect(
    await screen.findByText(/will not be published: video generation was canceled/)
  ).toBeTruthy();
  expect(screen.queryByText(/Creative-link publication is scheduled for/)).toBeNull();
});
it('turns a scheduled line into waiting for videos when the time passes on screen', async () => {
  // 1.4.3 QA S2: 19:42 passed with the dialog open and it still said «заплановано на 19:42».
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    const now = Date.now();
    const pending = {
      ...snapshot,
      writerMode: 'video_columns' as const,
      dueAt: new Date(now + 5_000).toISOString(),
      serverNow: now,
      targetObservation: { basis: 'indexed' as const, state: 'preparing' as const }
    };
    const read = vi.fn().mockResolvedValue(pending);
    render(<CatalogCreatedPublicationStatus teamId={actor} catalogId={catalog} read={read} />);
    expect(await screen.findByText(/Creative-link publication is scheduled for/)).toBeTruthy();
    read.mockResolvedValue({ ...pending, serverNow: now + 16_000 });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(16_000);
    });
    expect(await screen.findByText(/Waiting for all videos to be ready/)).toBeTruthy();
    expect(read.mock.calls.length).toBeGreaterThan(1);
  } finally {
    vi.useRealTimers();
  }
});
it('does not call a link overdue right after its videos became ready, and catches the caller up', async () => {
  // 1.4.3 QA round 9: the due time passed while the videos were made; when they became
  // ready the line said «…минув, але запис у таблицю ще не підтверджено» for the ~15 s
  // the write took, beside a count still showing 2 of 3.
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    const now = Date.now();
    const waiting = {
      ...snapshot,
      writerMode: 'video_columns' as const,
      // Two minutes past due, well beyond the old one-minute grace.
      dueAt: new Date(now - 120_000).toISOString(),
      serverNow: now,
      targetObservation: { basis: 'indexed' as const, state: 'preparing' as const },
      job: { ...snapshot.job!, state: 'retry_wait' as const }
    };
    const read = vi.fn().mockResolvedValue(waiting);
    const onTargetReady = vi.fn();
    render(
      <CatalogCreatedPublicationStatus
        teamId={actor}
        catalogId={catalog}
        read={read}
        onTargetReady={onTargetReady}
      />
    );
    expect(await screen.findByText(/Waiting for all videos to be ready/)).toBeTruthy();
    // The videos are ready now; the write is under way.
    read.mockResolvedValue({
      ...waiting,
      serverNow: now + 5_000,
      targetObservation: { basis: 'indexed' as const, state: 'available' as const },
      job: { ...snapshot.job!, state: 'applying' as const }
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });
    await waitFor(() => expect(onTargetReady).toHaveBeenCalledOnce());
    expect(
      screen.queryByText(/has passed, but the write to the table is not confirmed/)
    ).toBeNull();
    // No longer applying and still unconfirmed: the grace counts from readiness.
    read.mockResolvedValue({
      ...waiting,
      serverNow: now + 30_000,
      targetObservation: { basis: 'indexed' as const, state: 'available' as const },
      job: { ...snapshot.job!, state: 'waiting' as const }
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(25_000);
    });
    expect(
      screen.queryByText(/has passed, but the write to the table is not confirmed/)
    ).toBeNull();
    read.mockResolvedValue({
      ...waiting,
      serverNow: now + 70_000,
      targetObservation: { basis: 'indexed' as const, state: 'available' as const },
      job: { ...snapshot.job!, state: 'waiting' as const }
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(40_000);
    });
    expect(
      await screen.findByText(/has passed, but the write to the table is not confirmed/)
    ).toBeTruthy();
    expect(onTargetReady).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
  }
});
