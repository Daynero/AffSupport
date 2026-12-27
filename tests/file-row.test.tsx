// @vitest-environment jsdom
import React from 'react';
import { cleanup, createEvent, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FileRow } from '../apps/web/src/components/FileRow';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function row(onSelected = vi.fn()) {
  render(
    <FileRow
      tone="idle"
      name="clip.mp4"
      selected={false}
      onSelected={onSelected}
      selectLabel="pick"
      actionsLabel="actions"
      actions={null}
    />
  );
  return onSelected;
}

describe('a press on a file row', () => {
  it('extends the selection with Shift, whatever text the browser has selected', () => {
    const onSelected = row();
    vi.spyOn(window, 'getSelection').mockReturnValue({ toString: () => 'clip' } as Selection);
    const name = screen.getByText('clip.mp4');
    const down = createEvent.mouseDown(name, { shiftKey: true });
    fireEvent(name, down);
    expect(down.defaultPrevented).toBe(true);
    fireEvent.click(name, { shiftKey: true });
    expect(onSelected).toHaveBeenCalledWith(true, true);
  });

  it('leaves the row alone while its text is being selected', () => {
    const onSelected = row();
    vi.spyOn(window, 'getSelection').mockReturnValue({ toString: () => 'clip' } as Selection);
    fireEvent.click(screen.getByText('clip.mp4'));
    expect(onSelected).not.toHaveBeenCalled();
  });
});
