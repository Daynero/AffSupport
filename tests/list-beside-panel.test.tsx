// @vitest-environment jsdom
import React, { useState } from 'react';
import { createPortal } from 'react-dom';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ListBesidePanel } from '../apps/web/src/team/workspace/ListBesidePanel';

/** A board with the side panel beside it: the arrows, the mark on the open card, the way out. */

beforeEach(() => {
  window.localStorage.clear();
  // jsdom lays nothing out; the panel asks whether it is on the screen.
  vi.spyOn(Element.prototype, 'getClientRects').mockReturnValue([{}] as unknown as DOMRectList);
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const IDS = ['a', 'b', 'c'];

function Board({ first = 'b', close = vi.fn() }: { first?: string; close?: () => void }) {
  const [open, setOpen] = useState<string | null>(first);
  return (
    <ListBesidePanel
      section="test"
      item="data-row-id"
      tile={null}
      usual={480}
      panel={
        open
          ? {
              id: open,
              label: 'Details',
              title: `Head ${open}`,
              onClose: () => {
                close();
                setOpen(null);
              },
              content: <input aria-label="Name" />
            }
          : null
      }
      onStep={setOpen}
    >
      {IDS.map(id => (
        <article key={id} data-row-id={id} tabIndex={0}>
          Row {id}
        </article>
      ))}
      {createPortal(<button>Menu item</button>, document.body)}
    </ListBesidePanel>
  );
}

const row = (id: string) => screen.getByText(`Row ${id}`);

it('goes through the rows with the arrows, and stands still at the ends', () => {
  render(<Board />);
  fireEvent.keyDown(row('b'), { key: 'ArrowDown' });
  expect(screen.getByText('Head c')).toBeTruthy();
  expect(document.activeElement).toBe(row('c'));
  fireEvent.keyDown(row('c'), { key: 'ArrowDown' });
  expect(screen.getByText('Head c')).toBeTruthy();
  fireEvent.keyDown(row('c'), { key: 'ArrowUp' });
  expect(screen.getByText('Head b')).toBeTruthy();
});

it('leaves the arrows of a field to the field, and those pressed sideways in a list of rows', () => {
  render(<Board />);
  fireEvent.keyDown(screen.getByLabelText('Name'), { key: 'ArrowDown' });
  fireEvent.keyDown(row('b'), { key: 'ArrowRight' });
  expect(screen.getByText('Head b')).toBeTruthy();
});

it('marks the open row alone', () => {
  render(<Board />);
  expect(row('b').getAttribute('aria-current')).toBe('true');
  fireEvent.keyDown(row('b'), { key: 'ArrowUp' });
  expect(IDS.filter(id => row(id).hasAttribute('aria-current'))).toEqual(['a']);
});

it('closes on Escape, gives the focus back to the row and takes the mark off', () => {
  const close = vi.fn();
  render(<Board close={close} />);
  fireEvent.keyDown(document.body, { key: 'Escape' });
  expect(close).toHaveBeenCalledOnce();
  expect(screen.queryByRole('complementary')).toBeNull();
  expect(document.activeElement).toBe(row('b'));
  expect(row('b').hasAttribute('aria-current')).toBe(false);
});

it('leaves the arrows of a menu or a question over the board to it', () => {
  render(<Board />);
  fireEvent.keyDown(screen.getByText('Menu item'), { key: 'ArrowDown' });
  expect(screen.getByText('Head b')).toBeTruthy();
});
