// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TeamTaskLabel } from '@video-compressor/shared';
import { teamApi } from '../apps/web/src/api/team';
import { ToastProvider } from '../apps/web/src/components/toast';
import { SelectionTags } from '../apps/web/src/team/labels/SelectionTags';
import { MaterialTags } from '../apps/web/src/team/labels/MaterialTags';
import { MaterialTagChips } from '../apps/web/src/team/labels/MaterialTagChips';
import {
  resetMaterialTagStore,
  setMaterialTags
} from '../apps/web/src/team/labels/materialTagStore';
import { MATERIAL_ACTION_BY_ID, type ActionContext } from '../apps/web/src/team/materials/actions';
import { readRememberedSort } from '../apps/web/src/team/explorer/sort';

/**
 * Feature 081: material tags where the colour dot was — read as chips wherever a file is
 * shown, put on from the same place by whoever may edit, and over a whole selection.
 */

const TEAM = 'team-1';

const tag = (id: string, name: string, color: TeamTaskLabel['color']): TeamTaskLabel => ({
  id,
  teamId: TEAM,
  scope: 'material',
  name,
  color,
  taskCount: 0,
  createdAt: '2026-12-11T00:00:00Z',
  updatedAt: '2026-12-11T00:00:00Z'
});

const DICTIONARY = [
  tag('t1', 'Alpha', 'red'),
  tag('t2', 'Beta', 'blue'),
  tag('t3', 'Gamma', 'teal')
];

beforeEach(() => {
  vi.spyOn(teamApi, 'listTaskLabels').mockResolvedValue(DICTIONARY);
});

afterEach(() => {
  cleanup();
  resetMaterialTagStore();
  localStorage.clear();
  vi.restoreAllMocks();
});

describe('reading tags', () => {
  it('names the row’s ids from the dictionary and folds what is past two', async () => {
    const links = vi.spyOn(teamApi, 'listMaterialLabelLinks');
    render(<MaterialTagChips teamId={TEAM} materialId="m1" labels={['t3', 't1', 't2', 'gone']} />);
    expect(await screen.findByText('Alpha')).toBeTruthy();
    expect(screen.getByText('Beta')).toBeTruthy();
    expect(screen.queryByText('Gamma')).toBeNull();
    expect(screen.getByText('+1').getAttribute('title')).toBe('Gamma');
    expect(links).not.toHaveBeenCalled();
  });

  it('reads the links, in one go, for files whose rows did not say', async () => {
    const links = vi
      .spyOn(teamApi, 'listMaterialLabelLinks')
      .mockResolvedValue(new Map([['m2', ['t2']]]));
    render(
      <>
        <MaterialTagChips teamId={TEAM} materialId="m1" />
        <MaterialTagChips teamId={TEAM} materialId="m2" />
      </>
    );
    expect(await screen.findByText('Beta')).toBeTruthy();
    expect(links).toHaveBeenCalledExactlyOnceWith(TEAM, ['m1', 'm2']);
  });
});

describe('putting tags on where they are shown', () => {
  const material = { id: 'm1', name: 'clip.mp4' };

  it('is no control for a reader, and draws nothing for an untagged file', async () => {
    render(<MaterialTags teamId={TEAM} material={material} labels={['t1']} />);
    expect(await screen.findByText('Alpha')).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
    cleanup();
    const view = render(<MaterialTags teamId={TEAM} material={material} labels={[]} />);
    expect(view.container.textContent).toBe('');
  });

  it('paints the tag at the press, without selecting the row under it', async () => {
    const set = vi
      .spyOn(teamApi, 'setMaterialLabels')
      .mockResolvedValue({ materials: [{ id: 'm1', labels: ['t1'] }], skipped: [] });
    const press = vi.fn();
    render(
      <ToastProvider>
        <div onClick={press}>
          <MaterialTags teamId={TEAM} material={material} labels={[]} canEdit />
        </div>
      </ToastProvider>
    );
    fireEvent.click(screen.getByRole('button', { name: 'Tags: clip.mp4' }));
    fireEvent.click(await screen.findByRole('option', { name: /Alpha/ }));
    expect(await screen.findByRole('button', { name: 'Tags: clip.mp4 — Alpha' })).toBeTruthy();
    expect(set).toHaveBeenCalledExactlyOnceWith({
      teamId: TEAM,
      materialIds: ['m1'],
      add: ['t1'],
      remove: []
    });
    expect(press).not.toHaveBeenCalled();
  });

  it('goes back when the server refuses', async () => {
    vi.spyOn(teamApi, 'setMaterialLabels').mockRejectedValue(new Error('no'));
    render(<MaterialTags teamId={TEAM} material={material} labels={['t1']} canEdit />);
    await screen.findByText('Alpha');
    await expect(
      setMaterialTags(TEAM, [{ id: 'm1', labels: ['t1'] }], { remove: ['t1'] })
    ).rejects.toThrow('no');
    expect(await screen.findByText('Alpha')).toBeTruthy();
  });
});

describe('a selection', () => {
  it('marks what only some carry and puts it on all of them', async () => {
    const set = vi.spyOn(teamApi, 'setMaterialLabels').mockResolvedValue({
      materials: [
        { id: 'm1', labels: ['t1'] },
        { id: 'm2', labels: ['t1'] }
      ],
      skipped: []
    });
    render(
      <SelectionTags
        teamId={TEAM}
        targets={[
          { id: 'm1', labels: ['t1'] },
          { id: 'm2', labels: [] }
        ]}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Tags' }));
    const some = await screen.findByRole('option', { name: /Alpha/ });
    expect(within(some).getByRole('img', { name: 'On some of them' })).toBeTruthy();
    expect(some.getAttribute('aria-selected')).toBe('false');
    fireEvent.click(some);
    await waitFor(() => expect(some.getAttribute('aria-selected')).toBe('true'));
    expect(set).toHaveBeenCalledExactlyOnceWith({
      teamId: TEAM,
      materialIds: ['m1', 'm2'],
      add: ['t1'],
      remove: []
    });
  });

  it('writes a large selection in the server’s batches', async () => {
    const set = vi
      .spyOn(teamApi, 'setMaterialLabels')
      .mockResolvedValue({ materials: [], skipped: [] });
    const targets = Array.from({ length: 1201 }, (_, index) => ({ id: `m${index}`, labels: [] }));
    await setMaterialTags(TEAM, targets, { add: ['t1'] });
    expect(set.mock.calls.map(([input]) => input.materialIds.length)).toEqual([500, 500, 201]);
  });
});

describe('what replaced the colour mark', () => {
  const context = (edit: boolean): ActionContext =>
    ({ host: 'explorer-row', permissions: { edit }, isOwner: false }) as ActionContext;
  const folder = { id: 'f', teamId: TEAM, name: 'F', kind: 'folder' } as never;

  it('offers «Tags» on folders too, to whoever may edit — not only the owner', () => {
    const action = MATERIAL_ACTION_BY_ID.get('tags')!;
    expect(action.applies(folder, context(true))).toBe(true);
    expect(action.available(folder, context(true)).ok).toBe(true);
    expect(action.available(folder, context(false)).ok).toBe(false);
  });

  it('falls back to names where the remembered sort was by colour', () => {
    localStorage.setItem(
      'soty.team.explorer.sort',
      JSON.stringify({ key: 'tag', direction: 'desc', foldersSeparate: true })
    );
    expect(readRememberedSort().key).toBe('name');
  });
});
