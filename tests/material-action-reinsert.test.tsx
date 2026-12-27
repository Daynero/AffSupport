// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React, { type ReactNode } from 'react';
import type { MenuItem } from '../apps/web/src/components/ui/index';
import { materialMenuEntries } from '../apps/web/src/team/materials/MaterialActionMenu';
import {
  resolveMaterialActions,
  type ActionHandlers
} from '../apps/web/src/team/materials/useMaterialActionList';
import type {
  ActionContext,
  ActionHost,
  MaterialRef
} from '../apps/web/src/team/materials/actions';

/**
 * «Replace inserts» in the Explorer (088): a finished video opened in the Studio as a project of
 * its own. It is offered where the Studio tab is, for one video, and its handler leaves the
 * video for the Studio and goes there.
 */

const nav = vi.hoisted(() => ({ navigateTo: vi.fn() }));
vi.mock('../apps/web/src/lib/navigation', async importOriginal => ({
  ...(await importOriginal<object>()),
  navigateTo: nav.navigateTo
}));
vi.mock('../apps/web/src/i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }));
vi.mock('../apps/web/src/components/toast', () => ({ useToasts: () => ({ push: vi.fn() }) }));
vi.mock('../apps/web/src/team/catalog/useMaterialActions', () => ({
  useMaterialActions: () => ({ busy: false }),
  analyticsOutcome: () => 'failure',
  retryableError: () => false,
  reportFileAttemptError: vi.fn()
}));
vi.mock('../apps/web/src/team/catalog/FolderPicker', () => ({ FolderPicker: () => null }));
vi.mock('../apps/web/src/team/materials/MaterialNote', () => ({ MaterialNoteDialog: () => null }));
vi.mock('../apps/web/src/components/ui/index', () => ({
  Modal: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  ErrorState: () => null,
  LoadingState: () => null,
  Checkbox: () => null,
  FormField: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  FileTrigger: () => null,
  Input: () => null,
  Button: () => null
}));

import { useMaterialActionHost } from '../apps/web/src/team/materials/MaterialActionHost';
import { parseTeamRoute } from '../apps/web/src/team/routes';

const permissions = {
  view: true,
  download: true,
  upload: true,
  edit: true,
  delete: true,
  process: true,
  manage_members: true,
  manage_metadata: true
};

const context = (host: ActionHost, over: Partial<ActionContext> = {}): ActionContext => ({
  host,
  permissions,
  isOwner: true,
  agentAvailability: 'ready',
  storageBackend: 'r2',
  storageConnected: true,
  restitchConfigured: true,
  catalogSettingsReady: true,
  ...over
});

const video: MaterialRef = {
  id: 'm1',
  teamId: 't1',
  name: 'clip.mp4',
  kind: 'file',
  category: 'video',
  availability: 'ready'
};

const handlers: ActionHandlers = { reinsert: () => undefined };
const idsOf = (material: MaterialRef, ctx: ActionContext, given: ActionHandlers = handlers) =>
  resolveMaterialActions(material, ctx, given).groups.flatMap(group =>
    group.actions.map(entry => entry.action.id)
  );

describe('«Replace inserts» in the registry', () => {
  it('is offered for a ready video in a Soty-storage space, to a person who may process', () => {
    for (const host of [
      'explorer-row',
      'explorer-tile',
      'explorer-detail',
      'task-attachment'
    ] as const)
      expect(idsOf(video, context(host)), host).toContain('reinsert');
  });

  it('is not offered for an image, a folder or a draft', () => {
    expect(idsOf({ ...video, category: 'image' }, context('explorer-row'))).not.toContain(
      'reinsert'
    );
    expect(
      idsOf({ ...video, kind: 'folder', category: null }, context('explorer-row'))
    ).not.toContain('reinsert');
    expect(idsOf({ ...video, draft: true }, context('explorer-row'))).not.toContain('reinsert');
  });

  it('is not offered in a Drive space', () => {
    expect(idsOf(video, context('explorer-row', { storageBackend: 'drive' }))).not.toContain(
      'reinsert'
    );
  });

  it('is not offered without the right to process, nor over a selection of several', () => {
    const noProcess = context('explorer-row', { permissions: { ...permissions, process: false } });
    expect(idsOf(video, noProcess)).not.toContain('reinsert');
    expect(idsOf(video, context('selection', { selectionSize: 3 }))).not.toContain('reinsert');
  });

  it('stands in the Studio submenu of the video, under its full name', () => {
    const list = resolveMaterialActions(video, context('explorer-row'), {
      ...handlers,
      studioInserts: () => undefined
    });
    const entries = materialMenuEntries(
      list,
      key => key,
      () => undefined
    );
    const row = entries.find(
      (entry): entry is MenuItem =>
        typeof entry === 'object' && 'id' in entry && entry.id === 'fold:studio'
    );
    const inside = (row?.submenu ?? []).filter(
      (entry): entry is MenuItem => typeof entry === 'object' && 'id' in entry
    );
    // The mocked dictionary here answers with keys; the full names are the two actions' own.
    expect(row?.label).toBe('studioTitle');
    expect(inside.map(item => item.label)).toEqual(['insertsPageTitle', 'materialActionReinsert']);
  });

  it('is there but locked while the Soty app is away', () => {
    const away = context('explorer-row', { agentAvailability: 'disconnected' });
    const entry = resolveMaterialActions(video, away, handlers)
      .groups.flatMap(group => group.actions)
      .find(item => item.action.id === 'reinsert');
    expect(entry?.availability.ok).toBe(false);
  });
});

describe('its handler in the action host', () => {
  beforeEach(() => {
    nav.navigateTo.mockReset();
    sessionStorage.clear();
  });
  afterEach(cleanup);

  function Harness() {
    const host = useMaterialActionHost({
      teamId: 'team-1',
      storageKind: null,
      material: { ...video, teamId: 'team-1' },
      permissions: permissions as never,
      browseClient: {} as never,
      onChanged: () => undefined
    });
    return <button onClick={host.handlers.reinsert}>go</button>;
  }

  it('exists, leaves the video for the Studio and opens its tool with the key', async () => {
    render(<Harness />);
    fireEvent.click(screen.getByText('go'));
    // The Studio's piece of code is asked for on the press: the Explorer opens without it.
    await waitFor(() => expect(nav.navigateTo).toHaveBeenCalledTimes(1));
    const route = parseTeamRoute(nav.navigateTo.mock.calls[0]![0] as string);
    expect(route).toMatchObject({
      kind: 'space',
      spaceId: 'team-1',
      section: 'studio',
      query: { studioTool: 'reinsert' }
    });
    const key = (route as { query: { studioSeed?: string } }).query.studioSeed;
    expect(key).toBeTruthy();
    expect(JSON.parse(sessionStorage.getItem(`soty.studio-seed.${key}`) ?? 'null')).toMatchObject({
      teamId: 'team-1',
      tool: 'reinsert',
      video: { id: 'm1', name: 'clip.mp4' }
    });
  });
});
