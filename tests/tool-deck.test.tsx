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

import { ToolDeck } from '../apps/web/src/tools/ToolDeck';
import { useToolActive } from '../apps/web/src/tools/tool-active';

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
});
