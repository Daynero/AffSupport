// @vitest-environment jsdom
import React from 'react';
import { render, screen, cleanup, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { it, afterEach, expect, vi } from 'vitest';
import { UploadSpace } from '../apps/web/src/team/uploads/UploadSpace';
import { analytics } from '../apps/web/src/analytics/service';
import { createAnalyticsDb } from './support/analytics-pglite';
import { getInspect } from '../scripts/analytics/queries';
import { request } from '../apps/web/src/team/uploads/client';
import { readFile } from 'node:fs/promises';

const invoke = vi.hoisted(() => vi.fn());
vi.mock('../apps/web/src/lib/supabase', () => ({
  requireSupabaseClient: () => ({ functions: { invoke } })
}));
afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
  invoke.mockReset();
});
it('requires explicit BM choice, creates the selected catalog once and resets BM on social change', async () => {
  localStorage.setItem('language', 'uk');
  invoke.mockImplementation(async (_name, { body }) => ({
    data: {
      options: {
        catalogs: [{ id: 'c', name: 'Shop' }],
        socials: [
          { id: 'a', name: 'First', connected: true },
          { id: 'b', name: 'Second', connected: true },
          { id: 'c', name: 'Hidden', connected: false }
        ]
      },
      businesses: { businesses: [{ id: '123', name: 'BM' }] },
      status: { stage: 'new' },
      create: { stage: 'linked', catalog: '456' },
      link: { code: 'f'.repeat(64) }
    }[body.action as string]
  }));
  const user = userEvent.setup();
  render(<UploadSpace teamId="team" />);
  async function select(label: string, item: RegExp) {
    const control = await screen.findByRole('button', { name: new RegExp(label) });
    await waitFor(() => expect(control.hasAttribute('disabled')).toBe(false));
    await user.click(control);
    await user.click(await screen.findByRole('option', { name: item }));
  }
  await select('Каталог Soty', /Shop/);
  await user.click(await screen.findByRole('button', { name: /Соц/ }));
  expect(screen.queryByRole('option', { name: /Hidden/ })).toBeNull();
  await user.keyboard('{Escape}');
  await select('Соц', /First/);
  await select('Бізнес-менеджер', /123/);
  const create = await screen.findByRole('button', { name: 'Опублікувати' });
  await user.click(create);
  expect(await screen.findByText(/фід підключено/)).toBeTruthy();
  expect(invoke.mock.calls.at(-1)?.[1].body).toEqual({
    team: 'team',
    action: 'create',
    material: 'c',
    social: 'a',
    business: '123'
  });
  await select('Соц', /Second/);
  expect(screen.queryByText(/фід підключено/)).toBeNull();
  expect(screen.getByRole('button', { name: 'Опублікувати' }).hasAttribute('disabled')).toBe(true);
}, 20000);
it('diagnoses an interrupted or rejected feed without provider data', async () => {
  const db = await createAnalyticsDb();
  try {
    await db.exec(
      await readFile('supabase/migrations/20261201124000_launch_analytics_guard.sql', 'utf8')
    );
    const track = vi.spyOn(analytics, 'track').mockImplementation(() => undefined);
    invoke.mockResolvedValue({
      data: { stage: 'rejected', catalog: '9876543210', reason: 'permissions' }
    });
    await request('team', 'create', { social: 'private-name' });
    const first = track.mock.calls[0]?.[1];
    const flow = first && 'flow_id' in first ? first.flow_id : undefined;
    if (!flow) throw new Error('no diagnostic flow');
    const asOf = '2026-12-17T10:00:00Z';
    for (const [i, [event, props]] of track.mock.calls.entries()) {
      const json = JSON.stringify(props);
      expect(json).not.toMatch(/9876543210|private-name/);
      const valid = await db.db.query<{ ok: boolean }>(
        'select public.analytics_properties_are_safe_v2($1::jsonb) as ok',
        [json]
      );
      expect(valid.rows[0]?.ok).toBe(true);
      await db.db.query(
        'insert into public.analytics_events(user_id,event_name,flow_id,properties,outcome,occurred_at,created_at) values($1,$2,$3,$4,$5,$6,$6)',
        [
          crypto.randomUUID(),
          event,
          flow,
          json,
          props && 'outcome' in props ? (props.outcome ?? null) : null,
          new Date(Date.parse(asOf) - 10000 + i * 1000).toISOString()
        ]
      );
      const result = await getInspect(flow, asOf);
      if (!result.found) throw Error('missing evidence');
      expect(result.capability).toBe('team.meta_create');
      if (!i) expect(result.terminal).toBeNull();
      else {
        expect(result.terminal?.outcome).toBe('failure');
        expect(result.events.at(-1)?.properties).toMatchObject({
          error_code: 'META_PERMISSIONS',
          action_identifier: 'partial'
        });
      }
    }
    expect(track.mock.calls).toHaveLength(2);
  } finally {
    await db.close();
  }
}, 30000);
it('hands out a connection link that opens the connect page with the code in the fragment', async () => {
  localStorage.setItem('language', 'uk');
  invoke.mockImplementation(async (_name, { body }) => ({
    data: body.action === 'link' ? { code: 'f'.repeat(64) } : { catalogs: [], socials: [] }
  }));
  const user = userEvent.setup();
  render(<UploadSpace teamId="team" />);
  await user.click(await screen.findByRole('button', { name: 'Посилання для підключення' }));
  const expected = location.origin + '/meta/connect#' + 'f'.repeat(64);
  expect(
    (
      (await screen.findByRole('textbox', {
        name: 'Посилання для підключення'
      })) as HTMLInputElement
    ).value
  ).toBe(expected);
  // user-event installs its own clipboard.
  expect(await navigator.clipboard.readText()).toBe(expected);
  expect(await screen.findByText('Скопійовано')).toBeTruthy();
});
it('takes the code and the token out of the address before anything reads it', async () => {
  const { consumeMetaConnectFragment, metaConnectArrival } =
    await import('../apps/web/src/team/uploads/connect-fragment');
  history.replaceState(null, '', '/meta/connect#access_token=secret-token-value&state=n1');
  consumeMetaConnectFragment();
  expect(location.href).not.toContain('secret');
  expect(metaConnectArrival()).toEqual({ kind: 'token', token: 'secret-token-value', state: 'n1' });
  history.replaceState(null, '', '/');
});
