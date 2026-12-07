import { execFile, spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const exec = promisify(execFile);

/**
 * Everything that could ask a person for something at three in the morning,
 * asked now, while the person is still at the machine.
 *
 * A release left overnight has to finish without anybody. The ways it used to
 * stop and wait for one were not bugs but prompts: a Keychain dialog for the
 * signing key, an expired notary profile, a `gh` token that needed a browser,
 * a Cloudflare login, a Supabase token -- each met by the step that needed it,
 * hours in, with nobody there to click. Each is exercised here the way the step
 * will exercise it, with no terminal and a timeout, so a prompt shows up as a
 * refusal with a sentence rather than a hang. The Keychain one is the reason
 * it runs at `start`: if macOS shows a dialog, the owner is there to choose
 * "Always Allow" and the night run never sees it.
 *
 * With the Mac build on GitHub (owner, 2026-12-07) the signing questions move
 * there too (cloud-preflight.mjs); they are asked here only for
 * `SOTY_RELEASE_MACOS_BUILD=local`.
 *
 * Plus two things that are not prompts but end a night run as surely: sleep
 * (the worker holds `caffeinate`, see {@link keepAwake}) and a battery.
 */

/** @typedef {{id: string, ok: boolean, severity: 'error' | 'warning' | 'info', message: string, fix: string | null, durationMs?: number, detail?: unknown}} Check */

const pass = (id, message, detail) => ({ id, ok: true, severity: 'info', message, fix: null, detail });
const warn = (id, message, fix, detail) => ({ id, ok: true, severity: 'warning', message, fix, detail });
const refuse = (id, message, fix, detail) => ({ id, ok: false, severity: 'error', message, fix, detail });

/** No terminal, no editor, no pager: a tool that wants a person fails instead. */
function nonInteractive(env) {
  return { ...env, GIT_TERMINAL_PROMPT: '0', GH_PROMPT_DISABLED: '1', CI: '1', NO_COLOR: '1' };
}

export async function checkPower({ run = exec } = {}) {
  try {
    const { stdout } = await run('pmset', ['-g', 'batt']);
    if (/AC Power/u.test(stdout)) return pass('power', 'Mac на живленні від мережі.');
    return warn(
      'power',
      'Mac працює від батареї: за ніч реліз може не дожити.',
      'Підключи зарядку перед тим, як іти.',
      { output: stdout.trim() }
    );
  } catch {
    return pass('power', 'Стан живлення невідомий (pmset недоступний).');
  }
}

/**
 * The signing identity answers without a dialog.
 *
 * `macosTrustPreflight` proves the identity exists, is valid and names the
 * team, and that the notary profile answers Apple -- but listing an identity
 * never touches its private key, and the key is what asks. So a throwaway file
 * is signed with it, under a timeout: a Keychain dialog waiting for a click is
 * a timeout here, not a frozen package step at night.
 */
/**
 * @param {{env?: NodeJS.ProcessEnv, run?: typeof exec, timeoutMs?: number, trust?: ((env: NodeJS.ProcessEnv) => Promise<unknown>) | null}} [options]
 */
export async function checkSigning({ env = process.env, run = exec, timeoutMs = 60_000, trust = null } = {}) {
  /**
   * Loaded here, not at the top: the trust module reads the shared package's
   * build, and a checkout that has not built it should get a sentence, not a
   * crash of the whole `start`.
   */
  let macosTrustPolicy;
  let trustPreflight = trust;
  try {
    ({ macosTrustPolicy } = await import('../../verify-macos-release-trust.mjs'));
    trustPreflight ??= (await import('./macos-trust-preflight.mjs')).macosTrustPreflight;
  } catch (error) {
    return refuse(
      'signing',
      'Не вдалося завантажити перевірку підпису: не зібрано packages/shared.',
      'npm run build -w @video-compressor/shared',
      { error: error instanceof Error ? error.message : String(error) }
    );
  }
  let policy;
  try {
    policy = macosTrustPolicy(env.SOTY_MACOS_TRUST_POLICY);
  } catch (error) {
    return refuse('signing', 'Політика підпису macOS невідома.', 'Перевір SOTY_MACOS_TRUST_POLICY.', {
      error: error instanceof Error ? error.message : String(error)
    });
  }
  if (policy === 'adhoc-pre-048') return pass('signing', 'Підпис Developer ID вимкнено політикою (adhoc).');
  try {
    await /** @type {(env: NodeJS.ProcessEnv) => Promise<unknown>} */ (trustPreflight)(env);
  } catch (error) {
    const code = (error instanceof Error ? error.message : String(error)).split(':')[0];
    const fixes = {
      MACOS_TRUST_INPUTS_MISSING: 'Запускай через run-release.sh: він підвантажує release-signing.env.',
      MACOS_TRUST_KEYCHAIN_UNAVAILABLE: 'Розблокуй Keychain (security unlock-keychain).',
      MACOS_TRUST_IDENTITY_MISSING: 'Сертифікат Developer ID Application має бути в Keychain з ключем.',
      MACOS_TRUST_IDENTITY_EXPIRED: 'Сертифікат Developer ID прострочено: потрібен новий в Apple Developer.',
      MACOS_TRUST_TEAM_MISMATCH: 'Сертифікат іншої команди: перевір MACOS_EXPECTED_TEAM_ID.',
      MACOS_TRUST_NOTARY_PROFILE_INVALID: 'Онови профіль: xcrun notarytool store-credentials <профіль>.'
    };
    return refuse('signing', `Підпис або нотаризація вночі не пройдуть (${code}).`, fixes[code] ?? null, {
      error: error instanceof Error ? error.message : String(error)
    });
  }
  const directory = await mkdtemp(path.join(tmpdir(), 'soty-sign-probe-'));
  try {
    const file = path.join(directory, 'probe');
    await writeFile(file, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    const keychain = env.SOTY_SIGNING_KEYCHAIN?.trim();
    await run(
      'codesign',
      [
        '--force',
        '--sign',
        env.SOTY_SIGNING_IDENTITY ?? '',
        '--timestamp=none',
        ...(keychain ? ['--keychain', keychain] : []),
        file
      ],
      { timeout: timeoutMs, env: nonInteractive(env) }
    );
    return pass('signing', 'Ключ підпису відповідає без діалогу Keychain; профіль нотаризації дійсний.');
  } catch (error) {
    const killed = /** @type {{killed?: boolean}} */ (error).killed;
    return refuse(
      'signing',
      killed
        ? 'Keychain просить дозволу на ключ підпису: вночі цей діалог нікому буде натиснути.'
        : 'Пробний підпис не вдався.',
      killed
        ? 'Запусти ще раз і в діалозі Keychain натисни «Always Allow» для codesign.'
        : 'Перевір, що ключ Developer ID є в Keychain і Keychain розблоковано.',
      { error: error instanceof Error ? error.message : String(error) }
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

export async function checkGitHub({ env = process.env, run = exec } = {}) {
  const gh = env.SOTY_RELEASE_GH || 'gh';
  try {
    await run(gh, ['auth', 'status', '--hostname', 'github.com'], { timeout: 30_000, env: nonInteractive(env) });
    return pass('github', 'GitHub CLI авторизований.');
  } catch {
    return refuse('github', 'GitHub CLI не авторизований: публікація вночі не пройде.', 'gh auth login (або gh auth refresh).');
  }
}

/** The wrangler the deploy step pins, read from it so the two cannot drift. */
export function wranglerPackage(cwd = process.cwd()) {
  try {
    return readFileSync(path.join(cwd, 'scripts/lib/release-channel/operations.mjs'), 'utf8').match(/const WRANGLER = '([^']+)'/u)?.[1] ?? 'wrangler';
  } catch {
    return 'wrangler';
  }
}

/** Cloudflare: the deploy step's wrangler, asked who it is. */
export async function checkCloudflare({ env = process.env, run = exec, cwd = process.cwd() } = {}) {
  try {
    const { stdout } = await run('npx', ['--yes', wranglerPackage(cwd), 'whoami'], {
      cwd,
      timeout: 60_000,
      env: nonInteractive(env)
    });
    if (/not authenticated/iu.test(stdout))
      return refuse('cloudflare', 'Wrangler не авторизований у Cloudflare: викладка вебу вночі не пройде.', 'npx wrangler login.');
    return pass('cloudflare', 'Cloudflare (wrangler) авторизований.');
  } catch (error) {
    const output = `${/** @type {{stdout?: string}} */ (error).stdout ?? ''}`;
    if (/not authenticated|login/iu.test(output))
      return refuse('cloudflare', 'Wrangler не авторизований у Cloudflare: викладка вебу вночі не пройде.', 'npx wrangler login.');
    return warn(
      'cloudflare',
      'Не вдалося спитати Cloudflare, хто я (wrangler whoami).',
      'Перевір мережу й npx wrangler whoami.',
      { error: error instanceof Error ? error.message : String(error) }
    );
  }
}

/**
 * Supabase: the release CLI token, asked of the Management API.
 *
 * @param {{roots?: string[], fetchImpl?: typeof fetch}} [options]
 */
export async function checkSupabase({ roots, fetchImpl = fetch } = {}) {
  const file = (roots ?? []).map(root => path.join(root, 'config/keys/supabase-release-cli.env')).find(existsSync);
  if (!file)
    return refuse('supabase', 'Немає токена Supabase для релізу (config/keys/supabase-release-cli.env).', 'Поклади файл у головну копію.');
  const token = readFileSync(file, 'utf8').match(/^SUPABASE_ACCESS_TOKEN=(.+)$/mu)?.[1]?.trim().replace(/^["']|["']$/gu, '');
  if (!token) return refuse('supabase', 'У supabase-release-cli.env немає SUPABASE_ACCESS_TOKEN.', 'Додай токен доступу Supabase.');
  try {
    const response = await fetchImpl('https://api.supabase.com/v1/projects', {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(20_000)
    });
    if (response.status === 401 || response.status === 403)
      return refuse('supabase', 'Токен Supabase відхилено: бекенд-крок вночі не пройде.', 'Створи новий токен у Supabase і заміни його в supabase-release-cli.env.');
    if (!response.ok) return warn('supabase', `Supabase відповів ${response.status}; токен не перевірено.`, null);
    return pass('supabase', 'Токен Supabase дійсний.');
  } catch {
    return warn('supabase', 'Не вдалося достукатися до Supabase; токен не перевірено.', 'Перевір мережу.');
  }
}

/**
 * Every unattended check, timed. Run at `start` for a real target.
 *
 * @param {{cwd: string, roots: string[], env?: NodeJS.ProcessEnv}} options
 * @returns {Promise<Check[]>}
 */
export async function inspectUnattended({ cwd, roots, env = process.env }) {
  const timed = async run => {
    const started = Date.now();
    return { ...(await run()), durationMs: Date.now() - started };
  };
  // The Mac app is built on GitHub unless SOTY_RELEASE_MACOS_BUILD=local, but
  // signed, notarized and packed here either way: the Keychain and codesign
  // questions are asked in both modes, the workflow's state only for github.
  const cloud = await import('./cloud-preflight.mjs');
  const { macosBuildMode } = await import('./macos-cloud.mjs');
  let local;
  try {
    local = macosBuildMode(env) === 'local';
  } catch {
    return [
      /** @type {Check} */ ({
        ...refuse(
          'macos-build',
          `SOTY_RELEASE_MACOS_BUILD=${env.SOTY_RELEASE_MACOS_BUILD}: невідомий спосіб Mac-збірки.`,
          'github (за замовчуванням) або local.'
        ),
        durationMs: 0
      })
    ];
  }
  // Independent and mostly network-bound: asked together.
  const checks = await Promise.all([
    timed(() => checkPower()),
    timed(() => checkSigning({ env })),
    timed(() => checkGitHub({ env })),
    timed(() => checkCloudflare({ env, cwd })),
    timed(() => checkSupabase({ roots }))
  ]);
  return local ? checks : [...checks, ...(await cloud.inspectCloudBuild({ cwd, env }))];
}

/**
 * Keeps the Mac awake for exactly as long as `pid` lives.
 *
 * `caffeinate -w` ends itself when the process it watches does, so a worker
 * that crashes or is killed cannot leave the machine sleepless. `-i` stops idle
 * sleep, `-m` disk idle sleep, `-s` system sleep on mains power; the display is
 * allowed to sleep. A machine without `caffeinate` releases anyway -- awake is
 * a convenience for a night run, not a reason to refuse one.
 *
 * @returns {{pid: number | undefined} | null}
 */
export function keepAwake(pid = process.pid, { env = process.env, platform = process.platform } = {}) {
  if (platform !== 'darwin' || env.VITEST || env.SOTY_RELEASE_KEEP_AWAKE === '0') return null;
  try {
    const child = spawn('caffeinate', ['-ims', '-w', String(pid)], { detached: true, stdio: 'ignore' });
    child.on('error', () => {});
    child.unref();
    return { pid: child.pid };
  } catch {
    return null;
  }
}
