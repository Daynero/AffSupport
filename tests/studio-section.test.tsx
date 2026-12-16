// @vitest-environment jsdom
import React, { useEffect } from 'react';
import { act, cleanup, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Clapperboard } from 'lucide-react';
import { StudioSection } from '../apps/web/src/studio/StudioSection';
import { ToastProvider } from '../apps/web/src/components/toast';
import { usePublishStudioActivity, useStudioActivity } from '../apps/web/src/studio/activity';
import { projectStore } from '../apps/web/src/studio/project/store';
import type { StudioTool, StudioToolProps } from '../apps/web/src/studio/tools';
import { MemoryStudioDatabase, replaceStudioDatabase } from '../apps/web/src/studio/store/db';
import { privateCacheActor } from '../apps/web/src/team/private-cache-scope';

vi.mock('../apps/web/src/studio/media/library', () => ({
  createSpaceMedia: () => ({
    facts: () => null,
    url: () => null,
    tile: () => null,
    sprite: () => null,
    peaks: async () => null,
    hold: () => undefined,
    renew: async () => {},
    subscribe: () => () => {},
    remember: () => {},
    refresh: async () => {},
    dispose: () => {}
  })
}));

vi.mock('../apps/web/src/team/TeamContext', () => ({
  useTeam: () => ({
    teams: [{ id: 'space', storageBackend: 'r2', permissions: { process: true } }]
  })
}));

const mounts: string[] = [];

function Fake({ projectId, shown, teamId }: StudioToolProps) {
  const scope = JSON.stringify([privateCacheActor(), teamId]);
  usePublishStudioActivity(scope, 'inserts', projectId, projectId === 'busy' ? 'Exporting' : '');
  useEffect(() => {
    mounts.push(projectId);
  }, [projectId]);
  return <p data-testid={projectId}>{shown ? 'on screen' : 'out of sight'}</p>;
}

const TOOL: StudioTool = {
  id: 'fake',
  kind: 'video',
  title: 'insertsPageTitle',
  icon: Clapperboard,
  Component: Fake,
  preload: () => {},
  copy: async data => ({ ...(data as object), copied: true })
};

const routeFor = (tool: string | null, project?: string | null) =>
  tool ? `/${tool}/${project}` : '/';

function section(project: string | null, shown = true) {
  return (
    <ToastProvider>
      <StudioSection
        teamId="space"
        tools={[TOOL]}
        tool={project ? 'fake' : null}
        project={project}
        shown={shown}
        routeFor={routeFor}
      />
    </ToastProvider>
  );
}

let restore = () => {};
beforeEach(() => {
  mounts.length = 0;
  restore = replaceStudioDatabase(new MemoryStudioDatabase());
});
afterEach(() => {
  restore();
  cleanup();
});

describe('the studio keeps a project that is working', () => {
  it('keeps it mounted, out of sight, after it was closed', async () => {
    const view = render(section('busy'));
    expect((await screen.findByTestId('busy')).textContent).toBe('on screen');
    view.rerender(section(null));
    await waitFor(() => expect(screen.getByTestId('busy').textContent).toBe('out of sight'));
    expect(mounts).toEqual(['busy']);
  });

  it('lets a project that is not working go when it is closed', async () => {
    const view = render(section('idle'));
    await screen.findByTestId('idle');
    view.rerender(section(null));
    await waitFor(() => expect(screen.queryByTestId('idle')).toBeNull());
  });

  it('keeps the open project mounted when the tab is left, and tells it so', async () => {
    const view = render(section('idle'));
    await screen.findByTestId('idle');
    view.rerender(section('idle', false));
    expect(screen.getByTestId('idle').textContent).toBe('out of sight');
    expect(mounts).toEqual(['idle']);
  });
});

// ---------------------------------------------------------------- the home

const SCOPE = JSON.stringify([privateCacheActor(), 'space']);
const summary = (id: string, name: string) => ({
  id,
  tool: 'fake',
  name,
  cover: null,
  variations: 1,
  durationMs: 65_000,
  createdAt: 1,
  revision: 0,
  data: { note: name }
});

describe('the studio home', () => {
  it('has one action while there is nothing to show: to start a montage', async () => {
    render(section(null));
    expect(await screen.findByText('Your montages will be here')).toBeTruthy();
    const buttons = screen.getAllByRole('button');
    expect(buttons.map(button => button.textContent)).toEqual(['New edit']);
  });

  it('shows what a project is doing on its card, in place of the date', async () => {
    await projectStore(SCOPE).save(summary('busy', 'Busy cut'));
    await projectStore(SCOPE).save(summary('idle', 'Idle cut'));
    const busy = render(section('busy'));
    await screen.findByTestId('busy');
    busy.rerender(section(null));
    const card = (await screen.findByRole('link', { name: 'Busy cut' })).closest('li')!;
    expect(within(card).getByText('Exporting')).toBeTruthy();
    const other = screen.getByRole('link', { name: 'Idle cut' }).closest('li')!;
    expect(within(other).queryByText('Exporting')).toBeNull();
  });

  it('makes a copy named “Copy of …” with the data its tool copies, and leaves the original', async () => {
    const store = projectStore(SCOPE);
    await store.save(summary('idle', 'Idle cut'));
    const user = userEvent.setup();
    render(section(null));
    await user.click(
      await screen.findByRole('button', { name: 'Actions with the montage “Idle cut”' })
    );
    await user.click(await screen.findByRole('menuitem', { name: 'Duplicate' }));
    await waitFor(async () => expect(await store.list()).toHaveLength(2));
    const names = (await store.list()).map(project => project.name).sort();
    expect(names).toEqual(['Copy of Idle cut', 'Idle cut']);
    const copy = (await store.list()).find(project => project.name === 'Copy of Idle cut')!;
    expect((await store.open(copy.id))?.data).toEqual({ note: 'Idle cut', copied: true });
    expect((await store.open('idle'))?.data).toEqual({ note: 'Idle cut' });
  });

  it('asks before removing, keeps the project on “Cancel”, and takes it away on “Remove”', async () => {
    const store = projectStore(SCOPE);
    await store.save(summary('idle', 'Idle cut'));
    const user = userEvent.setup();
    render(section(null));
    await user.click(
      await screen.findByRole('button', { name: 'Actions with the montage “Idle cut”' })
    );
    await user.click(await screen.findByRole('menuitem', { name: 'Remove' }));
    expect(await screen.findByText('Delete the montage “Idle cut”?')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(await store.list()).toHaveLength(1);
    await user.click(
      await screen.findByRole('button', { name: 'Actions with the montage “Idle cut”' })
    );
    await user.click(await screen.findByRole('menuitem', { name: 'Remove' }));
    await user.click(await screen.findByRole('button', { name: 'Remove' }));
    await waitFor(async () => expect(await store.list()).toHaveLength(0));
    expect(await screen.findByText('Your montages will be here')).toBeTruthy();
  });
});

// ---------------------------------------------------------------- what the tab is told

describe('what a project says about its work', () => {
  it('carries the percent with the label, and lets go of both when the work ends', () => {
    const publish = (label: string, percent?: number | null) =>
      renderHook(
        (props: { label: string; percent?: number | null }) => {
          usePublishStudioActivity(SCOPE, 'inserts', 'p1', props.label, props.percent);
          return useStudioActivity('space');
        },
        { initialProps: { label, percent } }
      );
    const { result, rerender, unmount } = publish('Exporting', 12);
    expect(result.current).toMatchObject({ label: 'Exporting', percent: 12, projectId: 'p1' });
    rerender({ label: 'Exporting', percent: 13 });
    expect(result.current.percent).toBe(13);
    // Work that cannot say how far it is has a label and no percent.
    rerender({ label: 'Listening', percent: undefined });
    expect(result.current).toMatchObject({ label: 'Listening', percent: null });
    rerender({ label: '', percent: null });
    expect(result.current.label).toBe('');
    act(() => unmount());
  });
});
