// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { Session, User } from '@supabase/supabase-js';
import type { Profile } from '../apps/web/src/lib/database.types';

const rpc = vi.hoisted(() => vi.fn());
const invoke = vi.hoisted(() => vi.fn());

vi.mock('../apps/web/src/lib/supabase', () => ({
  withFreshSession: <T,>(run: () => PromiseLike<T>) => run(),
  requireSupabaseClient: () => ({ rpc, functions: { invoke } })
}));

import { AuthContextOverride } from '../apps/web/src/auth/AuthContext';
import { adminAuthStub } from './support/auth-stub.js';
import AdminPage from '../apps/web/src/pages/AdminPage';
import { CONNECT_POLL_MS, VadyPanel } from '../apps/web/src/pages/admin/VadyPanel';
import { reportBlocks } from '../apps/web/src/pages/admin/VadyReport';
import { vadyApi } from '../apps/web/src/api/vady';

const R2 = '3f9a0000-0000-4000-8000-000000000001';
const AGENT = '7b1c0000-0000-4000-8000-000000000002';
const DONE = '9d2e0000-0000-4000-8000-000000000003';

const row = (id: string, over: Record<string, unknown>) => ({
  id,
  class: 'catalog.r2_reconciliation_stuck',
  class_title: 'Class title',
  area: 'catalogs',
  severity: 3,
  status: 'new',
  status_by: null,
  status_at: null,
  owner_line: null,
  open_subjects: 9,
  teams: 4,
  first_seen_at: '2026-12-10T09:12:00Z',
  last_seen_at: '2026-12-10T10:55:00Z',
  cleared_at: null,
  reopened_count: 0,
  ...over
});

let findings: ReturnType<typeof row>[];
let connected: boolean;

const report = [
  '# catalog.r2_reconciliation_stuck · 3f9a0000… · new · severity 3',
  '',
  '**What:** nothing is published, see `next_attempt_at`.',
  '',
  '- first step',
  '',
  '    select 1',
  '',
  '_Модель: template._'
].join('\n');

beforeEach(() => {
  localStorage.setItem('language', 'en');
  history.replaceState(null, '', '/admin');
  connected = false;
  findings = [
    row(R2, { owner_line: 'R2 catalogs have stopped' }),
    row(AGENT, {
      class: 'space.background_status_mismatch',
      class_title: 'The status lies',
      area: 'agent',
      severity: 2,
      status: 'approved',
      open_subjects: 2,
      teams: 1
    }),
    row(DONE, { owner_line: 'Already fixed', status: 'fixed' })
  ];
  invoke.mockReset();
  rpc.mockReset();
  rpc.mockImplementation(async (name: string, args: Record<string, string>) => {
    const answer = (data: unknown) => ({ data, error: null });
    switch (name) {
      case 'admin_vady_findings':
        return answer(findings.map(item => ({ ...item })));
      case 'admin_vady_finding': {
        const found = findings.find(item => item.id === args.p_id);
        return answer(
          found
            ? {
                ...found,
                report_md: report,
                report_model: 'template',
                report_at: '2026-12-10T09:20:00Z',
                subjects: [
                  {
                    subject_key: 'catalog:a',
                    team_id: 't1',
                    space_name: 'Alpha',
                    cleared_at: null
                  },
                  {
                    subject_key: 'catalog:b',
                    team_id: 't1',
                    space_name: 'Alpha',
                    cleared_at: null
                  },
                  {
                    subject_key: 'catalog:c',
                    team_id: 't2',
                    space_name: 'Beta',
                    cleared_at: '2026-12-10T10:00:00Z'
                  }
                ],
                events: [
                  {
                    at: '2026-12-10T10:00:00Z',
                    kind: 'status',
                    detail: { from: 'new', to: 'approved', actor: 'owner:tg' }
                  },
                  {
                    at: '2026-12-10T09:20:00Z',
                    kind: 'report_attempt',
                    detail: { outcome: 'completed' }
                  },
                  { at: '2026-12-10T09:12:00Z', kind: 'opened', detail: {} }
                ]
              }
            : null
        );
      }
      case 'admin_vady_set_status': {
        const found = findings.find(item => item.id === args.p_id)!;
        found.status = args.p_status!;
        return answer({ ok: true, changed: true, status: args.p_status });
      }
      case 'admin_vady_state':
        return answer({
          telegram_connected: connected,
          last_run: { at: '2026-12-10T10:55:00Z', checks_ok: 17, checks_failed: 2 },
          budget: { cap_usd: 15, spent_usd: 0.42, exhausted: false }
        });
      case 'admin_vady_send_test':
        return answer({ ok: connected });
      default:
        return answer([]);
    }
  });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const rowOf = (title: string) => within(screen.getByRole('link', { name: title }).closest('li')!);
const button = (scope: ReturnType<typeof within>, name: string) =>
  scope.getByRole('button', { name }) as HTMLButtonElement;
const calls = (name: string) => rpc.mock.calls.filter(call => call[0] === name);

describe('the «Вади» list', () => {
  it('shows the open findings with their size and age, and leaves the fixed ones out', async () => {
    render(<VadyPanel />);
    await screen.findByRole('link', { name: 'R2 catalogs have stopped' });
    const r2 = rowOf('R2 catalogs have stopped');
    expect(r2.getByRole('img', { name: 'Urgent' })).toBeTruthy();
    expect(r2.getByText('New')).toBeTruthy();
    expect(r2.getByText('9 catalogs · 4 spaces')).toBeTruthy();
    expect(r2.getByText(/^since /)).toBeTruthy();
    // No written line yet: the class's title; a subject that is not a catalog is only a case.
    const agent = rowOf('The status lies');
    expect(agent.getByText('2 cases · 1 space')).toBeTruthy();
    expect(button(agent, 'Fix').getAttribute('aria-pressed')).toBe('true');
    expect(button(agent, 'Later').getAttribute('aria-pressed')).toBe('false');
    expect(screen.queryByRole('link', { name: 'Already fixed' })).toBeNull();
  });

  it('leaves out an untouched finding that went away more than a day ago', async () => {
    const ago = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();
    findings = [
      row(R2, { owner_line: 'Gone long ago', cleared_at: ago(25) }),
      row(AGENT, { owner_line: 'Gone just now', cleared_at: ago(1) }),
      row(DONE, { owner_line: 'Gone but approved', status: 'approved', cleared_at: ago(48) })
    ];
    render(<VadyPanel />);
    await screen.findByRole('link', { name: 'Gone just now' });
    expect(screen.getByRole('link', { name: 'Gone but approved' })).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Gone long ago' })).toBeNull();
  });

  it('filters by status', async () => {
    render(<VadyPanel />);
    await screen.findByRole('link', { name: 'R2 catalogs have stopped' });
    fireEvent.click(screen.getByRole('button', { name: /Fault status/ }));
    fireEvent.click(await screen.findByRole('option', { name: 'Fixed' }));
    expect(await screen.findByRole('link', { name: 'Already fixed' })).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'R2 catalogs have stopped' })).toBeNull();
  });

  it('keeps a row in sight after a decision, so it can be pressed again', async () => {
    render(<VadyPanel />);
    await screen.findByRole('link', { name: 'R2 catalogs have stopped' });
    fireEvent.click(button(rowOf('R2 catalogs have stopped'), 'Ignore'));
    await waitFor(() =>
      expect(button(rowOf('R2 catalogs have stopped'), 'Ignore').getAttribute('aria-pressed')).toBe(
        'true'
      )
    );
    expect(calls('admin_vady_set_status')[0]![1]).toEqual({ p_id: R2, p_status: 'ignored' });
    await waitFor(() =>
      expect(button(rowOf('R2 catalogs have stopped'), 'Fix').disabled).toBe(false)
    );
    fireEvent.click(button(rowOf('R2 catalogs have stopped'), 'Fix'));
    await waitFor(() => expect(calls('admin_vady_set_status')).toHaveLength(2));
    expect(calls('admin_vady_set_status')[1]![1]).toEqual({ p_id: R2, p_status: 'approved' });
  });

  it('says that a decision was not saved', async () => {
    render(<VadyPanel />);
    await screen.findByRole('link', { name: 'R2 catalogs have stopped' });
    const base = rpc.getMockImplementation()!;
    rpc.mockImplementation(async (name: string, args: Record<string, string>) =>
      name === 'admin_vady_set_status'
        ? { data: { ok: false, code: 'VADY_FINDING_NOT_FOUND' }, error: null }
        : base(name, args)
    );
    fireEvent.click(button(rowOf('R2 catalogs have stopped'), 'Later'));
    expect((await screen.findByRole('alert')).textContent).toContain('It did not work');
  });
});

describe('one finding', () => {
  it('opens from the Telegram address with the report, the spaces and the journal', async () => {
    history.replaceState(null, '', `/admin?vady=${R2}`);
    render(
      <AuthContextOverride value={admin()}>
        <AdminPage />
      </AuthContextOverride>
    );
    const dialog = within(await screen.findByRole('dialog'));
    expect(await dialog.findByText('first step')).toBeTruthy();
    expect(dialog.getByText('select 1')).toBeTruthy();
    expect(dialog.getByText('next_attempt_at').tagName).toBe('CODE');
    // The report's own heading repeats the dialog's title with a status that has aged.
    expect(dialog.queryByText(/severity 3/)).toBeNull();
    expect(dialog.getByText('Alpha').closest('li')!.textContent).toBe('Alpha2');
    expect(dialog.getByText('Beta').closest('li')!.textContent).toBe('Betagone');
    expect(dialog.getByText('To fix · Telegram')).toBeTruthy();
    expect(dialog.getByText('Found')).toBeTruthy();

    fireEvent.click(button(dialog, 'Later'));
    await waitFor(() => expect(button(dialog, 'Later').getAttribute('aria-pressed')).toBe('true'));
    expect(calls('admin_vady_set_status')[0]![1]).toEqual({ p_id: R2, p_status: 'later' });
  });

  it('opens from the list, and closing leaves the tab', async () => {
    render(<VadyPanel />);
    fireEvent.click(await screen.findByRole('link', { name: 'R2 catalogs have stopped' }));
    expect(location.search).toBe(`?vady=${R2}`);
    const dialog = within(await screen.findByRole('dialog'));
    await dialog.findByText('first step');
    fireEvent.click(button(dialog, 'Close'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(location.search).toBe('?vady');
  });

  it('says that there is no such finding', async () => {
    history.replaceState(null, '', '/admin?vady=00000000-0000-4000-8000-00000000dead');
    render(<VadyPanel />);
    expect(await screen.findByText('No such fault')).toBeTruthy();
  });

  it('keeps the tab in the address only while it is open', async () => {
    history.replaceState(null, '', '/admin?vady');
    render(
      <AuthContextOverride value={admin()}>
        <AdminPage />
      </AuthContextOverride>
    );
    expect(screen.getByRole('tab', { name: 'Faults' }).getAttribute('aria-selected')).toBe('true');
    fireEvent.click(screen.getByRole('tab', { name: 'Access' }));
    expect(location.search).toBe('');
    fireEvent.click(screen.getByRole('tab', { name: 'Faults' }));
    expect(location.search).toBe('?vady');
  });
});

describe('Telegram and the state', () => {
  it('shows the last pass and what Claude cost', async () => {
    render(<VadyPanel />);
    expect(await screen.findByText(/17 of 19/)).toBeTruthy();
    expect(screen.getByText('failed: 2')).toBeTruthy();
    expect(screen.getByText(/\$0\.42 of \$15/)).toBeTruthy();
  });

  it('shows the bot link until Start is pressed, then offers a test', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const url = 'https://t.me/soty_vady_bot?start=abcdefgh';
    invoke.mockResolvedValue({
      data: { url, expires_at: new Date(Date.now() + 15 * 60_000).toISOString() },
      error: null
    });
    render(<VadyPanel />);
    fireEvent.click(await screen.findByRole('button', { name: 'Connect Telegram' }));
    const link = await screen.findByRole('link', { name: url });
    expect(link.getAttribute('target')).toBe('_blank');
    expect(invoke).toHaveBeenCalledWith('vady/connect', { method: 'POST' });
    expect(screen.getByText(/^Valid until /)).toBeTruthy();

    connected = true;
    await act(() => vi.advanceTimersByTimeAsync(CONNECT_POLL_MS));
    expect(await screen.findByText('Telegram connected')).toBeTruthy();
    expect(screen.queryByRole('link', { name: url })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Send a test' }));
    expect(await screen.findByText('Sent')).toBeTruthy();
  });

  it('names the reason a link was refused', async () => {
    invoke.mockResolvedValue({
      data: null,
      error: {
        context: new Response(
          JSON.stringify({ ok: false, error: { code: 'VADY_TELEGRAM_NOT_CONFIGURED' } }),
          { status: 503 }
        )
      }
    });
    render(<VadyPanel />);
    fireEvent.click(await screen.findByRole('button', { name: 'Connect Telegram' }));
    expect((await screen.findByRole('alert')).textContent).toContain('not set up yet');
  });

  it('says that no chat is linked when the test has nowhere to go', async () => {
    connected = true;
    render(<VadyPanel />);
    const send = await screen.findByRole('button', { name: 'Send a test' });
    connected = false;
    fireEvent.click(send);
    expect((await screen.findByRole('alert')).textContent).toContain('not connected');
    expect(await screen.findByRole('button', { name: 'Connect Telegram' })).toBeTruthy();
  });
});

describe('what the server answers', () => {
  it('refuses a link that is not the bot’s', async () => {
    invoke.mockResolvedValue({
      data: { url: 'https://example.com/x', expires_at: '2026-12-10T10:00:00Z' },
      error: null
    });
    await expect(vadyApi.connect()).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
  });

  it('refuses a finding of an unknown shape', async () => {
    rpc.mockResolvedValue({ data: [{ id: R2 }], error: null });
    await expect(vadyApi.findings()).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
  });

  it('reads a report with fences, lists and indented code', () => {
    expect(reportBlocks('# title\n## Data\n```json\n{"a":1}\n```\n- a\n- b\n    x\n    y')).toEqual(
      [
        { kind: 'heading', text: 'Data' },
        { kind: 'code', lines: ['{"a":1}'] },
        { kind: 'list', items: ['a', 'b'] },
        { kind: 'code', lines: ['x', 'y'] }
      ]
    );
  });
});

function admin() {
  const user = {
    id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    email: 'admin@example.com',
    app_metadata: {},
    user_metadata: {},
    aud: 'authenticated',
    created_at: '2026-07-18T00:00:00.000Z'
  } as User;
  const session = { user, access_token: 't', refresh_token: 't', expires_in: 3600 } as Session;
  const profile = { id: user.id, language: 'en', account_status: 'active' } as Profile;
  return adminAuthStub({ user, session, profile, isAdmin: true });
}

describe('opened cold, on the Telegram link', () => {
  it('tries a first read that was refused once more before it says it failed', async () => {
    history.replaceState(null, '', `/admin?vady=${R2}`);
    const base = rpc.getMockImplementation()!;
    let refused = 0;
    rpc.mockImplementation(async (name: string, args: Record<string, string>) => {
      if ((name === 'admin_vady_finding' || name === 'admin_vady_findings') && refused < 2) {
        refused += 1;
        return { data: null, error: { code: '42501', message: 'permission denied' } };
      }
      return base(name, args);
    });
    render(<VadyPanel />);
    const dialog = within(await screen.findByRole('dialog'));
    expect(await dialog.findByText('first step', {}, { timeout: 5000 })).toBeTruthy();
    expect(screen.queryByText('Could not load.')).toBeNull();
    expect(calls('admin_vady_finding')).toHaveLength(2);
  });

  it('says it failed when the second read fails too, and «Repeat» reads again', async () => {
    history.replaceState(null, '', `/admin?vady=${R2}`);
    const base = rpc.getMockImplementation()!;
    let down = true;
    rpc.mockImplementation(async (name: string, args: Record<string, string>) =>
      name === 'admin_vady_finding' && down
        ? { data: null, error: { code: '42501', message: 'permission denied' } }
        : base(name, args)
    );
    render(<VadyPanel />);
    const dialog = within(await screen.findByRole('dialog'));
    fireEvent.click(await dialog.findByRole('button', { name: 'Repeat' }, { timeout: 6000 }));
    down = false;
    expect(await dialog.findByText('first step', {}, { timeout: 8000 })).toBeTruthy();
  }, 20_000);
});

describe('the «Open» filter', () => {
  it('shows an ignored finding only until the list is read again', async () => {
    render(<VadyPanel />);
    await screen.findByRole('link', { name: 'R2 catalogs have stopped' });
    fireEvent.click(button(rowOf('R2 catalogs have stopped'), 'Ignore'));
    await waitFor(() =>
      expect(button(rowOf('R2 catalogs have stopped'), 'Ignore').getAttribute('aria-pressed')).toBe(
        'true'
      )
    );
    // Not counted as open: it stays so that the press can be taken back, and goes at the next read.
    fireEvent(window, new Event('focus'));
    await waitFor(() =>
      expect(screen.queryByRole('link', { name: 'R2 catalogs have stopped' })).toBeNull()
    );
    expect(screen.getByRole('link', { name: 'The status lies' })).toBeTruthy();
  });
});
