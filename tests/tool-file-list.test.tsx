// @vitest-environment jsdom
import React from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { growFrom, leaveCopy, morphIntake, moveFromPlaces, rememberPlaces } = vi.hoisted(() => ({
  growFrom: vi.fn(),
  morphIntake: vi.fn(),
  leaveCopy: vi.fn(),
  moveFromPlaces: vi.fn(),
  rememberPlaces: vi.fn()
}));
vi.mock('../apps/web/src/lib/auto-crossfade', () => ({ leaveCopy }));
vi.mock('../apps/web/src/lib/layout-move', () => ({ moveFromPlaces, rememberPlaces }));
vi.mock('../apps/web/src/tools/page-drop-motion', () => ({ growFrom, morphIntake }));

import { FileList } from '../apps/web/src/tools/FileList';

const page = (ids: string[]) => (
  <main>
    <section className="add-files-section" />
    <section className="settings-panel" />
    <FileList label="Files">
      {ids.map(id => (
        <article key={id} className="file-row" data-testid={id} />
      ))}
    </FileList>
  </main>
);

describe('the files of a free tool', () => {
  beforeEach(() => {
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 10, 9, 9));
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.clearAllMocks();
  });

  it('lets a removed file fade where it stood and moves the rest', () => {
    const view = render(page(['a', 'b', 'c']));
    const gone = screen.getByTestId('b');
    view.rerender(page(['a', 'c']));
    expect(leaveCopy.mock.calls).toEqual([[gone, 'is-leaving']]);
    expect(rememberPlaces).toHaveBeenCalledTimes(1);
    expect(moveFromPlaces).toHaveBeenLastCalledWith(view.container.querySelector('main'));
  });

  it('touches nothing while the same files only report progress', () => {
    const view = render(page(['a', 'b']));
    view.rerender(page(['a', 'b']));
    expect(rememberPlaces).not.toHaveBeenCalled();
    expect(leaveCopy).not.toHaveBeenCalled();
  });

  it('turns the card of an empty page into the line over a list, and back', () => {
    const view = render(page([]));
    const intake = view.container.querySelector('.add-files-section');
    const panel = view.container.querySelector('.settings-panel');
    view.rerender(page(['a']));
    expect(leaveCopy.mock.calls).toEqual([[intake, 'is-leaving']]);
    expect(morphIntake).toHaveBeenCalledTimes(1);
    expect(growFrom).toHaveBeenLastCalledWith(panel, expect.objectContaining({ top: 10 }));
    // The panel grows out of its old box; the list's own things only slide.
    expect(rememberPlaces.mock.calls[0]![1]).not.toContain('.settings-panel');
    view.rerender(page(['a', 'b']));
    expect(morphIntake).toHaveBeenCalledTimes(1);
    view.rerender(page([]));
    expect(morphIntake).toHaveBeenCalledTimes(2);
  });
});
