import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * A control that opens a menu or a popover says so with `aria-haspopup`. `lib/auto-crossfade.ts`
 * tells it by that from a fold: a bare `aria-expanded` lays a copy of the whole section over
 * itself on the press, and that copy was the flash on every menu (owner's note A, 2026-12-22).
 */

const SOURCE = join(process.cwd(), 'apps/web/src');
/** Folds, in files that open menus too: what is under them does change. File → how many. */
const FOLDS: Record<string, number> = {
  'team/accounts/AccountGroup.tsx': 1,
  'team/accounts/AccountSpace.tsx': 1
};

function sources(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return relative(SOURCE, path) === 'dev' ? [] : sources(path);
    return entry.name.endsWith('.tsx') ? [path] : [];
  });
}

describe('controls that open a menu', () => {
  it('say so with aria-haspopup beside aria-expanded', () => {
    const bare: Record<string, number> = {};
    for (const path of sources(SOURCE)) {
      const text = readFileSync(path, 'utf8');
      if (!/<(?:Popover|DropdownMenu)\b/u.test(text)) continue;
      for (const match of text.matchAll(/aria-expanded=/gu)) {
        const around = text.slice(Math.max(0, match.index - 400), match.index + 400);
        if (around.includes('aria-haspopup')) continue;
        const file = relative(SOURCE, path).split(sep).join('/');
        bare[file] = (bare[file] ?? 0) + 1;
      }
    }
    expect(bare).toEqual(FOLDS);
  });
});
