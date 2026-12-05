// @vitest-environment jsdom
import React from 'react';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

/*
 * Owner, 2026-12-05: an old Google Drive space carries a standing banner — where it was moved,
 * and the advice to work there; any other Drive space says Drive is no longer developed. Nothing
 * in a space on Soty storage.
 */

const state = vi.hoisted(() => ({ navigate: vi.fn() }));
vi.mock('../apps/web/src/lib/navigation', async original => ({
  ...(await original<typeof import('../apps/web/src/lib/navigation')>()),
  navigateTo: state.navigate
}));

const { DriveSpaceMovedBanner, parseSpaceMovedTo } =
  await import('../apps/web/src/team/workspace/DriveSpaceMovedBanner');

const SOURCE = '9349c270-aa58-490b-bd06-f982f5213d42';
const TARGET = '17d5b2c2-fffd-49c3-a006-d86317450be0';

beforeEach(() => localStorage.setItem('language', 'uk'));
afterEach(() => {
  cleanup();
  localStorage.clear();
  state.navigate.mockReset();
});

const moved = (member: boolean) =>
  vi.fn(async () => parseSpaceMovedTo({ targetTeamId: TARGET, targetName: 'Goor (R2)', member }));

it('names the copy and leads a member of it there, with no way to close it', async () => {
  const read = moved(true);
  render(<DriveSpaceMovedBanner teamId={SOURCE} onDrive read={read} />);
  const link = await screen.findByRole('link', { name: 'Перейти в «Goor (R2)»' });
  const href = link.getAttribute('href')!;
  expect(href.startsWith(`/team/${TARGET}`)).toBe(true);
  expect(screen.getByRole('status').textContent).toContain(
    'Цей простір перенесено в «Goor (R2)» у сховищі Soty.'
  );
  expect(screen.queryByRole('button', { name: /закрити|close/i })).toBeNull();
  link.click();
  expect(state.navigate).toHaveBeenCalledWith(href);
  expect(read).toHaveBeenCalledWith(SOURCE);
});

it('tells someone who is not in the copy to ask the owner, without a link', async () => {
  render(<DriveSpaceMovedBanner teamId={SOURCE} onDrive read={moved(false)} />);
  await waitFor(() =>
    expect(screen.getByRole('status').textContent).toContain('Попросіть власника додати вас.')
  );
  expect(screen.queryByRole('link')).toBeNull();
});

it('says Drive is no longer developed in a space that was not copied', async () => {
  render(
    <DriveSpaceMovedBanner
      teamId={SOURCE}
      onDrive
      read={vi.fn(async () => parseSpaceMovedTo(null))}
    />
  );
  await waitFor(() =>
    expect(screen.getByRole('status').textContent).toContain(
      'Простори на Google Диску ми більше не розвиваємо'
    )
  );
  expect(screen.getByRole('button', { name: 'Написати нам' })).toBeTruthy();
});

it('shows nothing in a space on Soty storage, and nothing while the answer is unknown', async () => {
  const read = moved(true);
  const { container, rerender } = render(
    <DriveSpaceMovedBanner teamId={TARGET} onDrive={false} read={read} />
  );
  expect(read).not.toHaveBeenCalled();
  expect(container.textContent).toBe('');
  rerender(
    <DriveSpaceMovedBanner
      teamId={SOURCE}
      onDrive
      read={vi.fn(async () => {
        throw new Error('PGRST202');
      })}
    />
  );
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(container.textContent).toBe('');
  expect(parseSpaceMovedTo({ targetTeamId: 'x', targetName: 'n', member: true })).toBeNull();
});
