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
    <button onClick={() => onOpen({ id: 'p1', name: 'p1', pages: [] })}>open</button>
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

import { ToastProvider } from '../apps/web/src/components/toast';
import LandingEditorPage from '../apps/web/src/landing-editor/LandingEditorPage';

afterEach(cleanup);

/** The Studio's part: it gives the editor the id the address has. */
function InStudio() {
  const [project, setProject] = React.useState<string | null>(null);
  return (
    <LandingEditorPage teamId="space-1" project={project} onOpen={setProject} onLeave={() => {}} />
  );
}

describe('a failure in the landing editor', () => {
  it('is shown by the toasts of the space the editor is in', async () => {
    const { container } = render(
      <ToastProvider>
        <InStudio />
      </ToastProvider>
    );
    fireEvent.click(screen.getByText('open'));
    fireEvent.click(await screen.findByText('fail'));
    expect(await screen.findByText('Said aloud')).toBeTruthy();
    // The space brings the page's `<main>`; a second one inside it would be one too many.
    expect(container.querySelector('main')).toBeNull();
  });
});
