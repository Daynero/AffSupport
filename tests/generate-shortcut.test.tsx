// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { Button } from '../apps/web/src/components/ui';
import { useGenerateShortcut } from '../apps/web/src/team/launches/useGenerateShortcut';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function Form({
  close,
  generate,
  greyed = false
}: {
  close: () => void;
  generate: () => void;
  greyed?: boolean;
}) {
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
        <Button onClick={generate} disabled={greyed}>
          Generate
        </Button>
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

it('holds a chord for a greyed button, and drops it when the person does anything else', () => {
  vi.useFakeTimers();
  const generate = vi.fn();
  const view = render(<Form close={vi.fn()} generate={generate} greyed />);
  const link = screen.getByRole('textbox', { name: 'Link' });
  const grey = (greyed: boolean) =>
    view.rerender(<Form close={vi.fn()} generate={generate} greyed={greyed} />);
  const settle = () => act(() => void vi.advanceTimersByTime(100));

  chord(link);
  expect(generate).not.toHaveBeenCalled();
  grey(false);
  settle();
  expect(generate).toHaveBeenCalledTimes(1);

  // Its own press greys the button: another chord does not queue a second one.
  grey(true);
  chord(link);
  grey(false);
  settle();
  expect(generate).toHaveBeenCalledTimes(1);

  // Typing makes it new again, and typing after the chord takes the chord back.
  fireEvent.input(link, { target: { value: 'a' } });
  grey(true);
  chord(link);
  fireEvent.input(link, { target: { value: 'ab' } });
  grey(false);
  settle();
  expect(generate).toHaveBeenCalledTimes(1);
}, 30_000);
