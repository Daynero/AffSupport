import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

describe('responsive image embedding layout', () => {
  const css = readFileSync('apps/web/src/styles.css', 'utf8');

  it('wraps the start, end and length groups instead of squeezing them', () => {
    const tools = readFileSync('apps/web/src/styles/tools.css', 'utf8');
    expect(tools).toMatch(/\.embedding-tail-row\s*\{[^}]*flex-wrap:\s*wrap/);
  });

  it('keeps the controls in both image columns on the same row', () => {
    expect(css).toMatch(/\.image-column\s*\{[^}]*grid-template-rows:\s*auto minmax\(0, 1fr\) auto/);
  });

  it('shows two complete image rows before enabling vertical scrolling', () => {
    const scrollBlock = css.match(/\.image-grid-scroll\s*\{([^}]*)\}/)?.[1] ?? '';
    expect(scrollBlock).toMatch(/--image-grid-row-height:\s*124px/);
    expect(scrollBlock).toMatch(
      /max-height:\s*calc\(\s*var\(--image-grid-row-height\) \+ var\(--image-grid-row-height\) \+ var\(--image-grid-gap\) \+ 4px\s*\)/
    );
    // The wrapper itself does not scroll: an unscrollable box with overflow
    // containment still eats wheel events. Scrolling is switched on by the
    // modifier the grid sets once the tiles really exceed two rows.
    expect(scrollBlock).toMatch(/overflow:\s*visible/);
    expect(scrollBlock).not.toMatch(/overflow-y:\s*auto/);
    const scrollable = css.match(/\.image-grid-scroll\.is-scrollable\s*\{([^}]*)\}/)?.[1] ?? '';
    expect(scrollable).toMatch(/overflow-y:\s*auto/);
    expect(scrollBlock + scrollable).not.toMatch(/scrollbar-gutter:\s*stable/);
  });
});
