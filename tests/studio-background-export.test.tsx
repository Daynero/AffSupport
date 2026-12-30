// @vitest-environment jsdom
import React from 'react';
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { InsertsExport, type InsertsExportProps } from '../apps/web/src/inserts/InsertsExport';

/*
 * Leaving a montage while it is exporting (owner, 2026-12-21): the export goes on in the
 * Studio, and the person is told once, on the leaving, that it does.
 */

const state = vi.hoisted(() => ({
  running: null as null | { percent: number | null },
  waiting: [] as { key: string; variation: number; stitching: boolean }[],
  pushed: [] as { tone: string; text: string }[]
}));

vi.mock('../apps/web/src/inserts/useMovieExport', () => ({
  useMovieExport: () => ({ running: state.running, waiting: state.waiting, results: [] })
}));
vi.mock('../apps/web/src/studio/export/ExportPopover', () => ({ ExportPopover: () => null }));
vi.mock('../apps/web/src/components/toast', () => ({
  useToasts: () => ({ push: (toast: { tone: string; text: string }) => state.pushed.push(toast) })
}));

const base = {
  teamId: 'space',
  scope: 'scope',
  project: { id: 'p', tool: 'inserts' },
  montage: { docs: [], index: 0 },
  media: {},
  outside: {
    media: { subscribe: () => () => undefined },
    waits: () => null,
    pending: () => [],
    lost: () => false,
    bringing: () => null
  },
  doing: '',
  disabled: false
} as unknown as InsertsExportProps;

const view = (shown: boolean) => <InsertsExport {...base} shown={shown} />;

afterEach(() => {
  cleanup();
  state.running = null;
  state.waiting = [];
  state.pushed = [];
});

describe('leaving a montage that is exporting', () => {
  it('tells once that it goes on in the background', () => {
    state.running = { percent: 30 };
    const screen = render(view(true));
    expect(state.pushed).toEqual([]);
    screen.rerender(view(false));
    expect(state.pushed).toHaveLength(1);
    expect(state.pushed[0]?.tone).toBe('info');
    screen.rerender(view(false));
    expect(state.pushed).toHaveLength(1);
  });

  it('counts a variation that only waits for its turn', () => {
    state.waiting = [{ key: 'w1', variation: 1, stitching: false }];
    const screen = render(view(true));
    screen.rerender(view(false));
    expect(state.pushed).toHaveLength(1);
  });

  it('has the browser ask before the page itself is closed, and only while it works', () => {
    const leaving = () => {
      const event = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect(leaving()).toBe(false);
    state.running = { percent: 30 };
    const screen = render(view(true));
    expect(leaving()).toBe(true);
    state.running = null;
    screen.rerender(view(true));
    expect(leaving()).toBe(false);
  });

  it('says nothing when nothing is being made', () => {
    const screen = render(view(true));
    screen.rerender(view(false));
    expect(state.pushed).toEqual([]);
  });
});
