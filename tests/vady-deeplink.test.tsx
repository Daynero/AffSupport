// @vitest-environment jsdom
import React from 'react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import { createTeamTestDb, createUser, type TeamTestDb } from './support/team-db';

/**
 * The Telegram message's «Звіт» opens `/admin?vady=<finding id>`. This runs the panel against the
 * REAL database functions (PGlite, the migrations as they are): a finding with open and cleared
 * subjects in named spaces, a written report and a journal, read as an admin the way PostgREST
 * would, and then drawn by the panel opened straight on the link.
 */
const ADMIN = '99691100-0000-4000-8000-000000000001';
const SPACE_A = '99691100-0000-4000-8000-00000000000a';
const SPACE_B = '99691100-0000-4000-8000-00000000000b';

let db: TeamTestDb;
let id: string;
const asAdminRpc = vi.hoisted(() => ({
  run: null as null | ((name: string, args: Record<string, unknown>) => Promise<unknown>)
}));

vi.mock('../apps/web/src/lib/supabase', () => ({
  withFreshSession: <T,>(run: () => PromiseLike<T>) => run(),
  requireSupabaseClient: () => ({
    rpc: (name: string, args: Record<string, unknown> = {}) =>
      asAdminRpc.run!(name, args).then(
        data => ({ data, error: null }),
        (error: unknown) => ({ data: null, error })
      ),
    functions: { invoke: vi.fn() }
  })
}));

import { VadyPanel } from '../apps/web/src/pages/admin/VadyPanel';
import { vadyApi } from '../apps/web/src/api/vady';

const call = async (name: string, args: Record<string, unknown>) => {
  const params = Object.values(args);
  const placeholders = params.map((_, i) => `$${i + 1}`).join(', ');
  const rows = await db.asUser<{ r: unknown }>(
    ADMIN,
    `select public.${name}(${placeholders}) as r`,
    params
  );
  return rows[0]!.r;
};

beforeAll(async () => {
  db = await createTeamTestDb();
  await createUser(db, { id: ADMIN, email: 'admin@example.test' });
  await db.root('insert into public.admin_users(user_id) values ($1)', [ADMIN]);
  await db.root('set session_replication_role = replica');
  try {
    await db.root(
      `insert into public.teams(id, name, owner_id, storage_backend) values
         ($1, 'Alpha space', $3, 'r2'), ($2, 'Beta space', $3, 'r2')`,
      [SPACE_A, SPACE_B, ADMIN]
    );
  } finally {
    await db.root('set session_replication_role = origin');
  }
  const rows = await db.root<{ id: string }>(
    `insert into public.vady_findings (fingerprint, class, cause_key, status, first_seen_at, last_seen_at,
       open_subjects, peak_subjects, teams, evidence_hash, report_hash, owner_line, report_md, report_json,
       report_model, report_at, status_at)
     values ('deep', 'catalog.r2_reconciliation_stuck', 'c', 'approved', now() - interval '3 hours', now(),
       3, 4, 2, 'h', 'h', 'Каталоги R2 не оновлюються', $1, $2::jsonb, 'claude-haiku-5-5', now(), now())
     returning id`,
    [
      '# catalog.r2_reconciliation_stuck · abc… · approved · severity 3\n\n**Що:** x\n\n    select 1\n',
      JSON.stringify({ hypothesis: 'h' })
    ]
  );
  id = rows[0]!.id;
  await db.root(
    `insert into public.vady_finding_subjects (finding_id, subject_key, team_id, first_seen_at, last_seen_at, cleared_at, evidence)
     values ($1, 'catalog:1', $2, now(), now(), null, $4::jsonb), ($1, 'catalog:2', $2, now(), now(), null, null),
            ($1, 'catalog:3', $3, now(), now(), null, null), ($1, 'catalog:4', $3, now(), now(), now(), null)`,
    [id, SPACE_A, SPACE_B, JSON.stringify({ x: 1 })]
  );
  await db.root(
    `insert into private.vady_events (finding_id, kind, detail) values
       ($1, 'opened', '{}'::jsonb), ($1, 'notified', $2::jsonb), ($1, 'status', $3::jsonb)`,
    [
      id,
      JSON.stringify({ reason: 'new' }),
      JSON.stringify({ from: 'new', to: 'approved', actor: 'owner:tg' })
    ]
  );
}, 300_000);
afterAll(async () => {
  await db?.close();
});
beforeEach(() => {
  localStorage.setItem('language', 'uk');
  asAdminRpc.run = call;
  history.replaceState(null, '', `/admin?vady=${id}`);
});
afterEach(() => cleanup());

describe('a finding opened from the Telegram link', () => {
  it('is read by the API from the real function, with its subjects and journal', async () => {
    const detail = await vadyApi.finding(id);
    expect(detail).toMatchObject({
      id,
      status: 'approved',
      findingClass: 'catalog.r2_reconciliation_stuck'
    });
    expect(detail!.reportMd).toContain('select 1');
    expect(detail!.subjects.map(s => s.spaceName).sort()).toEqual([
      'Alpha space',
      'Alpha space',
      'Beta space',
      'Beta space'
    ]);
    expect(detail!.events.map(e => e.kind)).toEqual(expect.arrayContaining(['opened', 'status']));
  });

  it('is drawn by the panel opened straight on the address, with no error', async () => {
    render(<VadyPanel />);
    const dialog = within(await screen.findByRole('dialog'));
    expect(await dialog.findByText('select 1')).toBeTruthy();
    expect(dialog.getByText('Alpha space')).toBeTruthy();
    expect(screen.queryByText('Не вдалося завантажити.')).toBeNull();
  });
});
