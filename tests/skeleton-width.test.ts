/**
 * A skeleton stays inside the place it stands in for (owner, 2026-12-23).
 *
 * The launches' tiles had a shape (16:10) and no width, in a grid whose rows have a height of
 * their own: the browser took the row's height, made the width from it, and eight tiles lay over
 * each other and out of the card. jsdom has no layout, so the rules that hold the width are what
 * is checked here.
 */
import { readFileSync } from 'node:fs';
import postcss, { type Rule } from 'postcss';
import { describe, expect, it } from 'vitest';

const sheet = (path: string) =>
  postcss.parse(readFileSync(new URL(`../apps/web/src/${path}`, import.meta.url), 'utf8'));
const components = sheet('styles/components.css');

function declared(root: postcss.Root, selector: string): Record<string, string> {
  const found: Record<string, string> = {};
  root.walkRules((rule: Rule) => {
    if (rule.parent?.type === 'root' && rule.selectors.includes(selector))
      rule.walkDecls(decl => void (found[decl.prop] = decl.value));
  });
  return found;
}

describe('a skeleton is never wider than its place', () => {
  it('holds every shape to the width it is given', () => {
    expect(declared(components, '.ui-skeleton')['max-width']).toBe('100%');
  });

  it('takes a tile’s width from its column, not from the height of its row', () => {
    const tile = declared(components, '.ui-skeleton--tile');
    expect(tile['aspect-ratio']).toBeTruthy();
    expect(tile.width).toBe('100%');
  });

  it('gives a launch on its way the height of a launch card', () => {
    expect(declared(components, '.launch-grid > .ui-skeleton--tile')['aspect-ratio']).toBe('auto');
  });

  it('gives a task on its way the height of a task card, on the board only', () => {
    const tile = declared(
      sheet('styles/tasks.css'),
      '.team-task-grid:not(.launch-grid) > .ui-skeleton--tile'
    );
    expect(tile['aspect-ratio']).toBe('auto');
    expect(tile.height).toBe('var(--task-card-height)');
  });

  it('lets no screen take the limit off again', () => {
    for (const path of [
      'styles.css',
      'styles/components.css',
      'styles/tasks.css',
      'styles/explorer.css',
      'styles/studio.css',
      'team/workspace/space-settings.css'
    ])
      sheet(path).walkRules(rule => {
        const ofSkeleton = /\.ui-skeleton(--\w+)?(?![\w-])/u.test(rule.selector);
        rule.walkDecls(/^(min-width|min-inline-size|max-width|max-inline-size)$/u, decl => {
          if (ofSkeleton)
            expect(`${path} ${rule.selector} ${decl.prop}: ${decl.value}`).toMatch(/: (0|100%)$/u);
        });
      });
  });
});
