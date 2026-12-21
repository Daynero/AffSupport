// @vitest-environment jsdom
import React from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { analytics } from '../apps/web/src/analytics/service';
import { ToastProvider } from '../apps/web/src/components/toast';
import {
  resetNotFoundNotice,
  useNotFoundNotice,
  type NotFoundKind
} from '../apps/web/src/team/notFoundNotice';

function Probe({ kind }: { kind: NotFoundKind }) {
  const notify = useNotFoundNotice();
  React.useEffect(() => notify(kind), [notify, kind]);
  return null;
}

beforeEach(() => {
  resetNotFoundNotice();
  document.documentElement.lang = 'en';
  window.localStorage.setItem('wishly-language', 'en');
});
afterEach(cleanup);

describe('useNotFoundNotice', () => {
  it('shows one warning toast with the plain text', () => {
    render(
      <ToastProvider>
        <Probe kind="folder" />
      </ToastProvider>
    );
    expect(screen.getAllByText(/not found|не знайдено/i)).toHaveLength(1);
    expect(document.querySelector('.ui-toast-region')?.innerHTML).toMatch(/warning/);
  });

  it('does not repeat for the same kind at the same address', () => {
    const view = render(
      <ToastProvider>
        <Probe kind="task" />
      </ToastProvider>
    );
    expect(screen.getAllByText(/not found|не знайдено/i)).toHaveLength(1);
    view.rerender(
      <ToastProvider>
        <Probe kind="task" />
      </ToastProvider>
    );
    cleanup();
    render(
      <ToastProvider>
        <Probe kind="task" />
      </ToastProvider>
    );
    expect(screen.queryAllByText(/not found|не знайдено/i)).toHaveLength(0);
  });

  it('shows another kind at the same address', () => {
    render(
      <ToastProvider>
        <Probe kind="task" />
        <Probe kind="account" />
      </ToastProvider>
    );
    expect(screen.getAllByText(/not found|не знайдено/i)).toHaveLength(2);
  });
});

describe('a launch that is gone', () => {
  it('says so in the same voice as the other kinds', () => {
    render(
      <ToastProvider>
        <Probe kind="launch" />
      </ToastProvider>
    );
    expect(screen.getByText(/Launch not found|Запуск не знайдено/)).toBeTruthy();
  });
});

describe('what is counted', () => {
  it('says which kind of thing was gone, and nothing else', () => {
    const track = vi.spyOn(analytics, 'track').mockImplementation(() => undefined as never);
    render(
      <ToastProvider>
        <Probe kind="studio_project" />
      </ToastProvider>
    );
    expect(track).toHaveBeenCalledWith('team_not_found', { source_kind: 'studio_project' });
    track.mockRestore();
  });
});
