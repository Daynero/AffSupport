import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { MACOS_CLOUD_WORKFLOW } from './macos-cloud.mjs';

const exec = promisify(execFile);

/**
 * The Mac build on GitHub: what the night needs from there, asked at start.
 *
 * Owner decision 2026-12-07: the macOS app is built by a GitHub workflow, ad-hoc
 * signed, and nothing more. GitHub holds no signing secrets: Developer ID,
 * notarization and the DMG stay on the release Mac, so the Keychain and codesign
 * checks (unattended.mjs) apply in both modes. What the cloud half adds is one
 * question: the workflow is on the default branch -- the runner dispatches it
 * with `--ref main` -- and is not disabled.
 *
 * The names live in macos-cloud.mjs (relspeed/runner), so the workflow, its
 * runner step and this preflight agree on them.
 */

const pass = (id, message, detail) => ({ id, ok: true, severity: 'info', message, fix: null, detail });
const warn = (id, message, fix, detail) => ({ id, ok: true, severity: 'warning', message, fix, detail });
const refuse = (id, message, fix, detail) => ({ id, ok: false, severity: 'error', message, fix, detail });

function nonInteractive(env) {
  return { ...env, GH_PROMPT_DISABLED: '1', GIT_TERMINAL_PROMPT: '0', NO_COLOR: '1' };
}

function failure(error) {
  const value = /** @type {{stderr?: string, message?: string}} */ (error);
  return `${value.stderr ?? ''}`.trim() || value.message || String(error);
}

/**
 * The workflow exists on GitHub and is not disabled: a dispatch to a missing or
 * switched-off workflow fails only when the step gets there.
 *
 * @param {{cwd: string, env?: NodeJS.ProcessEnv, run?: typeof exec, workflow?: string}} options
 */
export async function checkCloudWorkflow({
  cwd,
  env = process.env,
  run = exec,
  workflow = MACOS_CLOUD_WORKFLOW
}) {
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

/**
 * A release that plans its updater qualification (`nativeUpdates: 'qualify'`)
 * dispatches two workflows by name; GitHub runs only what the default branch
 * holds. Missing or disabled, the qualification never starts, and promote then
 * asks for a record nobody made -- said at start, as attention.
 *
 * The names come from scripts/qualify/workflows.mjs, a file that imports
 * nothing. Before that file is in this checkout there is nothing to check.
 *
 * @param {{cwd: string, env?: NodeJS.ProcessEnv, run?: typeof exec, workflows?: Record<string, string> | null}} options
 */
export async function checkQualifyWorkflows({ cwd, env = process.env, run = exec, workflows = undefined }) {
  let names = workflows;
  if (names === undefined) {
    try {
      // A specifier in a variable: the file arrives with relspeed/qualify, and
      // until then neither the typecheck nor this check may depend on it.
      const specifier = '../../qualify/workflows.mjs';
      names = (await import(specifier)).QUALIFY_WORKFLOWS;
    } catch {
      names = null;
    }
  }
  if (!names) return null;
  const gh = env.SOTY_RELEASE_GH || 'gh';
  let listed;
  try {
    const { stdout } = await run(gh, ['workflow', 'list', '--all', '--json', 'path,state'], {
      cwd,
      timeout: 30_000,
      env: nonInteractive(env)
    });
    listed = JSON.parse(stdout);
  } catch (error) {
    return {
      ...warn(
        'qualify-workflows',
        'Не вдалося спитати GitHub про workflow кваліфікації автооновлення.',
        'Перевір мережу й gh auth status.',
        { error: failure(error) }
      ),
      attention: true
    };
  }
  const missing = Object.values(names).filter(
    file =>
      !listed.some(entry => entry.path === `.github/workflows/${file}` && entry.state === 'active')
  );
  if (!missing.length)
    return pass('qualify-workflows', 'Workflow кваліфікації автооновлення є на основній гілці й увімкнені.');
  return {
    ...warn(
      'qualify-workflows',
      `Кваліфікацію автооновлення не буде запущено: на основній гілці нема або вимкнено ${missing.join(', ')}. Promote вимагатиме запис, якого ніхто не зробить.`,
      `Злий ${missing.map(file => `.github/workflows/${file}`).join(' і ')} в основну гілку (або gh workflow enable), або перезапусти без "nativeUpdates": "qualify".`,
      { missing }
    ),
    attention: true
  };
}

/** The cloud build's checks, run together. */
export async function inspectCloudBuild({ cwd, env = process.env, run = exec }) {
  const timed = async check => {
    const started = Date.now();
    return { ...(await check()), durationMs: Date.now() - started };
  };
  return Promise.all([timed(() => checkCloudWorkflow({ cwd, env, run }))]);
}
