// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { copyOf } from '../apps/web/src/start/stage-clock';

describe('the copy a stage leaves when it goes', () => {
  it('keeps its scroll and leaves out what was already fading', () => {
    const pane = document.createElement('div');
    pane.innerHTML =
      '<div class="sc-ghosts"><p>old</p></div><ul><li>row</li></ul><p class="is-leaving">gone</p>';
    const into = document.createElement('div');
    document.body.append(pane, into);
    pane.querySelector('ul')!.scrollTop = 40;
    const copy = copyOf(pane, into);
    expect(copy.querySelector('ul')!.scrollTop).toBe(40);
    expect(copy.textContent).toBe('row');
    expect(copy.inert).toBe(true);
  });
});
