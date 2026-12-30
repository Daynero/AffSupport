// @vitest-environment jsdom
import { afterEach, expect, it } from 'vitest';
import { cardShortcutBlocked } from '../apps/web/src/team/useCardListSelection';

afterEach(() => {
  document.body.innerHTML = '';
});

const field = (html: string) => {
  document.body.innerHTML = html;
  return document.body.firstElementChild;
};

it('leaves the keys to the board while the checkbox that ticked a card has the focus', () => {
  expect(cardShortcutBlocked(field('<input type="checkbox">'))).toBe(false);
  for (const html of ['<input>', '<input type="search">', '<textarea></textarea>'])
    expect(cardShortcutBlocked(field(html))).toBe(true);
});
