import { phaseOf } from './steps.mjs';

/**
 * What a stopped release says to the person it stopped for.
 *
 * The journal already holds the failure -- a code and the tool's last three
 * lines -- which is the right record for whoever repairs it and the wrong thing
 * to put in front of somebody deciding whether they can go to bed. They need two
 * sentences: what is wrong, and what to do. In the owner's language, with no
 * identifiers and no commands, because the screen this appears on is glanced at,
 * not read.
 *
 * This is a translation table, not a diagnosis. An unrecognised failure gets an
 * honest general sentence rather than a guess; the precise words are still in
 * the journal beside it.
 */

/** How each step is named to the owner when nothing more specific is known. */
const STEP_NAMES = Object.freeze({
  preflight: 'Перевірка перед стартом',
  prepare: 'Підготовка',
  candidate_gate: 'Перевірка кандидата',
  beta_package: 'Збірка бети',
  beta_verify: 'Перевірка бети',
  backend_beta: 'Репетиція змін бази',
  readiness: 'Перевірка готовності',
  windows_smoke: 'Перевірка на GitHub',
  macos_package: 'Збірка для Mac',
  publish: 'Публікація файлів',
  manifest: 'Підпис маніфесту',
  manifest_beta_verify: 'Перевірка після підпису',
  backend_apply: 'Зміни на сервері',
  deploy: 'Викладка сайту',
  live_verify: 'Перевірка живого сайту'
});

/**
 * Known causes, most specific first. Each is something a release has actually
 * stopped on; the pattern is the tool's own wording.
 * @type {ReadonlyArray<{code: string, test: RegExp, reason: string, action: string}>}
 */
const KNOWN = Object.freeze([
  {
    code: 'OUTCOME_UNKNOWN',
    test: /^EFFECT_AMBIGUOUS\b/u,
    reason: 'Невідомо, чи завершилась публікація.',
    action: 'Нічого не запускай повторно: спершу треба перевірити, що вже опубліковано.'
  },
  {
    code: 'BETA_PORT_BUSY',
    test: /target environment is running on port|EADDRINUSE|address already in use/iu,
    reason: 'Порт бети зайнятий: на цьому Mac уже працює інша бета.',
    action: 'Закрий бету, що працює, і запусти реліз знову.'
  },
  {
    code: 'DMG_VOLUME_MOUNTED',
    test: /DMG volume is already mounted/iu,
    reason: 'Образ диска Soty відкритий у Finder.',
    action: 'Витягни диск Soty у Finder і запусти реліз знову.'
  },
  {
    code: 'MACOS_CI_FAILED',
    test: /macOS workflow run \d+ ended|MACOS_CLOUD_|MACOS_RELEASE_EVIDENCE_|MACOS_EVIDENCE_/u,
    reason: 'Збірка для Mac на GitHub не пройшла.',
    action: 'Відкрий прогін на GitHub, виправ причину і запусти реліз знову.'
  },
  {
    code: 'WINDOWS_CI_FAILED',
    test: /Windows workflow run \d+ ended|watch-github-run\.mjs/iu,
    reason: 'Перевірка на GitHub не пройшла.',
    action: 'Потрібен фікс у коді й новий запуск релізу.'
  },
  {
    code: 'MACOS_TRUST',
    test: /MACOS_TRUST_|NOTARY_PROFILE|NOTARIZE_FAILED|SIGN_IDENTITY_REQUIRED|SIGN_FAILED|STAPLE_FAILED|GATEKEEPER_REJECTED/u,
    reason: 'Підпис або нотаризація Apple не працюють.',
    action: 'Перевір сертифікат Developer ID і доступ до нотаризації, потім запусти реліз знову.'
  },
  {
    code: 'UPDATER_KEY',
    test: /NATIVE_UPDATE_KEY|NATIVE_UPDATE_DEFERRAL|NATIVE_UPDATE_QUALIFICATION/u,
    reason: 'Ключ автооновлення відсутній або не той.',
    action: 'Поверни ключ автооновлення на місце і запусти реліз знову.'
  },
  {
    code: 'NOT_ON_BETA_LINE',
    test: /BETA_PACKAGE_SOURCE_MISMATCH|BETA_PROMOTION|not contained in|is not an ancestor|verify-beta-promotion/iu,
    reason: 'Коміт релізу не входить у гілку beta або бета для нього не перевірена.',
    action: 'Онови гілку beta до коміту релізу і запусти реліз знову.'
  },
  {
    code: 'RELEASE_FILES_MISSING',
    test: /RELEASE_WORKTREE_DEPENDENCIES_DIFFER|config\/keys|release\/inputs|No verified packaged runtime|ENOENT/u,
    reason: 'На цьому Mac бракує файлів для релізу: ключів, залежностей або вхідних даних.',
    action: 'Віднови потрібні файли в теці релізу і запусти реліз знову.'
  },
  {
    code: 'MACHINE_BUSY',
    test: /^(?:PROBE_UNAVAILABLE|RESOURCE_WAIT|RELEASE_ADMISSION_DENIED)\b/u,
    reason: 'Mac перевантажений або не може виміряти вільні ресурси.',
    action: 'Закрий важкі програми і запусти реліз знову.'
  },
  {
    code: 'NETWORK',
    test: /could not resolve host|unable to access|ETIMEDOUT|ECONNRESET|ENOTFOUND|EAI_AGAIN|network is unreachable|i\/o timeout|TLS handshake|could not list release-(?:windows|macos)\.yml runs/iu,
    reason: "Немає зв'язку з мережею або з GitHub.",
    action: 'Перевір інтернет і запусти реліз знову.'
  }
]);

/**
 * @param {{stepId?: string | null, error?: {code?: string, subject?: string} | null, attendedUntil?: string, verdictGiven?: boolean}} failure
 *   `attendedUntil` is where this run's attended phase ends, when it is not the
 *   registry's default (see `phaseOf`). `verdictGiven` says this walk has
 *   already told its owner the release can be left: a step may straddle that
 *   moment -- the Mac step of a run built on GitHub does -- and a stop after it
 *   is the unattended kind whatever the step.
 * @returns {{code: string, reason: string, action: string, stepId: string | null, phase: 1 | 2}}
 */
export function attentionFor({
  stepId = null,
  error = null,
  attendedUntil = undefined,
  verdictGiven = false
}) {
  const code = String(error?.code ?? 'GATE_FAILED');
  // The code leads, so a rule may match on it or on the tool's words.
  const text = `${code} ${error?.subject ?? ''}`;
  const known = KNOWN.find(candidate => candidate.test.test(text));
  let phase = /** @type {1 | 2} */ (1);
  try {
    if (stepId) phase = phaseOf(stepId, attendedUntil);
  } catch {
    /* An unknown step is reported as the attended phase: the cautious reading. */
  }
  if (verdictGiven) phase = 2;
  if (known) return { code: known.code, reason: known.reason, action: known.action, stepId, phase };
  const name = (stepId && STEP_NAMES[stepId]) || 'Реліз';
  return {
    code,
    reason: `Крок «${name}» зупинився з помилкою.`,
    action: 'Подивись причину в моніторі, виправ її і запусти реліз знову.',
    stepId,
    phase
  };
}
