import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * An animation that names nothing (021).
 *
 * `animation: menu-pop 220ms ease` with no `@keyframes menu-pop` anywhere is
 * silent: the browser drops it, the surface appears without its entrance, and
 * it reads as a decision. One was live when this was written — the user menu
 * had named a keyframe set that never existed.
 *
 * The sibling failure — a `var()` naming a property nobody declared — is caught
 * by `scripts/verify-styles.mjs`; this is the same class of defect one layer
 * along.
 */

const ROOT = path.resolve(import.meta.dirname, '..');
const SHEET_DIR = path.join(ROOT, 'apps/web/src/styles');
const SHEETS = [
  path.join(ROOT, 'apps/web/src/styles.css'),
  ...readdirSync(SHEET_DIR)
    .filter(entry => entry.endsWith('.css'))
    .map(entry => path.join(SHEET_DIR, entry))
];

const css = SHEETS.map(sheet => readFileSync(sheet, 'utf8')).join('\n');
const withoutComments = css.replace(/\/\*[\s\S]*?\*\//g, ' ');

/** Names CSS itself would never take for a keyframe set. */
const NOT_A_NAME = new Set([
  'none',
  'inherit',
  'initial',
  'unset',
  'revert',
  'infinite',
  'alternate',
  'alternate-reverse',
  'reverse',
  'normal',
  'forwards',
  'backwards',
  'both',
  'running',
  'paused',
  'linear',
  'ease',
  'ease-in',
  'ease-out',
  'ease-in-out',
  'step-start',
  'step-end'
]);

describe('the stylesheets', () => {
  it('never names a keyframe set that does not exist', () => {
    const declared = new Set(
      [...withoutComments.matchAll(/@keyframes\s+([A-Za-z_][\w-]*)/g)].map(match => match[1])
    );
    const missing = new Set<string>();
    for (const match of withoutComments.matchAll(/animation(?:-name)?:\s*([^;}]+)/g)) {
      for (const part of match[1].split(',')) {
        for (const token of part.trim().split(/\s+/)) {
          if (!/^[A-Za-z_][\w-]*$/.test(token)) continue;
          if (NOT_A_NAME.has(token) || token.startsWith('var(')) continue;
          if (!declared.has(token)) missing.add(token);
        }
      }
    }
    expect([...missing]).toEqual([]);
  });

  it('gives a registered property a value it can actually start from', () => {
    /*
     * `@property`'s `initial-value` has to be computationally independent, so a
     * `var()` there is invalid CSS. The browser drops the registration in
     * silence — and the production minifier refuses the whole stylesheet, which
     * is how this was found: `npm run build` stopped working.
     */
    for (const block of withoutComments.matchAll(/@property[^{]*\{([^}]*)\}/g)) {
      const initial = /initial-value:\s*([^;]+)/.exec(block[1]);
      expect(initial, 'a registered property needs an initial-value').not.toBeNull();
      expect(initial![1]).not.toContain('var(');
    }
  });

  it('never asks :has() of the page itself, or of every element there is', () => {
    /*
     * A selector is matched from its right end, so a part that is `:has()` alone is tried on
     * every element, the root included; `body:has(…)` is asked of the root outright. Either way
     * the browser walks up to `<html>` for each node that comes or goes and works out the whole
     * page again: 20 ms, ten times a second, while a montage played (087). A component says the
     * fact itself instead: a class on the frame, or `useRootMark` (`lib/root-mark.ts`).
     */
    const anchorOf = (selector: string, at: number): string => {
      let anchor = '';
      let depth = 0;
      for (let index = at - 1; index >= 0; index -= 1) {
        const char = selector[index];
        if (char === ')') depth += 1;
        else if (char === '(' && depth > 0) depth -= 1;
        else if (char === '(') {
          // Out of the `:not(` or `:is(` that holds it: the anchor is what that is said of.
          const name = /:[a-z-]+$/.exec(selector.slice(0, index))?.[0] ?? '';
          index -= name.length;
          anchor = '';
        } else if (depth === 0 && /[\s>+~,]/.test(char)) {
          if (
            !selector
              .slice(0, index + 1)
              .trimEnd()
              .endsWith('(')
          )
            break;
        } else if (depth === 0) anchor = char + anchor;
      }
      return anchor;
    };
    const wide = [...withoutComments.matchAll(/([^{}]*:has\([^{}]*)\{/g)].flatMap(([, selector]) =>
      [...selector.matchAll(/:has\(/g)]
        .filter(match =>
          /^(?:\*|html|body|:root|\.app-shell)?$/.test(anchorOf(selector, match.index))
        )
        .map(() => selector.trim())
    );
    expect(wide).toEqual([]);
  });

  it('opens an anchored surface from 0.95, not from nothing', () => {
    // docs/DESIGN-PRINCIPLES.md: animating from `scale(0)` looks like a glitch.
    for (const name of ['pop-in', 'ui-surface-in']) {
      const block = withoutComments.slice(withoutComments.indexOf(`@keyframes ${name}`));
      expect(block.slice(0, block.indexOf('}')), name).toContain('scale(0.95)');
    }
  });
});

/**
 * A merge that kept "both sides" of a conflict inside a rule once left a block
 * without its closing brace. Every gate that reads stylesheets with regular
 * expressions passed, the suite stayed green, and Vite answered 500 for the
 * whole stylesheet: a blank app. Parsing is the only check that sees it.
 */
describe('every stylesheet parses', () => {
  const sources = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap(entry =>
      entry.isDirectory()
        ? sources(path.join(dir, entry.name))
        : entry.name.endsWith('.css')
          ? [path.join(dir, entry.name)]
          : []
    );
  const files = sources(path.join(ROOT, 'apps/web/src'));

  it('finds the stylesheets it is meant to guard', () => {
    expect(files.length).toBeGreaterThan(3);
  });

  it.each(files.map(file => [path.relative(ROOT, file), file]))('%s', async (_name, file) => {
    const { default: postcss } = await import('postcss');
    expect(() => postcss.parse(readFileSync(file, 'utf8'), { from: file })).not.toThrow();
  });
});

/**
 * HeroUI's alert content slot is `height: 100%`. Inside the inventory's wrapping row that
 * percentage resolves against the first line only, so an action that wrapped to the second
 * line hung out under the alert's frame (the held-publication dialog, 10.12). jsdom has no
 * layout; the declaration that prevents it is what can be pinned.
 */
describe('the alert', () => {
  it('lets its words take their own height, so a wrapped action stays inside the frame', () => {
    const rule = /^\.ui-alert-body\s*\{([^}]*)\}/m.exec(withoutComments);
    expect(rule?.[1]).toMatch(/height:\s*auto/);
  });
});
