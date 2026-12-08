// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { Button } from '../apps/web/src/components/ui';
import { useGenerateShortcut } from '../apps/web/src/team/launches/useGenerateShortcut';

afterEach(cleanup);

function Form({ close, generate }: { close: () => void; generate: () => void }) {
  const slot = useGenerateShortcut<HTMLSpanElement>();
  return (
    <div role="dialog">
      <Button onClick={close}>Close</Button>
      {/* The tracking link's field takes every Enter for itself (LaunchEditor). */}
      <textarea
        aria-label="Link"
        onKeyDown={event => {
          if (event.key === 'Enter') event.preventDefault();
        }}
      />
      <span ref={slot}>
        <Button onClick={generate}>Generate</Button>
      </span>
    </div>
  );
}

const chord = (element: HTMLElement) => {
  element.focus();
  fireEvent.keyDown(element, { key: 'Enter', metaKey: true });
  fireEvent.keyUp(element, { key: 'Enter', metaKey: true });
};

it('generates from a focused «Close» without pressing it, and from the link field', () => {
  const close = vi.fn();
  const generate = vi.fn();
  render(<Form close={close} generate={generate} />);

  chord(screen.getByRole('button', { name: 'Close' }));
  expect(close).not.toHaveBeenCalled();
  expect(generate).toHaveBeenCalledTimes(1);

  chord(screen.getByRole('textbox', { name: 'Link' }));
  expect(generate).toHaveBeenCalledTimes(2);

  // A plain Enter stays the focused button's own.
  const button = screen.getByRole('button', { name: 'Close' });
  button.focus();
  fireEvent.keyDown(button, { key: 'Enter' });
  fireEvent.keyUp(button, { key: 'Enter' });
  expect(close).toHaveBeenCalledTimes(1);
  expect(generate).toHaveBeenCalledTimes(2);
  // The first render of the inventory takes seconds on a loaded machine.
}, 30_000);
