import { appendFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

// Persist progress even when a worker hangs before Vitest writes its JSON
// summary. The normal console budget and verification verdict stay unchanged.
const progressPath = path.resolve('verification-progress.log');
const record = (stage, moduleId) =>
  appendFileSync(progressPath, `${new Date().toISOString()} ${stage} ${moduleId}\n`);

export default class SuiteProgressReporter {
  onTestRunStart() {
    const shard = process.env.SOTY_VERIFY_SHARD;
    const header = `${new Date().toISOString()} suite started${shard ? ` shard ${shard}` : ''}\n`;
    // Shards may overlap, so none of them may truncate the shared log: the suite
    // runner clears it once. A direct `vitest run` still starts it afresh.
    if (shard) appendFileSync(progressPath, header);
    else writeFileSync(progressPath, header);
  }

  /** @param {import('vitest/node').TestModule} testModule */
  onTestModuleQueued(testModule) {
    record('COLLECT', testModule.moduleId);
  }

  /** @param {import('vitest/node').TestModule} testModule */
  onTestModuleStart(testModule) {
    record('START', testModule.moduleId);
  }

  /** @param {import('vitest/node').TestModule} testModule */
  onTestModuleEnd(testModule) {
    record('END', testModule.moduleId);
  }

  /**
   * A test that passed only on retry left the run green. Name it where someone
   * will see it — the log, and the run's summary page on GitHub — so the retry
   * stays a safety net rather than a place for races to live.
   *
   * @param {import('vitest/node').TestCase} testCase
   */
  onTestCaseResult(testCase) {
    if (!testCase.diagnostic()?.flaky) return;
    const file = path.relative(process.cwd(), testCase.module.moduleId).replaceAll('\\', '/');
    const name = `${file} > ${testCase.fullName}`;
    record('FLAKY', name);
    const summary = process.env.GITHUB_STEP_SUMMARY;
    if (summary) appendFileSync(summary, `- passed only on retry: \`${name}\`\n`);
  }
}
