// @vitest-environment jsdom
import React, { useRef, useState } from 'react';
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  SIDE_PANEL_WIDTH,
  useSidePanelWidth
} from '../apps/web/src/components/ui/useSidePanelWidth';
import { SidePanel, useInsideSidePanel } from '../apps/web/src/components/ui/SidePanel';
import { sidePanelBounds, sidePanelKey } from '../apps/web/src/components/ui/useSidePanelWidth';
import { panelWidthForColumns, tileFit, tilesIn } from '../apps/web/src/lib/tile-fit';

/**
 * The panel beside a list: its edge, its width that stays with the person, the way out with
 * Escape, and the sum that keeps the files' size while the row gets shorter.
 */

beforeEach(() => {
  window.localStorage.clear();
  // jsdom lays nothing out; the panel asks whether it is on the screen.
  vi.spyOn(Element.prototype, 'getClientRects').mockReturnValue([{}] as unknown as DOMRectList);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function Inside() {
  return <span>{useInsideSidePanel() ? 'inside' : 'outside'}</span>;
}

function Harness({
  onClose = () => {},
  children
}: {
  onClose?: () => void;
  children?: React.ReactNode;
}) {
  const [open, setOpen] = useState(true);
  const row = useRef<HTMLButtonElement>(null);
  const size = useSidePanelWidth({ section: 'test', owner: 'anna', hostWidth: 1200, reserve: 400 });
  return (
    <>
      <button ref={row}>Row</button>
      {open && (
        <SidePanel
          label="Details"
          title="Video"
          closeLabel="Close"
          widthLabel="Panel width"
          size={size}
          returnFocus={() => row.current}
          onClose={() => {
            setOpen(false);
            onClose();
          }}
        >
          <Inside />
          <input aria-label="Name" />
          {children}
        </SidePanel>
      )}
    </>
  );
}

const edge = () => screen.getByRole('separator', { name: 'Panel width' });
const width = () => screen.getByRole('complementary').style.getPropertyValue('--side-panel-width');

describe('SidePanel', () => {
  it('is a landmark that tells its content where it is', () => {
    render(<Harness />);
    expect(screen.getByRole('complementary', { name: 'Details' })).toBeTruthy();
    expect(screen.getByText('inside')).toBeTruthy();
  });

  it('closes on Escape and gives the focus back to the row', () => {
    const closed = vi.fn();
    render(<Harness onClose={closed} />);
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(closed).toHaveBeenCalledOnce();
    expect(screen.queryByRole('complementary')).toBeNull();
    expect(document.activeElement).toBe(screen.getByText('Row'));
  });

  it('closes from its own field, unless the field takes the Escape', () => {
    const closed = vi.fn();
    render(
      <Harness onClose={closed}>
        <input aria-label="Search" onKeyDown={event => event.preventDefault()} />
      </Harness>
    );
    fireEvent.keyDown(screen.getByLabelText('Search'), { key: 'Escape' });
    expect(closed).not.toHaveBeenCalled();
    fireEvent.keyDown(screen.getByLabelText('Name'), { key: 'Escape' });
    expect(closed).toHaveBeenCalledOnce();
  });

  it("leaves the Escape of a field beside it and a nearer window's Escape alone", () => {
    const closed = vi.fn();
    render(
      <>
        <input aria-label="Elsewhere" />
        <Harness onClose={closed}>
          <div role="menu" />
        </Harness>
      </>
    );
    fireEvent.keyDown(screen.getByLabelText('Elsewhere'), { key: 'Escape' });
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(closed).not.toHaveBeenCalled();
  });

  it('is wider with the left arrow, stays so for the person, and returns on a double click', () => {
    render(<Harness />);
    expect(width()).toBe(`${SIDE_PANEL_WIDTH.initial}px`);
    fireEvent.keyDown(edge(), { key: 'ArrowLeft' });
    const wider = SIDE_PANEL_WIDTH.initial + 16;
    expect(width()).toBe(`${wider}px`);
    expect(window.localStorage.getItem(sidePanelKey('anna', 'test'))).toBe(String(wider));
    cleanup();
    render(<Harness />);
    expect(width()).toBe(`${wider}px`);
    fireEvent.doubleClick(edge());
    expect(width()).toBe(`${SIDE_PANEL_WIDTH.initial}px`);
    expect(window.localStorage.getItem(sidePanelKey('anna', 'test'))).toBeNull();
  });
});

describe('the width', () => {
  it('never takes what the list keeps', () => {
    expect(sidePanelBounds(1200, 400)).toEqual({ min: 320, max: 760 });
    expect(sidePanelBounds(900, 400)).toEqual({ min: 320, max: 500 });
    expect(sidePanelBounds(500, 400)).toEqual({ min: 320, max: 320 });
  });

  it('shows less of a wide choice in a narrow window and keeps the choice', () => {
    const { result, rerender } = renderHook(
      ({ host }) =>
        useSidePanelWidth({ section: 's', owner: 'anna', hostWidth: host, reserve: 400 }),
      { initialProps: { host: 1400 } }
    );
    act(() => result.current.onChangeEnd(700));
    rerender({ host: 900 });
    expect(result.current.width).toBe(500);
    rerender({ host: 1400 });
    expect(result.current.width).toBe(700);
  });

  it('is each account’s and each section’s own', () => {
    const { result, rerender } = renderHook(
      (at: { owner: string; section: string }) =>
        useSidePanelWidth({ ...at, hostWidth: 1400, reserve: 400 }),
      { initialProps: { owner: 'anna', section: 'files' } }
    );
    act(() => result.current.onChangeEnd(600));
    rerender({ owner: 'anna', section: 'tasks' });
    expect(result.current.width).toBe(SIDE_PANEL_WIDTH.initial);
    rerender({ owner: 'borys', section: 'files' });
    expect(result.current.width).toBe(SIDE_PANEL_WIDTH.initial);
    rerender({ owner: 'anna', section: 'files' });
    expect(result.current.width).toBe(600);
  });
});

describe('the tiles beside the panel', () => {
  it('leaves whole columns of the size the files had', () => {
    const full = 1018;
    const { size, count } = tileFit(full, 184, 12);
    expect(count).toBe(5);
    const panel = panelWidthForColumns({
      full,
      tile: size,
      tileGap: 12,
      panelGap: 16,
      initial: 400,
      min: 320,
      max: 760
    });
    const row = full - 16 - panel;
    expect(tilesIn(row, size, 12)).toBe(3);
    expect(row - (3 * size + 2 * 12)).toBeLessThan(1);
  });

  it('takes the common width when no whole column fits the bounds', () => {
    expect(
      panelWidthForColumns({
        full: 700,
        tile: 340,
        tileGap: 12,
        panelGap: 16,
        initial: 400,
        min: 350,
        max: 380
      })
    ).toBe(380);
  });
});
