// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import React, { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const agent = vi.hoisted(() => ({
  connection: 'connected',
  capabilities: ['stitcher', 'landing', 'landing-preview'] as string[]
}));
vi.mock('../apps/web/src/AgentContext', async original => ({
  ...(await original<object>()),
  useAgentStatus: () => agent
}));

const ready = vi.hoisted(() => vi.fn());
vi.mock('../apps/web/src/analytics/readiness', () => ({ trackToolReady: ready }));

import { ToolDeck } from '../apps/web/src/tools/ToolDeck';
import { ToolActiveContext, useToolActive } from '../apps/web/src/tools/tool-active';
import { Modal } from '../apps/web/src/components/Modal';
import { Modal as UiModal } from '../apps/web/src/components/ui/Overlay';
import { useToolReadiness } from '../apps/web/src/lib/use-tool-readiness';
import { navigateTo, registerRoutePreparer } from '../apps/web/src/lib/navigation';

function Probe({ id }: { id: string }) {
  const [count, setCount] = useState(0);
  return (
    <main>
      <button onClick={() => setCount(count + 1)}>{`${id}:${count}`}</button>
      <i data-testid={`active-${id}`}>{String(useToolActive())}</i>
    </main>
  );
}
const deck = (path: string) => <ToolDeck path={path} render={tool => <Probe id={tool.id} />} />;
const pane = (path: string) => document.querySelector<HTMLElement>(`[data-pane="${path}"]`);

beforeEach(() => {
  agent.capabilities = ['stitcher', 'landing', 'landing-preview'];
  window.history.replaceState(null, '', '/compressor');
});
afterEach(cleanup);

describe('the free tools deck', () => {
  it('keeps a tool as it was left, hidden and out of reach', () => {
    const view = render(deck('/compressor'));
    fireEvent.click(screen.getByText('compressor:0'));
    view.rerender(deck('/stitcher'));
    expect(pane('/compressor')!.hidden).toBe(true);
    expect(pane('/compressor')!.hasAttribute('inert')).toBe(true);
    expect(screen.getByTestId('active-compressor').textContent).toBe('false');
    expect(pane('/stitcher')!.hidden).toBe(false);
    view.rerender(deck('/compressor'));
    expect(screen.getByText('compressor:1')).toBeTruthy();
    expect(screen.getByTestId('active-compressor').textContent).toBe('true');
  });

  it('brings a page back as it was: nothing on it plays its arrival again', async () => {
    const frames = () =>
      act(async () => {
        for (let frame = 0; frame < 3; frame += 1)
          await new Promise(resolve => requestAnimationFrame(resolve));
      });
    const still = (path: string) => pane(path)!.hasAttribute('data-still');
    const view = render(deck('/compressor'));
    expect(still('/compressor')).toBe(true);
    await frames();
    expect(still('/compressor')).toBe(false);
    view.rerender(deck('/stitcher'));
    await frames();
    view.rerender(deck('/compressor'));
    expect(still('/compressor')).toBe(true);
    await frames();
    expect(still('/compressor')).toBe(false);
  });

  it('mounts a tool only once it is opened', () => {
    render(deck('/compressor'));
    expect(document.querySelectorAll('.tool-pane')).toHaveLength(1);
  });

  it('marks the chosen tab and leaves out a tool the app cannot serve', () => {
    agent.capabilities = ['stitcher'];
    render(deck('/stitcher'));
    const links = [...document.querySelectorAll<HTMLAnchorElement>('.tool-tabs a')];
    expect(links.map(link => link.pathname)).toEqual([
      '/compressor',
      '/stitcher',
      '/transcription'
    ]);
    expect(document.querySelector('[aria-current="page"]')).toBe(links[1]);
  });

  it('moves along the strip with the arrow keys and stops at its ends', async () => {
    render(deck('/compressor'));
    const [first, second] = [...document.querySelectorAll<HTMLAnchorElement>('.tool-tabs a')];
    first!.focus();
    fireEvent.keyDown(first!, { key: 'ArrowLeft' });
    expect(document.activeElement).toBe(first);
    await act(async () => void fireEvent.keyDown(first!, { key: 'ArrowRight' }));
    expect(document.activeElement).toBe(second);
    expect(window.location.pathname).toBe('/stitcher');
  });

  it('takes the dialog of a tool off the window with it, and gives the page its scroll back', () => {
    const withDialogs = (path: string) => (
      <ToolDeck
        path={path}
        render={tool =>
          tool.path === '/compressor' ? (
            <main>
              <Modal labelledBy="one" onClose={() => {}}>
                first
              </Modal>
              <UiModal onClose={() => {}} title="second">
                body
              </UiModal>
            </main>
          ) : (
            <main />
          )
        }
      />
    );
    const view = render(withDialogs('/compressor'));
    expect(document.querySelectorAll('[aria-modal="true"]')).toHaveLength(2);
    expect(document.body.style.overflow).toBe('hidden');
    view.rerender(withDialogs('/stitcher'));
    expect(document.querySelectorAll('[aria-modal="true"]')).toHaveLength(0);
    expect(document.body.style.overflow).not.toBe('hidden');
    view.rerender(withDialogs('/compressor'));
    expect(document.querySelectorAll('[aria-modal="true"]')).toHaveLength(2);
  });

  it('draws the tool that leaves until its move ends', async () => {
    const done: Array<() => void> = [];
    HTMLElement.prototype.animate = vi.fn(() => ({
      cancel: () => {},
      finished: new Promise<void>(resolve => done.push(resolve))
    })) as never;
    try {
      const view = render(deck('/compressor'));
      view.rerender(deck('/stitcher'));
      expect(pane('/compressor')!.hidden).toBe(false);
      expect(pane('/compressor')!.hasAttribute('inert')).toBe(true);
      await act(async () => done.forEach(resolve => resolve()));
      expect(pane('/compressor')!.hidden).toBe(true);
      expect(pane('/stitcher')!.hidden).toBe(false);
    } finally {
      delete (HTMLElement.prototype as { animate?: unknown }).animate;
    }
  });

  it('reports a tool ready once for each time it is on screen, and never from behind a tab', () => {
    ready.mockReset();
    let report: ReturnType<typeof useToolReadiness>;
    function Tool() {
      report = useToolReadiness('stitcher', true);
      return null;
    }
    const at = (active: boolean) => (
      <ToolActiveContext.Provider value={active}>
        <Tool />
      </ToolActiveContext.Provider>
    );
    const view = render(at(true));
    act(() => report('success'));
    act(() => report('success'));
    expect(ready).toHaveBeenCalledTimes(1);
    view.rerender(at(false));
    act(() => report('success'));
    expect(ready).toHaveBeenCalledTimes(1);
    view.rerender(at(true));
    expect(ready).toHaveBeenCalledTimes(2);
  });

  it('stays when the current tab is pressed while another one loads', async () => {
    let arrive = () => {};
    const off = registerRoutePreparer(() => new Promise<void>(resolve => (arrive = resolve)));
    navigateTo('/stitcher');
    navigateTo('/compressor');
    await act(async () => arrive());
    expect(window.location.pathname).toBe('/compressor');
    if (typeof off === 'function') off();
  });
});
