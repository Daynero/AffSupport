// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { CatalogUpdateAttempt } from '@video-compressor/shared';
import { CatalogStatusDetails } from '../apps/web/src/team/catalog-updater/CatalogStatusDetails';
import { en } from '../apps/web/src/locales/en';

/**
 * 072 П5: «Поточна проблема: Підключення до Drive треба поновити…» on a catalog of a folder the
 * space no longer uses told the owner to do something that could not help. The history now says
 * what happened, whether it is serious and what to do, from where the catalog stands with Drive.
 */

beforeEach(() => localStorage.setItem('language', 'en'));
afterEach(cleanup);

const failed: CatalogUpdateAttempt = {
  attemptId: 'failed',
  catalogId: 'catalog',
  trigger: 'manual',
  startedAt: '2026-11-10T11:39:59Z',
  endedAt: '2026-11-11T10:25:01Z',
  stage: null,
  result: 'failed',
  failureCode: 'NEEDS_REAUTH',
  deliveryVerifiedAt: null,
  profileVersion: 1,
  profileSnapshot: null,
  actualChanges: null
} as CatalogUpdateAttempt;

const base = {
  teamId: 'team',
  catalogId: 'catalog',
  currentFailureCode: 'NEEDS_REAUTH',
  load: vi.fn(async () => [failed]),
  onRetry: vi.fn()
};

it('names a catalog of the previous folder as such, with no reconnect and no retry', async () => {
  render(
    <CatalogStatusDetails
      {...base}
      driveConnection={{ state: 'detached', folderName: 'Old', spaceFolderName: 'New' }}
    />
  );
  // The sentence about the folder and the way on are the window's head now, not this list's.
  // The past failure is told as what it was, not «reconnect Drive».
  expect(await screen.findByText(en.catalogOtherFolderAttemptReason)).toBeTruthy();
  expect(screen.queryByRole('button', { name: en.catalogUpdaterRetryNow })).toBeNull();
  expect(screen.queryByText(en.catalogUpdaterCurrentProblem)).toBeNull();
});

it('a Drive failure whose Drive works again offers the retry, not a scary problem', async () => {
  render(<CatalogStatusDetails {...base} driveConnection={{ state: 'connected' }} />);
  fireEvent.click(await screen.findByRole('button', { name: en.catalogUpdaterRetryNow }));
  expect(base.onRetry).toHaveBeenCalledWith('failed');
  // One retry, under the head: not a second one under the list.
  expect(screen.getAllByRole('button', { name: en.catalogUpdaterRetryNow })).toHaveLength(1);
});

it('a connection that needs signing in again says so in plain words', async () => {
  render(<CatalogStatusDetails {...base} driveConnection={{ state: 'needs_reauth' }} />);
  // The way on is one button to the space settings, not a paragraph about it.
  expect(await screen.findByText(en.catalogUpdaterResult_failed)).toBeTruthy();
  expect(screen.queryByText(en.catalogUpdaterCurrentProblem)).toBeNull();
});

it('keeps each try on one line with its details folded', async () => {
  render(<CatalogStatusDetails {...base} driveConnection={{ state: 'connected' }} />);
  const toggle = await screen.findByRole('button', { name: en.catalogUpdaterDetails });
  expect(toggle.getAttribute('aria-expanded')).toBe('false');
  fireEvent.click(toggle);
  expect(toggle.getAttribute('aria-expanded')).toBe('true');
  expect(screen.getByText(en.catalogUpdaterResult_failed)).toBeTruthy();
});

it('with a cause a repair cures, the window offers no «Try again» — the head carries the repair', async () => {
  render(<CatalogStatusDetails {...base} driveConnection={{ state: 'needs_reauth' }} />);
  await screen.findByText(en.catalogUpdaterResult_failed);
  expect(screen.queryByRole('button', { name: en.catalogUpdaterRetryNow })).toBeNull();
});

it('says the cause the head names once, not under every try', async () => {
  const again = { ...failed, attemptId: 'second' } as CatalogUpdateAttempt;
  render(
    <CatalogStatusDetails
      {...base}
      load={vi.fn(async () => [failed, again])}
      head={<p>head sentence</p>}
      driveConnection={{ state: 'needs_reauth' }}
    />
  );
  await screen.findAllByText(en.catalogUpdaterResult_failed);
  expect(screen.queryAllByText(/sign in again|reconnect|Reconnect/u)).toHaveLength(0);
  expect(document.querySelectorAll('.catalog-history-reason')).toHaveLength(0);
});
