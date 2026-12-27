import { readFileSync } from 'node:fs';
import postcss, { type Rule } from 'postcss';
import { expect, it } from 'vitest';

/*
 * The places for the results and the name's ending share one line in a tool's settings. Between
 * a phone and a tablet the card is too narrow for both: the field ran past the card's edge while
 * the wrap was kept for phones only.
 */
it('lets the name’s ending go to its own line at every width of the settings card', () => {
  const css = postcss.parse(
    readFileSync(new URL('../apps/web/src/styles/tools.css', import.meta.url), 'utf8')
  );
  const everywhere: Rule[] = [];
  css.walkRules('.settings-panel .output-control-row', rule => {
    if (rule.parent?.type === 'root') everywhere.push(rule);
  });
  const wraps = everywhere.some(rule =>
    rule.some(node => node.type === 'decl' && node.prop === 'flex-wrap' && node.value === 'wrap')
  );
  expect(wraps).toBe(true);
  css.walkDecls('flex-wrap', decl => {
    if ((decl.parent as Rule).selector?.includes('.output-control-row'))
      expect(decl.value).toBe('wrap');
  });
});
