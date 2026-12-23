// @vitest-environment jsdom
import React from 'react';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { translateUpdate } from '../apps/web/src/updates/update-words';
import { UpdatePolicyCard } from '../apps/web/src/pages/admin/UpdatePolicyCard';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('../apps/web/src/lib/supabase', async original => ({
  ...(await original<object>()),
  requireSupabaseClient: () => ({ rpc })
}));

const t = (key: Parameters<typeof translateUpdate>[1]) => translateUpdate('uk', key);
const save = () =>
  screen.getByRole<HTMLButtonElement>('button', { name: t('adminUpdatePolicySave') });

beforeEach(() => {
  localStorage.setItem('language', 'uk');
  rpc.mockReset().mockImplementation(async (name: string) => ({
    data: name === 'app_update_policy' ? { remindBelow: null, remindAfterDays: 14 } : null,
    error: null
  }));
});
afterEach(cleanup);

it('saves the version and the days, once something changed', async () => {
  render(<UpdatePolicyCard />);
  const below = await screen.findByLabelText(t('adminUpdatePolicyBelow'));
  expect(save().disabled).toBe(true);
  await userEvent.type(below, '1.8.5');
  await userEvent.click(save());
  expect(rpc).toHaveBeenLastCalledWith('admin_set_app_update_policy', {
    p_remind_below: '1.8.5',
    p_remind_after_days: 14
  });
  await waitFor(() => expect(save().disabled).toBe(true));
});

it('refuses a version that is not one', async () => {
  render(<UpdatePolicyCard />);
  await userEvent.type(await screen.findByLabelText(t('adminUpdatePolicyBelow')), '1.8');
  expect(screen.getByText(t('adminUpdatePolicyExample'))).toBeTruthy();
  expect(save().disabled).toBe(true);
});

it('shows no form over a rule it could not read', async () => {
  rpc.mockResolvedValue({ data: null, error: { message: 'no function' } });
  render(<UpdatePolicyCard />);
  expect(await screen.findByText(t('adminUpdatePolicyLoadError'))).toBeTruthy();
  expect(screen.queryByLabelText(t('adminUpdatePolicyBelow'))).toBeNull();
});
