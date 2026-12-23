// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LANDING_EDITOR_CAPABILITY } from '@video-compressor/shared';

vi.mock('../apps/web/src/AgentContext', () => ({
  useAgent: () => ({
    connection: 'connected',
    connectedOnce: true,
    capabilities: [LANDING_EDITOR_CAPABILITY],
    releaseBlocked: false
  })
}));
vi.mock('../apps/web/src/landing-editor/StartScreen', () => ({
  StartScreen: ({ onOpen }: { onOpen: (view: unknown) => void }) => (
    <button onClick={() => onOpen({ id: 'p1' })}>open</button>
  )
}));
vi.mock('../apps/web/src/landing-editor/LandingEditor', async () => {
  const { useToasts } = await import('../apps/web/src/components/toast');
  return {
    LandingEditor: () => {
      const { push } = useToasts();
      return <button onClick={() => push({ tone: 'error', text: 'Said aloud' })}>fail</button>;
    }
  };
});

import LandingEditorPage from '../apps/web/src/landing-editor/LandingEditorPage';

afterEach(cleanup);

describe('a failure in the landing editor', () => {
  it('is shown to the person', async () => {
    render(<LandingEditorPage />);
    fireEvent.click(screen.getByText('open'));
    fireEvent.click(await screen.findByText('fail'));
    expect(await screen.findByText('Said aloud')).toBeTruthy();
  });
});
