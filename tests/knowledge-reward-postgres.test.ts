import { assertDisposablePostgresContainer } from './support/disposable-postgres';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { waitFor } from './support/wait.js';

/*
 * 094: two tabs that finish one video at the same moment. Both find it unpaid unless the second
 * waits for the first: two real sessions are needed to see that, which PGlite does not have.
 */
const container = process.env.SOTY_PROCESS_POSTGRES_CONTAINER;
const watcher = randomUUID();
const clip = `t${watcher.replaceAll('-', '').slice(0, 10)}`;
let video = 0;

async function sql(statement: string): Promise<string> {
  assertDisposablePostgresContainer(container);
  const child = execFile(
    'docker',
    [
      'exec',
      '-i',
      container!,
      'psql',
      '-X',
      '-qAt',
      '-v',
      'ON_ERROR_STOP=1',
      '-U',
      'supabase_admin',
      '-d',
      'postgres'
    ],
    { timeout: 15000, maxBuffer: 1024 * 1024 }
  );
  const result = new Promise<string>((resolve, reject) => {
    let output = '',
      error = '';
    child.stdout!.on('data', chunk => {
      output += String(chunk);
    });
    child.stderr!.on('data', chunk => {
      error = (error + String(chunk)).slice(-2000);
    });
    child.on('error', reject);
    child.on('close', code => (code === 0 ? resolve(output.trim()) : reject(new Error(error))));
  });
  child.stdin!.end(statement);
  return result;
}

/** The end of the video, as one tab sends it; `hold` keeps the transaction open. */
function finish(marker: string, hold = 0): Promise<string> {
  return sql(`begin;
    select set_config('request.jwt.claim.sub', '${watcher}', true) \\g /dev/null
    select public.knowledge_video_played(${video}, 1, '{0,60}', true) -> 'reward' ->> 'given' /* ${marker} */;
    ${hold ? `select pg_sleep(${hold}) /* ${marker}_hold */ \\g /dev/null` : ''}
    commit;`);
}

async function waiting(marker: string, event: 'PgSleep' | 'Lock') {
  await waitFor(
    async () =>
      (await sql(`select count(*) from pg_stat_activity where datname=current_database()
        and pid<>pg_backend_pid() and query like '%${marker}%' and query not like '%pg_stat_activity%'
        and ${event === 'Lock' ? "wait_event_type='Lock'" : "wait_event='PgSleep'"}`)) === '1',
    { timeoutMs: 5000, intervalMs: 30, describe: `atlas reward ${marker} ${event}` }
  );
}

describe.skipIf(!container)(
  '094 a watched video pays once [needs: disposable process PostgreSQL container]',
  () => {
    beforeAll(async () => {
      video = Number(
        await sql(`begin;
        insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data) values
          ('${watcher}','authenticated','authenticated','${watcher}@atlas-reward.test.invalid','{}','{}');
        insert into public.admin_users(user_id) values('${watcher}');
        update private.ai_settings set knowledge_reward_enabled = true where id;
        insert into private.knowledge_video_views(user_id,youtube_id,started_at)
          values('${watcher}','${clip}',now() - interval '1 hour');
        select id from private.save_knowledge_video(null,'launches','${clip}',60,null,null);
        commit;`)
      );
    });

    it('when a second tab finishes while the first is being paid', async () => {
      const first = finish('atlas_reward_first', 3);
      await waiting('atlas_reward_first_hold', 'PgSleep');
      const second = finish('atlas_reward_second');
      await waiting('atlas_reward_second', 'Lock');
      expect(await Promise.all([first, second])).toEqual(['20', '0']);
      expect(await sql(`select private.ai_bonus_balance('${watcher}')`)).toBe('20');
    }, 15000);
  }
);
