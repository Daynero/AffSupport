/**
 * A way release 1.8.1 stopped after next, on promote, found at start.
 *
 * Release 1.8.1 stopped on promote, an hour and a half in, for two facts that
 * held before it built anything:
 *
 * - `CHANNEL_PRODUCTION_DRIFTED`: production served web bytes the channel had
 *   no record of -- web fixes had been deployed around it -- so promote would
 *   not move production, and `adopt-live` found none of thirteen archived
 *   bundles. Checked here exactly as promote checks it, by reading the live
 *   site (`status`, no write). Attention, not a refusal: the release to next
 *   is still worth making, and repairing the record may need a person.
 * - `CHANNEL_NATIVE_UPDATE_QUALIFICATION_REQUIRED` is no longer a check here:
 *   whether the updater ships is decided at start (native-updates-plan.mjs).
 *
 * Each check returns the preflight shape; `attention: true` marks a check the
 * runner also journals as `attention_needed` (format of relspeed/runner), and
 * `unverified: true` one that could not ask production at all.
 */

const pass = (id, message, detail) => ({ id, ok: true, severity: 'info', message, fix: null, detail });
const refuse = (id, message, fix, detail) => ({ id, ok: false, severity: 'error', message, fix, detail });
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
    return {
      ...refuse(
        'channel-production',
        'Не вдалося прочитати канал релізу: не зібрано packages/shared.',
        'npm run build -w @video-compressor/shared',
        { error: error instanceof Error ? error.message : String(error) }
      ),
      unverified: true
    };
  }
  if (!resolved?.previewSiteOrigin) return pass('channel-production', 'Ціль без каналу next: перевірка не потрібна.');
  let result;
  try {
    result = await status({ root, binding: resolved });
  } catch (error) {
    return {
      ...attention(
        'channel-production',
        'Не вдалося перевірити, що прод віддає записану версію каналу.',
        'Запусти npm run release:channel -- status і подивись, що відповідає прод.',
        { error: error instanceof Error ? error.message : String(error) }
      ),
      unverified: true
    };
  }
  const production = result.state?.production ?? null;
  if (!production) return pass('channel-production', 'Канал ще не має записаного проду.');
  if (result.live.production === null)
    return {
      ...attention(
        'channel-production',
        `${resolved.siteOrigin} не відповів; збіг проду з каналом не перевірено.`,
        'Перевір мережу; перед promote: npm run release:channel -- status.'
      ),
      unverified: true
    };
  if (result.live.production === false)
    return attention(
      'channel-production',
      `Прод віддає не ту версію, що записана в каналі (${production.version}): promote після релізу зупиниться.`,
      'npm run release:channel -- adopt-live, і якщо бандл знайдено — те саме з --confirm. Якщо не знайдено, веб викладали повз канал: знайди теку тієї збірки й передай --search=<тека>.',
      { recorded: production.version, outputDigest: production.outputDigest }
    );
  return pass('channel-production', `Прод віддає записану в каналі версію ${production.version}.`);
}
