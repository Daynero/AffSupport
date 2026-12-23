// @vitest-environment jsdom
import React from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { leaveCopy, moveFromPlaces, rememberPlaces } = vi.hoisted(() => ({
  leaveCopy: vi.fn(),
  moveFromPlaces: vi.fn(),
  rememberPlaces: vi.fn()
}));
vi.mock('../apps/web/src/lib/auto-crossfade', () => ({ leaveCopy }));
vi.mock('../apps/web/src/lib/layout-move', () => ({ moveFromPlaces, rememberPlaces }));

import { FileList } from '../apps/web/src/tools/FileList';

const page = (ids: string[]) => (
  <main>
    <div className="drop-zone" />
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

  it('dissolves the wide-open zone when the first file arrives', () => {
    const view = render(page([]));
    view.rerender(page(['a']));
    expect(leaveCopy.mock.calls).toEqual([
      [view.container.querySelector('.drop-zone'), 'is-leaving']
    ]);
  });
});
