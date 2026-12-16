// @vitest-environment jsdom
import React, { useEffect } from 'react';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Clapperboard } from 'lucide-react';
import { StudioSection } from '../apps/web/src/studio/StudioSection';
import { usePublishStudioActivity } from '../apps/web/src/studio/activity';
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
  preload: () => {}
};

const routeFor = (tool: string | null, project?: string | null) =>
  tool ? `/${tool}/${project}` : '/';

function section(project: string | null, shown = true) {
  return (
    <StudioSection
      teamId="space"
      tools={[TOOL]}
      tool={project ? 'fake' : null}
      project={project}
      shown={shown}
      routeFor={routeFor}
    />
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
