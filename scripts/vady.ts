#!/usr/bin/env -S npx tsx
import { createHash, randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadEnvFiles } from './analytics/db.js';

/**
 * `npm run vady` — how an agent takes a finding the owner told to fix, and closes it (AGENTS.md,
 * «Фіксимо вади»). It talks to the edge function `vady` (/agent) with a token of its own; the
 * database keeps only that token's sha256. Reading findings stays `npm run analytics -- vady`.
 *
 *   npm run vady -- check <id>                      may I still work on it?
 *   npm run vady -- take <id>                       approved -> in_progress
 *   npm run vady -- fixed <id> --sha <sha> [--note]  in_progress -> fixed
 *   npm run vady -- token [--rotate]                make the token, print its sha256 only
 *
 * Exit code: 0 go on; 2 stop — the status is not what you think; 1 anything else.
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const USAGE = `npm run vady -- check <id>
npm run vady -- take <id> [--as <label>]
npm run vady -- fixed <id> --sha <sha> [--note <text>] [--as <label>]
npm run vady -- token [--rotate]`;

export interface VadyCliDeps {
  env: Record<string, string | undefined>;
  platform: NodeJS.Platform;
  home: string;
  fetcher: typeof fetch;
  out: (line: string) => void;
}

export function tokenPath(deps: Pick<VadyCliDeps, 'env' | 'platform' | 'home'>): string {
  const base =
    deps.platform === 'darwin'
      ? join(deps.home, 'Library', 'Application Support')
      : deps.platform === 'win32'
        ? (deps.env.APPDATA ?? join(deps.home, 'AppData', 'Roaming'))
        : (deps.env.XDG_CONFIG_HOME ?? join(deps.home, '.config'));
  return join(base, 'Soty', 'vady', 'agent-token');
}

const sha256 = (value: string): string => createHash('sha256').update(value).digest('hex');

/**
 * The environment the analytics CLI reads is the one changed: the functions' address follows from
 * ANALYTICS_DATABASE_URL (a Supabase project, or a local stack whose API port is the database's
 * less one). VADY_FUNCTIONS_URL overrides it.
 */
export function functionsUrl(env: Record<string, string | undefined>): string {
  const local = (host: string) => host === '127.0.0.1' || host === 'localhost';
  const override = env.VADY_FUNCTIONS_URL?.trim();
  if (override) {
    const url = new URL(override);
    // The token never travels in the clear off this computer.
    if (url.protocol !== 'https:' && !local(url.hostname))
      throw new Error('VADY_FUNCTIONS_URL must be https (http only for this computer).');
    return override.replace(/\/+$/u, '');
  }
  const database = env.ANALYTICS_DATABASE_URL?.trim();
  if (database) {
    const url = new URL(database);
    if (local(url.hostname))
      return `http://127.0.0.1:${Number(url.port || 54322) - 1}/functions/v1`;
    const ref =
      /^db\.([a-z0-9]{20})\.supabase\.co$/u.exec(url.hostname)?.[1] ??
      /\.([a-z0-9]{20})$/u.exec(decodeURIComponent(url.username))?.[1];
    if (ref) return `https://${ref}.supabase.co/functions/v1`;
  }
  throw new Error(
    'Cannot tell where the edge function is: set ANALYTICS_DATABASE_URL (docs/ANALYTICS_CLI.md) or VADY_FUNCTIONS_URL.'
  );
}

function agentLabel(given: string | undefined, env: Record<string, string | undefined>): string {
  const raw =
    given ?? env.SOTY_VADY_AGENT ?? env.CLAUDE_CODE_SESSION_ID?.slice(0, 8) ?? 'cli';
  const label = raw.replace(/[^A-Za-z0-9._-]/gu, '').slice(0, 64);
  if (!/^[A-Za-z0-9]/u.test(label))
    throw new Error('--as needs a latin label (letters, digits, . _ -).');
  return label;
}

function makeToken(rotate: boolean, deps: VadyCliDeps): number {
  const path = tokenPath(deps);
  if (rotate || !existsSync(path)) {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    writeFileSync(path, `${randomBytes(32).toString('hex')}\n`, { mode: 0o600 });
    // The mode above only applies to a new file.
    chmodSync(path, 0o600);
  }
  // The token itself is never printed.
  deps.out(`Файл: ${path}`);
  deps.out(`sha256: ${sha256(readFileSync(path, 'utf8').trim())}`);
  deps.out('Цей хеш записується в базу один раз (private.vady_settings.agent_token_sha256).');
  return 0;
}

const STOP: Record<string, string> = {
  VADY_STATUS_CHANGED: 'Стоп: статус змінено.',
  VADY_TRANSITION_FORBIDDEN: 'Стоп: агенту такий перехід заборонено.',
  VADY_SHA_REQUIRED: 'Потрібен --sha.'
};
const FAIL: Record<string, string> = {
  VADY_AGENT_UNAUTHORIZED: 'Токен не прийнято: його sha256 у базі інший або порожній.',
  VADY_FINDING_NOT_FOUND: 'Знахідки з таким id немає.'
};

export async function runVady(argv: string[], deps: VadyCliDeps): Promise<number> {
  const [command, ...rest] = argv;
  const flags: Record<string, string> = {};
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i]!;
    if (arg === '--rotate') flags.rotate = '1';
    else if (arg === '--sha' || arg === '--note' || arg === '--as') {
      const value = rest[(i += 1)];
      if (value === undefined) throw new Error(`${arg} needs a value.`);
      flags[arg.slice(2)] = value;
    } else if (arg.startsWith('--')) throw new Error(`Unknown option ${arg}.\n${USAGE}`);
    else positional.push(arg);
  }
  if (command === 'token') return makeToken(flags.rotate === '1', deps);
  if (command !== 'check' && command !== 'take' && command !== 'fixed') {
    deps.out(USAGE);
    return 1;
  }
  const id = positional[0];
  if (!id || !UUID.test(id)) throw new Error(`${command} needs a finding id (uuid).`);
  const commit = flags.sha?.toLowerCase();
  if (command === 'fixed' && !/^[0-9a-f]{7,40}$/u.test(commit ?? ''))
    throw new Error('fixed needs --sha <commit sha, 7 to 40 hex>.');
  const path = tokenPath(deps);
  if (!existsSync(path)) throw new Error(`No agent token at ${path}: npm run vady -- token.`);

  const response = await deps.fetcher(`${functionsUrl(deps.env)}/vady/agent`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-vady-agent-token': readFileSync(path, 'utf8').trim()
    },
    body: JSON.stringify({
      action: command,
      id,
      agent: agentLabel(flags.as, deps.env),
      ...(command === 'fixed' ? { sha: commit, note: flags.note ?? null } : {})
    }),
    signal: AbortSignal.timeout(30_000)
  });
  const answer = (await response.json().catch(() => ({}))) as {
    ok?: boolean;
    code?: string;
    error?: { code?: string };
    status?: string;
    status_by?: string | null;
    owner_line?: string | null;
  };
  const code = answer.code ?? answer.error?.code ?? `HTTP ${response.status}`;
  const where = answer.status
    ? `статус ${answer.status}${answer.status_by ? ` (${answer.status_by})` : ''}`
    : '';

  if (!answer.ok) {
    if (STOP[code]) {
      deps.out(`${STOP[code]} ${where}`.trim());
      return 2;
    }
    deps.out(FAIL[code] ?? `Не вдалося: ${code}`);
    return 1;
  }
  if (command === 'check') {
    if (answer.owner_line) deps.out(answer.owner_line);
    const go = answer.status === 'approved' || answer.status === 'in_progress';
    deps.out(`${go ? 'Можна працювати' : 'Стоп'}: ${where}`);
    return go ? 0 : 2;
  }
  deps.out(`Готово: ${where}`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  loadEnvFiles();
  runVady(process.argv.slice(2), {
    env: process.env,
    platform: process.platform,
    home: homedir(),
    fetcher: fetch,
    out: line => process.stdout.write(`${line}\n`)
  })
    .then(code => {
      process.exitCode = code;
    })
    .catch((error: unknown) => {
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
      process.exitCode = 1;
    });
}
