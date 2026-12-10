// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('../apps/web/src/lib/supabase', () => ({
  withFreshSession: <T,>(run: () => PromiseLike<T>) => run(),
  requireSupabaseClient: () => ({ rpc })
}));

import { StorageR2PilotsCard } from '../apps/web/src/pages/admin/StorageR2PilotsCard';

/**
 * 057 T014: the administrator's card of the Soty storage (R2) pilot — who holds the permit,
 * with which space limit, adding by email with a limit, removing, and each RPC failure said.
 */

const PILOT = {
  user_id: '05713000-0000-4000-8000-000000000001',
  email: 'pilot@test.invalid',
  max_space_bytes: '100000000000',
  added_at: '2026-11-28T10:00:00Z',
  removed_at: null,
  max_spaces: 5,
  owned_spaces: 1
};
const REMOVED = {
  ...PILOT,
  user_id: '05713000-0000-4000-8000-000000000002',
  email: 'former@test.invalid',
  removed_at: '2026-11-28T11:00:00Z'
};

/** A database before 20261231900000: the card reads the released list instead. */
const MISSING = { data: null, error: { message: 'missing', code: 'PGRST202' } };

let listed: unknown[] = [];
beforeEach(() => {
  localStorage.setItem('language', 'en');
  listed = [PILOT, REMOVED];
  rpc.mockImplementation((name: string) => {
    if (name === 'admin_list_storage_r2_pilots_v2') return Promise.resolve(MISSING);
    if (name === 'admin_list_storage_r2_pilots')
      return Promise.resolve({ data: listed, error: null });
    return Promise.resolve({ data: null, error: null });
  });
});
afterEach(() => {
  cleanup();
  rpc.mockReset();
});

it('lists the active pilots with their space limit, not the removed ones', async () => {
  render(<StorageR2PilotsCard />);
  expect(await screen.findByText('pilot@test.invalid')).toBeTruthy();
  expect(screen.getByText('100 GB')).toBeTruthy();
  // 20261229400000: how many spaces on Soty storage they own, of how many they may.
  expect(screen.getByText('1 of 5')).toBeTruthy();
  expect(screen.queryByText('former@test.invalid')).toBeNull();
  expect(screen.getByText(/Anyone can create 1 space of 25 GB/u)).toBeTruthy();
});

it('adds a person by email with the limit in decimal gigabytes', async () => {
  render(<StorageR2PilotsCard />);
  await screen.findByText('pilot@test.invalid');
  fireEvent.change(screen.getByLabelText('Pilot email'), {
    target: { value: ' second@test.invalid ' }
  });
  fireEvent.change(screen.getByLabelText('Space limit, GB'), { target: { value: '250' } });
  expect((screen.getByLabelText('Spaces') as HTMLInputElement).value).toBe('1');
  fireEvent.change(screen.getByLabelText('Spaces'), { target: { value: '3' } });
  fireEvent.click(screen.getByRole('button', { name: 'Add to pilot' }));
  await waitFor(() =>
    expect(rpc).toHaveBeenCalledWith('admin_add_storage_r2_pilot', {
      p_email: 'second@test.invalid',
      p_max_bytes: 250_000_000_000,
      p_max_spaces: 3
    })
  );
  // The list is read again after a change.
  await waitFor(() =>
    expect(rpc.mock.calls.filter(([name]) => name === 'admin_list_storage_r2_pilots')).toHaveLength(
      2
    )
  );
});

it('will not send a limit outside 1–10 240 GB', async () => {
  render(<StorageR2PilotsCard />);
  await screen.findByText('pilot@test.invalid');
  fireEvent.change(screen.getByLabelText('Pilot email'), { target: { value: 'x@test.invalid' } });
  fireEvent.change(screen.getByLabelText('Space limit, GB'), { target: { value: '0' } });
  expect((screen.getByRole('button', { name: 'Add to pilot' }) as HTMLButtonElement).disabled).toBe(
    true
  );
  fireEvent.change(screen.getByLabelText('Space limit, GB'), { target: { value: '20000' } });
  expect((screen.getByRole('button', { name: 'Add to pilot' }) as HTMLButtonElement).disabled).toBe(
    true
  );
  expect(rpc).not.toHaveBeenCalledWith('admin_add_storage_r2_pilot', expect.anything());
});

it('will not send a number of spaces outside 1–50', async () => {
  render(<StorageR2PilotsCard />);
  await screen.findByText('pilot@test.invalid');
  fireEvent.change(screen.getByLabelText('Pilot email'), { target: { value: 'x@test.invalid' } });
  const button = () => screen.getByRole('button', { name: 'Add to pilot' }) as HTMLButtonElement;
  for (const value of ['0', '51', '', '2.5']) {
    fireEvent.change(screen.getByLabelText('Spaces'), { target: { value } });
    expect(button().disabled).toBe(true);
  }
  fireEvent.change(screen.getByLabelText('Spaces'), { target: { value: '50' } });
  expect(button().disabled).toBe(false);
  expect(rpc).not.toHaveBeenCalledWith('admin_add_storage_r2_pilot', expect.anything());
});

it('shows a dash for the spaces on a database before the limit', async () => {
  const older: Partial<typeof PILOT> = { ...PILOT };
  delete older.max_spaces;
  delete older.owned_spaces;
  listed = [older];
  render(<StorageR2PilotsCard />);
  await screen.findByText('pilot@test.invalid');
  // Spaces, and what the released list does not say: used, fill, registration.
  expect(screen.getAllByText('—')).toHaveLength(4);
});

it('removes a pilot and says the spaces stay', async () => {
  render(<StorageR2PilotsCard />);
  await screen.findByText('pilot@test.invalid');
  expect(screen.getByText(/keeps their spaces/u)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Remove pilot@test.invalid' }));
  await waitFor(() =>
    expect(rpc).toHaveBeenCalledWith('admin_remove_storage_r2_pilot', { p_user_id: PILOT.user_id })
  );
});

it('names an unknown email, a refused limit and any other failure', async () => {
  render(<StorageR2PilotsCard />);
  await screen.findByText('pilot@test.invalid');
  const submit = async (message: string) => {
    rpc.mockImplementation((name: string) =>
      Promise.resolve(
        name === 'admin_list_storage_r2_pilots_v2'
          ? MISSING
          : name === 'admin_list_storage_r2_pilots'
            ? { data: listed, error: null }
            : { data: null, error: { message, code: 'P0001' } }
      )
    );
    fireEvent.change(screen.getByLabelText('Pilot email'), { target: { value: 'x@test.invalid' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add to pilot' }));
    return screen.findByRole('alert');
  };
  expect((await submit('STORAGE_R2_PILOT_UNKNOWN_EMAIL')).textContent).toContain(
    'no account with this email'
  );
  expect((await submit('INVALID_INPUT')).textContent).toContain('from 1 to');
  expect((await submit('Administrator access required')).textContent).toBe(
    'Could not save. Try again.'
  );
});

it('says so when the list cannot be read, and stays quiet before the database has it', async () => {
  rpc.mockResolvedValue({ data: null, error: { message: 'timeout', code: '57014' } });
  render(<StorageR2PilotsCard />);
  expect((await screen.findByRole('alert')).textContent).toContain('Could not load the pilot list');
  cleanup();
  rpc.mockResolvedValue({ data: null, error: { message: 'missing', code: 'PGRST202' } });
  render(<StorageR2PilotsCard />);
  expect(await screen.findByText('Nobody is in the pilot.')).toBeTruthy();
  expect(screen.queryByRole('alert')).toBeNull();
});

/* 20261231900000: everyone with an override or a space on Soty storage, with usage, sorted by
   a header, changed in the row. */

const GB = 1_000_000_000;
const person = (over: Record<string, unknown>) => ({
  user_id: '05319000-0000-4000-8000-000000000000',
  email: 'x@test.invalid',
  pilot: true,
  max_space_bytes: String(100 * GB),
  max_spaces: 3,
  owned_spaces: 1,
  used_bytes: '0',
  largest_space_bytes: '0',
  added_at: '2026-12-01T10:00:00Z',
  registered_at: '2026-11-01T10:00:00Z',
  ...over
});
const BIG = person({
  user_id: '05319000-0000-4000-8000-000000000001',
  email: 'big@test.invalid',
  owned_spaces: 2,
  used_bytes: String(60 * GB),
  largest_space_bytes: String(50 * GB),
  registered_at: '2026-10-01T10:00:00Z'
});
const FULL = person({
  user_id: '05319000-0000-4000-8000-000000000002',
  email: 'almost-full@test.invalid',
  pilot: false,
  max_space_bytes: String(25 * GB),
  max_spaces: 1,
  used_bytes: String(24 * GB),
  largest_space_bytes: String(24 * GB),
  added_at: null,
  registered_at: '2026-12-05T10:00:00Z'
});
const IDLE = person({
  user_id: '05319000-0000-4000-8000-000000000003',
  email: 'idle@test.invalid',
  max_space_bytes: String(41 * GB),
  max_spaces: 1,
  owned_spaces: 0,
  registered_at: '2026-11-15T10:00:00Z'
});

function withUsage(people: unknown[]) {
  rpc.mockImplementation((name: string) =>
    Promise.resolve(
      name === 'admin_list_storage_r2_pilots_v2'
        ? { data: people, error: null }
        : { data: null, error: null }
    )
  );
}

const emails = () =>
  screen
    .getAllByRole('row')
    .slice(1)
    .map(row => row.querySelector('[role="cell"]')?.textContent?.replace('usual limit', ''));

it('shows everyone with what they hold, the fullest first', async () => {
  withUsage([IDLE, FULL, BIG]);
  render(<StorageR2PilotsCard />);
  await screen.findByText('big@test.invalid');
  expect(emails()).toEqual(['big@test.invalid', 'almost-full@test.invalid', 'idle@test.invalid']);
  expect(screen.getByRole('columnheader', { name: 'Used' }).getAttribute('aria-sort')).toBe(
    'descending'
  );
  // Several spaces: the sum, and the largest against the per-space limit.
  expect(screen.getByText('60 GB')).toBeTruthy();
  expect(screen.getByText('largest 50 GB')).toBeTruthy();
  const bar = screen.getByRole('progressbar', { name: 'Fill big@test.invalid' });
  expect(bar.getAttribute('aria-valuenow')).toBe('50');
  expect(bar.getAttribute('aria-valuetext')).toBe('50 GB of 100 GB in the largest space');
  // Someone on the usual limit is marked, may be changed and has nothing to remove.
  expect(screen.getByText('usual limit')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Change almost-full@test.invalid' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Remove almost-full@test.invalid' })).toBeNull();
  expect(screen.getByRole('button', { name: 'Remove big@test.invalid' })).toBeTruthy();
  expect(
    screen.getByRole('progressbar', { name: 'Fill almost-full@test.invalid' }).className
  ).toContain('error');
});

it('sorts by the header pressed, and back the other way on a second press', async () => {
  withUsage([IDLE, FULL, BIG]);
  render(<StorageR2PilotsCard />);
  await screen.findByText('big@test.invalid');
  const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));

  press('Fill');
  expect(emails()).toEqual(['almost-full@test.invalid', 'big@test.invalid', 'idle@test.invalid']);
  press('Email');
  expect(emails()).toEqual(['almost-full@test.invalid', 'big@test.invalid', 'idle@test.invalid']);
  expect(screen.getByRole('columnheader', { name: 'Email' }).getAttribute('aria-sort')).toBe(
    'ascending'
  );
  press('Email');
  expect(emails()).toEqual(['idle@test.invalid', 'big@test.invalid', 'almost-full@test.invalid']);
  press('Limit');
  expect(emails()).toEqual(['big@test.invalid', 'idle@test.invalid', 'almost-full@test.invalid']);
  press('Spaces');
  expect(emails()).toEqual(['big@test.invalid', 'almost-full@test.invalid', 'idle@test.invalid']);
  press('Joined');
  expect(emails()).toEqual(['almost-full@test.invalid', 'idle@test.invalid', 'big@test.invalid']);
  press('Joined');
  expect(emails()).toEqual(['big@test.invalid', 'idle@test.invalid', 'almost-full@test.invalid']);
});

it('changes a limit in its row, by account, without the email typed', async () => {
  withUsage([FULL, BIG]);
  render(<StorageR2PilotsCard />);
  await screen.findByText('big@test.invalid');
  fireEvent.click(screen.getByRole('button', { name: 'Change almost-full@test.invalid' }));
  const size = screen.getByLabelText(
    'Space limit, GB almost-full@test.invalid'
  ) as HTMLInputElement;
  const count = screen.getByLabelText('Spaces almost-full@test.invalid') as HTMLInputElement;
  expect(size.value).toBe('25');
  expect(count.value).toBe('1');
  fireEvent.change(size, { target: { value: '0' } });
  expect(
    (screen.getByRole('button', { name: 'Save almost-full@test.invalid' }) as HTMLButtonElement)
      .disabled
  ).toBe(true);
  fireEvent.change(size, { target: { value: '200' } });
  fireEvent.change(count, { target: { value: '4' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save almost-full@test.invalid' }));
  await waitFor(() =>
    expect(rpc).toHaveBeenCalledWith('admin_set_storage_r2_pilot', {
      p_user_id: FULL.user_id,
      p_max_bytes: 200 * GB,
      p_max_spaces: 4
    })
  );
  await waitFor(() => expect(screen.queryByLabelText(/^Spaces almost-full/u)).toBeNull());
  expect(
    rpc.mock.calls.filter(([name]) => name === 'admin_list_storage_r2_pilots_v2')
  ).toHaveLength(2);
});

it('saves with Enter, drops the change with Escape', async () => {
  withUsage([BIG]);
  render(<StorageR2PilotsCard />);
  await screen.findByText('big@test.invalid');
  fireEvent.click(screen.getByRole('button', { name: 'Change big@test.invalid' }));
  const size = screen.getByLabelText('Space limit, GB big@test.invalid');
  fireEvent.change(size, { target: { value: '150' } });
  fireEvent.keyDown(size, { key: 'Escape' });
  expect(screen.queryByLabelText('Space limit, GB big@test.invalid')).toBeNull();
  expect(rpc).not.toHaveBeenCalledWith('admin_set_storage_r2_pilot', expect.anything());

  fireEvent.click(screen.getByRole('button', { name: 'Change big@test.invalid' }));
  const again = screen.getByLabelText('Space limit, GB big@test.invalid');
  expect((again as HTMLInputElement).value).toBe('100');
  fireEvent.change(again, { target: { value: '150' } });
  fireEvent.keyDown(again, { key: 'Enter' });
  await waitFor(() =>
    expect(rpc).toHaveBeenCalledWith('admin_set_storage_r2_pilot', {
      p_user_id: BIG.user_id,
      p_max_bytes: 150 * GB,
      p_max_spaces: 3
    })
  );
});

it('changes a limit by email on a database before the new function', async () => {
  rpc.mockImplementation((name: string) =>
    Promise.resolve(
      name === 'admin_list_storage_r2_pilots_v2'
        ? { data: [BIG], error: null }
        : name === 'admin_set_storage_r2_pilot'
          ? MISSING
          : { data: null, error: null }
    )
  );
  render(<StorageR2PilotsCard />);
  await screen.findByText('big@test.invalid');
  fireEvent.click(screen.getByRole('button', { name: 'Change big@test.invalid' }));
  fireEvent.click(screen.getByRole('button', { name: 'Save big@test.invalid' }));
  await waitFor(() =>
    expect(rpc).toHaveBeenCalledWith('admin_add_storage_r2_pilot', {
      p_email: 'big@test.invalid',
      p_max_bytes: 100 * GB,
      p_max_spaces: 3
    })
  );
});

it('adds up what everyone holds and what it costs a month, now and if every limit fills', async () => {
  withUsage([IDLE, FULL, BIG]);
  render(<StorageR2PilotsCard />);
  await screen.findByText('big@test.invalid');
  const totals = within(document.querySelector<HTMLElement>('.storage-r2-pilots-totals')!);
  const value = (label: string) => totals.getByText(label).nextElementSibling?.textContent;
  // 84 GB used × $0.015 = $1.26; limits 100×3 + 25×1 + 41×1 = 366 GB → $5.49.
  expect(value('Used')).toBe('84 GB');
  expect(value('≈ per month')).toBe('$1.26');
  expect(value('If everything is filled')).toBe('$5.49366 GB');
});

it('colours the fill apart from the brand: usual, nearly full from 80 %, full from 95 %', async () => {
  const at = (email: string, gigabytes: number) =>
    person({
      user_id: `05319000-0000-4000-8000-0000000001${gigabytes}`,
      email,
      used_bytes: String(gigabytes * GB),
      largest_space_bytes: String(gigabytes * GB)
    });
  withUsage([
    at('half@test.invalid', 50),
    at('near@test.invalid', 85),
    at('full@test.invalid', 96)
  ]);
  render(<StorageR2PilotsCard />);
  await screen.findByText('half@test.invalid');
  const tone = (email: string) =>
    screen.getByRole('progressbar', { name: `Fill ${email}` }).className;
  expect(tone('half@test.invalid')).toContain('ui-color-success');
  expect(tone('near@test.invalid')).toContain('ui-color-warning');
  expect(tone('full@test.invalid')).toContain('ui-color-error');
});

it('puts the usual-limit mark under the email, in its own line of the cell', async () => {
  withUsage([FULL]);
  render(<StorageR2PilotsCard />);
  const address = await screen.findByText('almost-full@test.invalid');
  const cell = address.parentElement!;
  expect(cell.className).toBe('storage-r2-pilots-email');
  expect(cell.lastElementChild?.textContent).toBe('usual limit');
});
