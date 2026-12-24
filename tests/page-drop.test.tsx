// @vitest-environment jsdom
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DropZone } from '../apps/web/src/components/DropZone';
import { DROP_KINDS, sortDroppedPaths, type DropTool } from '../apps/web/src/tools/drop-kinds';
import { ToolActiveContext } from '../apps/web/src/tools/tool-active';
import { useI18n } from '../apps/web/src/i18n';

const add = vi.fn();
const skipped = vi.fn();

interface Held {
  name: string;
  type?: string;
  folder?: boolean;
}
function transfer(held: Held[], types = ['Files']) {
  const files = held.map(({ name, type = '' }) => new File(['x'], name, { type }));
  return {
    types,
    files,
    items: held.map(({ name, type = '', folder = false }) => ({
      kind: 'file',
      type,
      webkitGetAsEntry: () => ({ name, isDirectory: folder })
    })),
    getData: () => '',
    dropEffect: 'none'
  };
}
const VIDEO = { name: 'a.mp4', type: 'video/mp4' };
const PDF = { name: 'b.pdf', type: 'application/pdf' };

function Zone({
  tool = 'compressor',
  disabled = false,
  raw
}: {
  tool?: DropTool;
  disabled?: boolean;
  raw?: (data: DataTransfer) => void;
}) {
  const { t } = useI18n();
  return (
    <main>
      <DropZone
        tool={tool}
        disabled={disabled}
        importing={false}
        chooseFiles={() => {}}
        addDroppedFiles={add}
        onDropData={raw}
        onSkipped={skipped}
        t={t}
      />
      <p data-testid="far">elsewhere</p>
      <div
        data-testid="own"
        onDragOver={e => e.preventDefault()}
        onDrop={e => e.preventDefault()}
      />
    </main>
  );
}
const effect = () => document.querySelector('.page-drop')!;
const on = () => effect().classList.contains('is-on');
const at = (id: string) => document.querySelector(`[data-testid="${id}"]`)!;

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  add.mockReset();
  skipped.mockReset();
});

describe('files dropped anywhere on a tool', () => {
  it('shows the effect over any part of the page and hands the files over', () => {
    render(<Zone />);
    expect(on()).toBe(false);
    fireEvent.dragEnter(at('far'), { dataTransfer: transfer([VIDEO, VIDEO]) });
    expect(on()).toBe(true);
    expect(effect().querySelector('.page-drop-count')!.textContent).toContain('2');
    fireEvent.drop(at('far'), { dataTransfer: transfer([VIDEO]) });
    expect(on()).toBe(false);
    expect(add.mock.calls[0]![0].map((file: File) => file.name)).toEqual(['a.mp4']);
  });

  it('takes one drop once when it lands on the zone itself', () => {
    render(<Zone />);
    fireEvent.drop(document.querySelector('.drop-zone')!, { dataTransfer: transfer([VIDEO]) });
    expect(add).toHaveBeenCalledTimes(1);
  });

  it('leaves without a flicker: moving between children keeps it, the last leave ends it', () => {
    render(<Zone />);
    const dataTransfer = transfer([VIDEO]);
    fireEvent.dragEnter(at('far'), { dataTransfer });
    fireEvent.dragEnter(at('own'), { dataTransfer });
    fireEvent.dragLeave(at('far'), { dataTransfer });
    expect(on()).toBe(true);
    fireEvent.dragLeave(at('own'), { dataTransfer });
    expect(on()).toBe(false);
  });

  it('refuses only when every type is known and none fits', () => {
    render(<Zone />);
    fireEvent.dragEnter(at('far'), { dataTransfer: transfer([PDF]) });
    expect(effect().classList.contains('is-refused')).toBe(true);
    fireEvent.dragLeave(at('far'), { dataTransfer: transfer([PDF]) });
    fireEvent.dragEnter(at('far'), { dataTransfer: transfer([PDF, { name: 'x.mts' }]) });
    expect(effect().classList.contains('is-refused')).toBe(false);
  });

  it.each(['stitcher', 'compressor'] as const)(
    '%s: a picture held over it is for the start or the end, not a mistake',
    tool => {
      const picture = transfer([{ name: 'end.png', type: 'image/png' }]);
      const { container } = render(<Zone tool={tool} />);
      const panel = container.querySelector('main')!.appendChild(document.createElement('div'));
      panel.innerHTML = '<div class="image-drop-wrapper"></div>';
      fireEvent.dragEnter(at('far'), { dataTransfer: picture });
      fireEvent.dragOver(at('far'), { dataTransfer: picture });
      expect(on()).toBe(false);
      // Let go past the «+»: nothing is taken, and the page says where the picture goes.
      fireEvent.drop(at('far'), { dataTransfer: picture });
      expect(add).not.toHaveBeenCalled();
      expect(effect().classList.contains('is-refused')).toBe(true);
      expect(effect().textContent).toContain('+');
      act(() => vi.advanceTimersByTime(3000));

      // With the settings closed there is no «+» to let it go on.
      panel.setAttribute('inert', '');
      fireEvent.dragEnter(at('far'), { dataTransfer: picture });
      expect(on()).toBe(true);
      expect(effect().classList.contains('is-refused')).toBe(true);
      panel.remove();
    }
  );

  it('says why nothing was taken, then goes; tells how many were left out', () => {
    render(<Zone />);
    fireEvent.drop(at('far'), { dataTransfer: transfer([PDF]) });
    expect(add).not.toHaveBeenCalled();
    expect(on() && effect().classList.contains('is-refused')).toBe(true);
    act(() => void vi.advanceTimersByTime(2300));
    expect(on()).toBe(false);
    fireEvent.drop(at('far'), { dataTransfer: transfer([VIDEO, PDF]) });
    expect(add.mock.calls[0]![0]).toHaveLength(1);
    expect(skipped.mock.calls[0]![0]).toContain('1');
  });

  it('stays hidden after Escape until the files leave the window', () => {
    render(<Zone />);
    const dataTransfer = transfer([VIDEO]);
    fireEvent.dragEnter(at('far'), { dataTransfer });
    fireEvent.keyDown(window, { key: 'Escape' });
    fireEvent.dragOver(at('far'), { dataTransfer });
    expect(on()).toBe(false);
    fireEvent.dragLeave(at('far'), { dataTransfer });
    fireEvent.dragEnter(at('far'), { dataTransfer });
    expect(on()).toBe(true);
  });

  it('ends by itself when the browser loses the drag', () => {
    render(<Zone />);
    const dataTransfer = transfer([VIDEO]);
    fireEvent.dragEnter(at('far'), { dataTransfer });
    fireEvent.dragOver(at('far'), { dataTransfer });
    act(() => void vi.advanceTimersByTime(800));
    expect(on()).toBe(false);
  });

  it('ignores a drag that began in the page, and text', () => {
    render(<Zone />);
    fireEvent.dragStart(at('far'));
    fireEvent.dragEnter(at('far'), { dataTransfer: transfer([VIDEO]) });
    expect(on()).toBe(false);
    fireEvent.dragEnd(at('far'));
    fireEvent.dragEnter(at('far'), { dataTransfer: transfer([], ['text/plain']) });
    expect(on()).toBe(false);
  });

  it('gives way to a place of its own inside the page', () => {
    render(<Zone />);
    const dataTransfer = transfer([VIDEO]);
    fireEvent.dragEnter(at('far'), { dataTransfer });
    fireEvent.dragOver(at('own'), { dataTransfer });
    expect(on()).toBe(false);
    fireEvent.drop(at('own'), { dataTransfer });
    expect(add).not.toHaveBeenCalled();
  });

  it('with a dialog open, takes nothing and keeps the browser from opening the file', () => {
    render(
      <>
        <Zone />
        <div role="dialog" aria-modal="true" data-testid="dialog" />
      </>
    );
    const dataTransfer = transfer([VIDEO]);
    fireEvent.dragEnter(at('far'), { dataTransfer });
    expect(on()).toBe(false);
    expect(fireEvent.drop(at('dialog'), { dataTransfer })).toBe(false);
    expect(add).not.toHaveBeenCalled();
  });

  it('takes files for the zone of the top dialog, and not for one under another dialog', () => {
    const { rerender } = render(
      <div role="dialog" aria-modal="true">
        <Zone />
      </div>
    );
    const dataTransfer = transfer([VIDEO]);
    fireEvent.dragEnter(at('far'), { dataTransfer });
    expect(on()).toBe(true);
    fireEvent.drop(at('far'), { dataTransfer });
    expect(add).toHaveBeenCalledTimes(1);
    rerender(
      <>
        <div role="dialog" aria-modal="true">
          <Zone />
        </div>
        <div role="dialog" aria-modal="true" data-testid="dialog" />
      </>
    );
    fireEvent.drop(at('dialog'), { dataTransfer });
    expect(add).toHaveBeenCalledTimes(1);
  });

  it('gives the drop to the dialog when the page under it holds a zone as well', () => {
    render(
      <>
        <Zone />
        <div role="dialog" aria-modal="true">
          <Zone />
        </div>
      </>
    );
    const [under, over] = [...document.querySelectorAll('.page-drop')];
    const dataTransfer = transfer([VIDEO]);
    fireEvent.dragEnter(at('far'), { dataTransfer });
    fireEvent.dragOver(at('far'), { dataTransfer });
    expect(under!.classList.contains('is-on')).toBe(false);
    expect(over!.classList.contains('is-on')).toBe(true);
    fireEvent.drop(at('far'), { dataTransfer });
    expect(add).toHaveBeenCalledTimes(1);
  });

  it('is silent in a disabled tool and in a tab that is not on screen', () => {
    const view = render(<Zone disabled />);
    fireEvent.drop(at('far'), { dataTransfer: transfer([VIDEO]) });
    view.rerender(
      <ToolActiveContext.Provider value={false}>
        <Zone />
      </ToolActiveContext.Provider>
    );
    fireEvent.drop(at('far'), { dataTransfer: transfer([VIDEO]) });
    expect(add).not.toHaveBeenCalled();
  });

  it('takes a folder where a folder is a landing, and only there', () => {
    const raw = vi.fn();
    const folder = [{ name: 'promo', folder: true }];
    const view = render(<Zone tool="landing" raw={raw} />);
    fireEvent.drop(at('far'), { dataTransfer: transfer(folder) });
    expect(raw).toHaveBeenCalledTimes(1);
    view.unmount();
    render(<Zone />);
    fireEvent.drop(at('far'), { dataTransfer: transfer(folder) });
    expect(add).not.toHaveBeenCalled();
  });

  it('knows a folder by the drop, not by the dot in its name; the previewer takes no archive', () => {
    const none = new Set<string>();
    const paths = ['/Users/a/mysite.com', '/Users/a/pack.zip'];
    const kinds = DROP_KINDS;
    expect(sortDroppedPaths(kinds.landing, paths, none).paths).toEqual(['/Users/a/pack.zip']);
    expect(sortDroppedPaths(kinds.landing, paths, new Set(['mysite.com'])).skipped).toBe(0);
    expect(sortDroppedPaths(kinds.landingPreview, paths, new Set(['mysite.com'])).paths).toEqual([
      '/Users/a/mysite.com'
    ]);
    expect(
      sortDroppedPaths(kinds.landing, ['C:\\sites\\offer.v2'], new Set(['offer.v2'])).paths
    ).toHaveLength(1);
  });
});
