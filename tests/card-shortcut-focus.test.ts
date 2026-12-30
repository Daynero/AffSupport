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

it('leaves the keys to the board while a montage is exported out of sight', () => {
  const opened = '<div role="dialog" aria-modal="true"></div>';
  document.body.innerHTML = opened;
  expect(cardShortcutBlocked(document.body)).toBe(true);
  document.body.innerHTML = opened.replace('<div', '<div hidden');
  expect(cardShortcutBlocked(document.body)).toBe(false);
  document.body.innerHTML = `<div hidden>${opened}</div>`;
  expect(cardShortcutBlocked(document.body)).toBe(false);
});
