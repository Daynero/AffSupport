import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * One writer of web bytes.
 *
 * Release 1.8.1 stopped at promote because production served a bundle the
 * release channel had never recorded: web fixes had been uploaded by paths that
 * spelled their own `wrangler pages deploy`. The channel's `publishWeb` (and the
 * `wranglerUpload` it uses) now archives and records every upload. A second
 * place that spells a Pages deploy is a second way to drift, so the only file
 * allowed to is the channel's.
 */
const ROOT = join(import.meta.dirname, '..');
const ALLOWED = new Set(['scripts/lib/release-channel/operations.mjs']);
// `'pages', 'deploy'` across lines in an argument array, or `pages deploy` in a shell line.
const PAGES_DEPLOY = /["'`]pages["'`]\s*,\s*["'`]deploy["'`]|\bpages\s+deploy\b/u;

function trackedSources(): string[] {
  return execFileSync(
    'git',
    ['ls-files', '-z', '--', 'scripts', 'apps', '.github', 'package.json'],
    {
      cwd: ROOT,
      encoding: 'utf8'
    }
  )
    .split('\0')
    .filter(file => /\.(?:c|m)?[jt]sx?$|\.sh$|\.ya?ml$|package\.json$/u.test(file));
}

describe('web publication contract', () => {
  it('spells a Cloudflare Pages deploy only in the release channel', () => {
    const offenders = trackedSources().filter(file => {
      if (ALLOWED.has(file)) return false;
      try {
        return PAGES_DEPLOY.test(readFileSync(join(ROOT, file), 'utf8'));
      } catch {
        return false;
      }
    });
    expect(
      offenders,
      'publish web through publishWeb in scripts/lib/release-channel/operations.mjs'
    ).toEqual([]);
  });

  it('still finds the one deploy it allows', () => {
    // Guards the pattern itself: if the channel's spelling changes shape, the
    // contract above would pass vacuously.
    for (const file of ALLOWED)
      expect(PAGES_DEPLOY.test(readFileSync(join(ROOT, file), 'utf8')), file).toBe(true);
  });
});
