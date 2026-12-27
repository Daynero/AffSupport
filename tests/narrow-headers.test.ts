import { readFileSync } from 'node:fs';
import postcss, { type AtRule, type Rule } from 'postcss';
import { expect, it } from 'vitest';

/*
 * What a window too narrow for its words does with them. Measured in a browser on 2026-12-26;
 * these hold the rules that made the numbers right.
 */
const sheet = (name: string) =>
  postcss.parse(
    readFileSync(new URL(`../apps/web/src/styles/${name}.css`, import.meta.url), 'utf8')
  );

/** The value `selector` gives `prop`, in the media query named (or outside any). */
function value(name: string, selector: string, prop: string, media?: string) {
  let found: string | undefined;
  sheet(name).walkRules(rule => {
    const parent = rule.parent as AtRule | Rule;
    const inside = parent.type === 'atrule' ? (parent as AtRule).params : undefined;
    if (inside !== media || !rule.selectors.includes(selector)) return;
    rule.walkDecls(prop, decl => void (found = decl.value));
  });
  return found;
}

const PHONE = '(max-width: 640px)';

it('gives a paid action a second line instead of cutting its price', () => {
  expect(value('montage', '.ui-button.montage-paid', 'white-space')).toBe('normal');
  expect(value('montage', '.ui-button.montage-paid', 'height')).toBe('auto');
});

it('keeps the montage’s name clear of the way out and of «Not saved» on a phone', () => {
  expect(value('montage', '.montage-bar-back', 'flex')).toBe('none');
  expect(value('montage', '.montage-bar-back > .ui-button-label', 'display', PHONE)).toBe('none');
  const unsaved = '.montage-bar-side.is-end:has(> .montage-bar-unsaved)';
  expect(value('montage', unsaved, 'grid-row', PHONE)).toBe('2');
  expect(value('montage', '.montage-bar > :nth-child(2)', 'grid-row', PHONE)).toBe('3');
});

it('gives the space’s chips a row of their own wherever one row is too narrow for them', () => {
  const chips = ".team-space-health[data-state='chips']";
  const upTo = '(max-width: 1024px)';
  expect(value('space-shell', chips, 'flex', upTo)).toBe('1 1 100%');
  expect(value('space-shell', `.team-space-shell-header:has(> ${chips})`, 'flex-wrap', upTo)).toBe(
    'wrap'
  );
});
