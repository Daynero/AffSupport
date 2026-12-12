// @vitest-environment jsdom
import React, { useRef } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  ASSISTANT_EDGE,
  ASSISTANT_POSITION_KEY,
  clampAssistantPosition,
  readAssistantPosition,
  useAssistantPosition
} from '../apps/web/src/team/assistant/useAssistantPosition';

/**
 * Owner, 2026-12-05: the assistant's corner button covered the accounts table's last columns —
 * «треба щоб не перекривав або можна було посунути, типу затримати — він хапається і тягається».
 */

function Corner({ onOpen }: { onOpen: () => void }) {
  const button = useRef<HTMLButtonElement>(null);
  const place = useAssistantPosition(button);
  return (
    <div
      data-testid="dock"
      data-placed={place.position ? 'true' : undefined}
      data-dragging={place.dragging ? 'true' : undefined}
      onPointerDownCapture={place.onPointerDownCapture}
      style={
        place.position
          ? ({
              '--assistant-right': `${place.position.right}px`,
              '--assistant-bottom': `${place.position.bottom}px`
            } as React.CSSProperties)
          : undefined
      }
    >
      <button
        ref={button}
        type="button"
        onClick={() => {
          if (!place.dragged.current) onOpen();
        }}
      >
        Assistant
      </button>
    </div>
  );
}

const VIEW = { width: 1440, height: 800 };

beforeEach(() => {
  localStorage.clear();
  Object.assign(window, { innerWidth: VIEW.width, innerHeight: VIEW.height });
  // The button sits in the default corner: 24px from the right and bottom, 120 × 40.
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    left: VIEW.width - 24 - 120,
    right: VIEW.width - 24,
    top: VIEW.height - 24 - 40,
    bottom: VIEW.height - 24,
    width: 120,
    height: 40,
    x: VIEW.width - 144,
    y: VIEW.height - 64,
    toJSON: () => ({})
  } as DOMRect);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const pointer = (type: string, x: number, y: number) =>
  new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX: x, clientY: y });

it('pressed, held and pulled, it follows the pointer and stays where it is let go', () => {
  const open = vi.fn();
  render(<Corner onOpen={open} />);
  const button = screen.getByRole('button', { name: 'Assistant' });
  fireEvent(button, pointer('pointerdown', 1350, 760));
  act(() => {
    window.dispatchEvent(pointer('pointermove', 1300, 700));
  });
  expect(screen.getByTestId('dock').getAttribute('data-dragging')).toBe('true');
  act(() => {
    window.dispatchEvent(pointer('pointermove', 900, 300));
    window.dispatchEvent(pointer('pointerup', 900, 300));
  });
  // 450 px left and 460 px up from where it stood.
  expect(readAssistantPosition()).toEqual({ right: 474, bottom: 484 });
  const dock = screen.getByTestId('dock');
  expect(dock.getAttribute('data-placed')).toBe('true');
  expect(dock.getAttribute('data-dragging')).toBeNull();
  expect(dock.style.getPropertyValue('--assistant-right')).toBe('474px');
  // The press that carried it was not a click.
  fireEvent.click(button);
  expect(open).not.toHaveBeenCalled();
});

it('a press that does not travel is still a click, and moves nothing', async () => {
  const open = vi.fn();
  render(<Corner onOpen={open} />);
  const button = screen.getByRole('button', { name: 'Assistant' });
  fireEvent(button, pointer('pointerdown', 1350, 760));
  act(() => {
    window.dispatchEvent(pointer('pointermove', 1353, 758));
    window.dispatchEvent(pointer('pointerup', 1353, 758));
  });
  fireEvent.click(button);
  expect(open).toHaveBeenCalledTimes(1);
  expect(localStorage.getItem(ASSISTANT_POSITION_KEY)).toBeNull();
  expect(screen.getByTestId('dock').getAttribute('data-placed')).toBeNull();
});

it('comes back where it was put, on the next page', () => {
  localStorage.setItem(ASSISTANT_POSITION_KEY, JSON.stringify({ right: 300, bottom: 200 }));
  render(<Corner onOpen={vi.fn()} />);
  expect(screen.getByTestId('dock').style.getPropertyValue('--assistant-bottom')).toBe('200px');
});

it('never leaves the window, however far it is pulled or however small the window gets', () => {
  const size = { width: 120, height: 40 };
  expect(clampAssistantPosition({ right: -500, bottom: 5000 }, size, VIEW)).toEqual({
    right: ASSISTANT_EDGE,
    bottom: VIEW.height - size.height - ASSISTANT_EDGE
  });
  expect(
    clampAssistantPosition({ right: 1200, bottom: 600 }, size, { width: 800, height: 500 })
  ).toEqual({ right: 800 - 120 - ASSISTANT_EDGE, bottom: 500 - 40 - ASSISTANT_EDGE });
  localStorage.setItem(ASSISTANT_POSITION_KEY, '{"right":"far"}');
  expect(readAssistantPosition()).toBeNull();
});
