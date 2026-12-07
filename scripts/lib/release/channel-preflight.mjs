import { readdirSync } from 'node:fs';
import path from 'node:path';

/**
 * The two ways release 1.8.1 stopped after next, on promote, found at start.
 *
 * Both are facts about the release channel that hold before the release builds
 * anything, and both were discovered an hour and a half in, when `promote`
 * refused:
 *
 * - `CHANNEL_PRODUCTION_DRIFTED`: production served web bytes the channel had
 *   no record of -- web fixes had been deployed around it -- so promote would
 *   not move production, and `adopt-live` found none of thirteen archived
 *   bundles. Checked here exactly as promote checks it, by reading the live
 *   site (`status`, no write). Attention, not a refusal: the release to next
 *   is still worth making, and repairing the record may need a person.
 * - `CHANNEL_NATIVE_UPDATE_QUALIFICATION_REQUIRED`: a build whose updater ships
 *   with its qualification deferred to promote (`SOTY_NATIVE_UPDATES=
 *   qualification-deferred-until-promote`) cannot be promoted without a record
 *   for its exact source. Nothing can produce that record before the build is
 *   published, so this is not a refusal: it is the thing a person must know at
 *   start, said as `attention` with what to do after next.
 *
 * Each check returns the preflight shape; `attention: true` marks a check the
 * runner also journals as `attention_needed` (format of relspeed/runner).
 */

const pass = (id, message, detail) => ({ id, ok: true, severity: 'info', message, fix: null, detail });
const refuse = (id, message, fix, detail) => ({ id, ok: false, severity: 'error', message, fix, detail });

/** Where qualification records are looked for: the runner's own directory. */
export function qualificationDirectories(runnerRoot) {
  return [path.join(runnerRoot, 'native-update-qualification'), runnerRoot];
}
const attention = (id, message, fix, detail) => ({
  id,
  ok: true,
  severity: 'warning',
  attention: true,
  message,
  fix,
  detail
});

/**
 * Production serves what the channel says it serves.
 *
 * @param {{root: string, binding?: object | null, statusImpl?: (options: object) => Promise<{state: any, live: {production: boolean | null}}>}} options
 */
export async function checkChannelProduction({ root, binding = null, statusImpl = null }) {
  let status = statusImpl;
  let resolved = binding;
  try {
    status ??= (await import('../release-channel/operations.mjs')).status;
    resolved ??= (await import('./bindings.mjs')).activeBinding();
  } catch (error) {
    return refuse(
      'channel-production',
      'Не вдалося прочитати канал релізу: не зібрано packages/shared.',
      'npm run build -w @video-compressor/shared',
      { error: error instanceof Error ? error.message : String(error) }
    );
  }
  if (!resolved?.previewSiteOrigin) return pass('channel-production', 'Ціль без каналу next: перевірка не потрібна.');
  let result;
  try {
    result = await status({ root, binding: resolved });
  } catch (error) {
    return attention(
      'channel-production',
      'Не вдалося перевірити, що прод віддає записану версію каналу.',
      'Запусти npm run release:channel -- status і подивись, що відповідає прод.',
      { error: error instanceof Error ? error.message : String(error) }
    );
  }
  const production = result.state?.production ?? null;
  if (!production) return pass('channel-production', 'Канал ще не має записаного проду.');
  if (result.live.production === null)
    return attention(
      'channel-production',
      `${resolved.siteOrigin} не відповів; збіг проду з каналом не перевірено.`,
      'Перевір мережу; перед promote: npm run release:channel -- status.'
    );
  if (result.live.production === false)
    return attention(
      'channel-production',
      `Прод віддає не ту версію, що записана в каналі (${production.version}): promote після релізу зупиниться.`,
      'npm run release:channel -- adopt-live, і якщо бандл знайдено — те саме з --confirm. Якщо не знайдено, веб викладали повз канал: знайди теку тієї збірки й передай --search=<тека>.',
      { recorded: production.version, outputDigest: production.outputDigest }
    );
  return pass('channel-production', `Прод віддає записану в каналі версію ${production.version}.`);
}

/**
 * A qualification record for `sourceSha`, if one is lying where records go.
 *
 * @param {string[]} directories
 * @param {string} sourceSha
 * @param {(file: string, sha: string) => Promise<unknown>} read
 */
async function findQualification(directories, sourceSha, read) {
  for (const directory of directories) {
    let names;
    try {
      names = readdirSync(directory).filter(name => /qualification.*\.json$/u.test(name));
    } catch {
      continue;
    }
    for (const name of names) {
      const file = path.join(directory, name);
      try {
        await read(file, sourceSha);
        return file;
      } catch {
        // Another source's record, or not a record.
      }
    }
  }
  return null;
}

/**
 * Promote will ask for the updater's qualification: say so at start.
 *
 * @param {{sourceSha: string, env?: NodeJS.ProcessEnv, directories: string[], read?: (file: string, sha: string) => Promise<unknown>}} options
 */
export async function checkPromoteQualification({ sourceSha, env = process.env, directories, read = null }) {
  let policy;
  let reader = read;
  try {
    const inputs = await import('../native-update-inputs.mjs');
    policy = inputs.nativeUpdatePolicy(env);
    reader ??= (await import('../native-update-qualification.mjs')).readNativeUpdateQualification;
  } catch (error) {
    return refuse(
      'promote-qualification',
      'Політика автооновлення в env суперечлива або невідома.',
      'Перевір SOTY_NATIVE_UPDATES і SOTY_NATIVE_UPDATE_QUALIFICATION у release-runner.env.',
      { error: error instanceof Error ? error.message : String(error) }
    );
  }
  if (policy !== 'deferred')
    return pass('promote-qualification', 'Кваліфікація автооновлення не відкладена до promote.');
  const found = await findQualification(directories, sourceSha, reader);
  if (found)
    return pass('promote-qualification', 'Запис кваліфікації автооновлення для цього коміту вже є.', { record: found });
  return attention(
    'promote-qualification',
    `Promote вимагатиме кваліфікацію автооновлення (31 сценарій) для ${sourceSha.slice(0, 8)}; запису ще нема.`,
    `Після публікації на next прожени кваліфікацію й передай у promote --native-update-qualification=<файл>; поклади запис у ${directories[0]}, щоб префлайт його бачив.`,
    { sourceSha }
  );
}
