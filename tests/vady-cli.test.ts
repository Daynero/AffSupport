import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { functionsUrl, runVady, tokenPath, type VadyCliDeps } from '../scripts/vady';

/**
 * `npm run vady`: the token is made once and never printed; the request carries it in its header
 * only; exit code 2 is «stop, the status moved».
 */
const home = mkdtempSync(join(tmpdir(), 'vady-cli-'));
afterAll(() => rmSync(home, { recursive: true, force: true }));

const ID = '11111111-1111-4111-8111-111111111111';

function harness(answer: Record<string, unknown> = { ok: true, status: 'approved' }) {
  const lines: string[] = [];
  const sent: Array<{ url: string; headers: Record<string, string>; body: unknown }> = [];
  const deps: VadyCliDeps = {
    env: { VADY_FUNCTIONS_URL: 'https://ref.example/functions/v1', SOTY_VADY_AGENT: 'агент t1' },
    platform: 'darwin',
    home,
    fetcher: (url, init) => {
      sent.push({
        url: String(url),
        headers: init?.headers as Record<string, string>,
        body: JSON.parse(String(init?.body))
      });
      return Promise.resolve(new Response(JSON.stringify(answer)));
    },
    out: line => void lines.push(line)
  };
  return { deps, lines, sent };
}

describe('the token', () => {
  it('is written 0600, kept on a second run, and only its sha256 is printed', async () => {
    const h = harness();
    expect(await runVady(['token'], h.deps)).toBe(0);
    const path = tokenPath(h.deps);
    expect(path).toBe(join(home, 'Library', 'Application Support', 'Soty', 'vady', 'agent-token'));
    const token = readFileSync(path, 'utf8').trim();
    expect(token).toMatch(/^[0-9a-f]{64}$/u);
    if (process.platform !== 'win32') expect(statSync(path).mode & 0o777).toBe(0o600);
    const hash = createHash('sha256').update(token).digest('hex');
    expect(h.lines).toContain(`sha256: ${hash}`);
    expect(h.lines.join('\n')).not.toContain(token);

    await runVady(['token'], h.deps);
    expect(readFileSync(path, 'utf8').trim()).toBe(token);
    await runVady(['token', '--rotate'], h.deps);
    expect(readFileSync(path, 'utf8').trim()).not.toBe(token);
  });
});

describe('the commands', () => {
  it('send the token in the header and a latin label', async () => {
    const h = harness({ ok: true, status: 'fixed' });
    await runVady(['token'], h.deps);
    const token = readFileSync(tokenPath(h.deps), 'utf8').trim();
    h.lines.length = 0;
    expect(await runVady(['fixed', ID, '--sha', 'ABC1234', '--note', 'ok'], h.deps)).toBe(0);
    expect(h.sent[0]!.url).toBe('https://ref.example/functions/v1/vady/agent');
    expect(h.sent[0]!.headers['x-vady-agent-token']).toBe(token);
    expect(h.sent[0]!.body).toEqual({
      action: 'fixed',
      id: ID,
      agent: 't1',
      sha: 'abc1234',
      note: 'ok'
    });
    expect(h.lines.join('\n')).not.toContain(token);
    await runVady(['take', ID, '--as', 'harry'], h.deps);
    expect(h.sent[1]!.body).toEqual({ action: 'take', id: ID, agent: 'harry' });
  });

  it('exit 2 when the status moved, 1 when refused', async () => {
    const run = (answer: Record<string, unknown>, ...argv: string[]) =>
      runVady(argv, harness(answer).deps);
    expect(await run({ ok: true, status: 'in_progress' }, 'check', ID)).toBe(0);
    expect(await run({ ok: true, status: 'ignored' }, 'check', ID)).toBe(2);
    expect(await run({ ok: false, code: 'VADY_STATUS_CHANGED', status: 'later' }, 'take', ID)).toBe(
      2
    );
    expect(await run({ ok: false, code: 'VADY_AGENT_UNAUTHORIZED' }, 'check', ID)).toBe(1);
  });

  it('refuses a bad id or a missing sha before anything is sent', async () => {
    const h = harness();
    await expect(runVady(['take', 'x'], h.deps)).rejects.toThrow(/finding id/u);
    await expect(runVady(['fixed', ID], h.deps)).rejects.toThrow(/--sha/u);
    expect(h.sent).toEqual([]);
  });
});

describe('where the edge function is', () => {
  const ref = 'abcdefghijklmnopqrst';
  it('follows the analytics database', () => {
    const at = `https://${ref}.supabase.co/functions/v1`;
    expect(
      functionsUrl({
        ANALYTICS_DATABASE_URL: `postgres://ro:p@db.${ref}.supabase.co:5432/postgres`
      })
    ).toBe(at);
    expect(
      functionsUrl({
        ANALYTICS_DATABASE_URL: `postgres://ro.${ref}:p@aws-0-eu.pooler.supabase.com:6543/postgres`
      })
    ).toBe(at);
    expect(
      functionsUrl({ ANALYTICS_DATABASE_URL: 'postgres://ro:p@127.0.0.1:54322/postgres' })
    ).toBe('http://127.0.0.1:54321/functions/v1');
  });

  it('never sends the token in the clear off this computer', () => {
    expect(() => functionsUrl({ VADY_FUNCTIONS_URL: 'http://example.com/functions/v1' })).toThrow(
      /https/u
    );
    expect(() => functionsUrl({})).toThrow(/VADY_FUNCTIONS_URL/u);
  });
});
