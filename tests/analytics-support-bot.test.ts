import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { getSupportBot } from '../scripts/analytics/support-bot';
import { createAnalyticsDb, type AnalyticsTestDb } from './support/analytics-pglite';

/** `support-bot` reads the views of 20270402100000; here they are the migration's own. */
const AS_OF = '2027-01-13T12:00:00.000Z';
let db: AnalyticsTestDb;
beforeEach(async () => {
  db = await createAnalyticsDb();
}, 30000);
afterEach(async () => db?.close());

describe('support-bot', () => {
  it('is unsupported, not empty, before the projection exists', async () => {
    const value = await getSupportBot(AS_OF);
    expect(value.status).toBe('unsupported');
    expect(value.blind_spots[0]).toMatch(/not even that nobody wrote/u);
  });

  it('names a missed countdown, a message that waits and a person nobody answered', async () => {
    await db.exec(`do $$ begin
        if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon; end if;
        if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated; end if;
        if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role; end if;
      end $$; create schema if not exists private;`);
    await db.exec(readFileSync('supabase/migrations/20270402100000_support_bot.sql', 'utf8'));
    await db.exec(`update private.support_settings set enabled = true, monthly_cap_usd = 0;
      insert into private.support_conversations
          (id, chat_id, user_name, opened_at, last_message_at, pending_since, due_at, waiting_since) values
        ('11111111-1111-4111-8111-111111111111', 700, 'Оля', '2027-01-13T11:00:00Z', '2027-01-13T11:00:00Z',
          '2027-01-13T11:00:00Z', '2027-01-13T11:05:00Z', null),
        ('22222222-2222-4222-8222-222222222222', 701, 'Іван', '2027-01-12T09:00:00Z', '2027-01-12T09:00:00Z',
          null, null, '2027-01-12T09:00:00Z');
      insert into private.support_outbox (conversation_id, target, kind, body, error, created_at)
        values ('22222222-2222-4222-8222-222222222222', 'user', 'text', 'таємниця',
          'SUPPORT_TELEGRAM_sendMessage 502', '2027-01-13T11:30:00Z');
      insert into private.support_counters (day, name, n) values ('2027-01-13', 'topics_left', 2);`);
    const value = await getSupportBot(AS_OF);
    expect(value.state).toMatchObject({ enabled: true, work_hours: '10:00-20:00 Kyiv' });
    expect(value.findings).toHaveLength(5);
    expect(value.findings.join('\n')).toMatch(/2027-01-13: 2 topics with old words/u);
    expect(value.findings.join('\n')).toMatch(
      /11111111.*should have answered at 2027-01-13T11:05/u
    );
    expect(value.findings.join('\n')).toMatch(/22222222.*waits to be sent.*sendMessage 502/u);
    expect(value.findings.join('\n')).toMatch(/22222222.*person of support/u);
    expect(JSON.stringify(value)).not.toMatch(/Оля|Іван|таємниця|"70[01]"/u);
  });
});
