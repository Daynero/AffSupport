import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const exec = promisify(execFile);

/**
 * The Mac build on GitHub: what the night needs from there, asked at start.
 *
 * Owner decision 2026-12-07: the macOS packages are built by a GitHub workflow
 * instead of on this Mac. The things that used to stop a local build at night
 * -- a Keychain dialog, a notary profile -- move with it, and become different
 * things that stop it: a secret missing from the `release` environment, a
 * workflow that is disabled or not on the default branch. Each is a name or a
 * state GitHub answers in a second, so they are asked at start like the local
 * ones were. Values are never read: `gh secret list` returns names only.
 *
 * `SOTY_RELEASE_MACOS_BUILD=local` keeps the local build, and with it the
 * Keychain and codesign checks (unattended.mjs); anything else is the cloud.
 */

export const RELEASE_ENVIRONMENT = 'release';
/** The workflow that builds and signs the Mac packages (relspeed/runner owns it). */
export const MACOS_WORKFLOW = 'release-macos.yml';
/**
 * Secrets the Mac workflow reads from the `release` environment. One list, so
 * the workflow's own check and this preflight cannot disagree about it.
 */
export const MACOS_CLOUD_SECRETS = Object.freeze([]);

const pass = (id, message, detail) => ({ id, ok: true, severity: 'info', message, fix: null, detail });
const warn = (id, message, fix, detail) => ({ id, ok: true, severity: 'warning', message, fix, detail });
const refuse = (id, message, fix, detail) => ({ id, ok: false, severity: 'error', message, fix, detail });

/** @returns {'github' | 'local'} */
export function macosBuildMode(env = process.env) {
  return env.SOTY_RELEASE_MACOS_BUILD === 'local' ? 'local' : 'github';
}

function nonInteractive(env) {
  return { ...env, GH_PROMPT_DISABLED: '1', GIT_TERMINAL_PROMPT: '0', NO_COLOR: '1' };
}

function failure(error) {
  const value = /** @type {{stderr?: string, message?: string}} */ (error);
  return `${value.stderr ?? ''}`.trim() || value.message || String(error);
}

/**
 * @param {{cwd: string, env?: NodeJS.ProcessEnv, run?: typeof exec, required?: readonly string[], environment?: string}} options
 */
export async function checkCloudSecrets({
  cwd,
  env = process.env,
  run = exec,
  required = MACOS_CLOUD_SECRETS,
  environment = RELEASE_ENVIRONMENT
}) {
  const gh = env.SOTY_RELEASE_GH || 'gh';
  let names;
  try {
    const { stdout } = await run(gh, ['secret', 'list', '--env', environment, '--json', 'name'], {
      cwd,
      timeout: 30_000,
      env: nonInteractive(env)
    });
    names = new Set(JSON.parse(stdout).map(entry => entry.name));
  } catch (error) {
    const detail = failure(error);
    if (/HTTP 404|not found/iu.test(detail))
      return refuse(
        'cloud-secrets',
        `У репозиторії немає GitHub Environment «${environment}»: Mac-збірка в хмарі не стартує.`,
        `Створи Environment «${environment}» у Settings → Environments і додай секрети Mac-збірки.`,
        { error: detail }
      );
    return warn(
      'cloud-secrets',
      `Не вдалося спитати GitHub про секрети Environment «${environment}».`,
      'Перевір мережу й gh auth status.',
      { error: detail }
    );
  }
  const missing = required.filter(name => !names.has(name));
  if (missing.length)
    return refuse(
      'cloud-secrets',
      `В Environment «${environment}» бракує секретів для Mac-збірки: ${missing.join(', ')}.`,
      `Додай їх: gh secret set <ім'я> --env ${environment} (значення — з головної копії, не з git).`,
      { missing }
    );
  return pass('cloud-secrets', `Усі ${required.length} секрети Mac-збірки є в Environment «${environment}».`);
}

/**
 * The workflow exists on GitHub and is not disabled: a dispatch to a missing or
 * switched-off workflow fails only when the step gets there.
 *
 * @param {{cwd: string, env?: NodeJS.ProcessEnv, run?: typeof exec, workflow?: string}} options
 */
export async function checkCloudWorkflow({ cwd, env = process.env, run = exec, workflow = MACOS_WORKFLOW }) {
  const gh = env.SOTY_RELEASE_GH || 'gh';
  let workflows;
  try {
    const { stdout } = await run(gh, ['workflow', 'list', '--all', '--json', 'path,state'], {
      cwd,
      timeout: 30_000,
      env: nonInteractive(env)
    });
    workflows = JSON.parse(stdout);
  } catch (error) {
    return warn(
      'cloud-workflow',
      'Не вдалося спитати GitHub про workflow Mac-збірки.',
      'Перевір мережу й gh auth status.',
      { error: failure(error) }
    );
  }
  const found = workflows.find(entry => entry.path === `.github/workflows/${workflow}`);
  if (!found)
    return refuse(
      'cloud-workflow',
      `GitHub не знає workflow ${workflow}: його нема в основній гілці.`,
      `Злий .github/workflows/${workflow} в основну гілку — запускати можна лише workflow, який там є.`
    );
  if (found.state !== 'active')
    return refuse(
      'cloud-workflow',
      `Workflow ${workflow} вимкнено (${found.state}): Mac-збірка в хмарі не стартує.`,
      `gh workflow enable ${workflow}`,
      { state: found.state }
    );
  return pass('cloud-workflow', `Workflow ${workflow} увімкнено.`);
}

/** The cloud build's checks, run together. */
export async function inspectCloudBuild({ cwd, env = process.env, run = exec }) {
  const timed = async check => {
    const started = Date.now();
    return { ...(await check()), durationMs: Date.now() - started };
  };
  return Promise.all([
    timed(() => checkCloudSecrets({ cwd, env, run })),
    timed(() => checkCloudWorkflow({ cwd, env, run }))
  ]);
}
