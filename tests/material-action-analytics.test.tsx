// @vitest-environment jsdom
import React from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { analytics } from '../apps/web/src/analytics/service';
import { analyticsEventNames, sanitizeAnalyticsProperties } from '../apps/web/src/analytics/events';
import { translate, type TranslationKey } from '../apps/web/src/i18n';
import {
  MATERIAL_ACTION_SURFACES,
  MATERIAL_ACTION_WORDS,
  SELECTION_BUCKETS,
  selectionBucket,
  surfaceOfHost,
  trackMaterialAction
} from '../apps/web/src/team/materials/materialActionAnalytics';
import { materialMenuEntries } from '../apps/web/src/team/materials/MaterialActionMenu';
import { MaterialInlineActions } from '../apps/web/src/team/materials/MaterialInlineActions';
import {
  MATERIAL_ACTIONS,
  type ActionContext,
  type ActionHost,
  type MaterialRef
} from '../apps/web/src/team/materials/actions';
import {
  resolveMaterialActions,
  type ActionHandlers
} from '../apps/web/src/team/materials/useMaterialActionList';

/*
 * 090 (FR-017–FR-019): one `team_material_action` per choice, four closed words and no text, in
 * keys the database guard already admits.
 */

const track = vi.fn();
beforeEach(() => {
  localStorage.setItem('language', 'uk');
  track.mockReset();
  vi.spyOn(analytics, 'track').mockImplementation(track as never);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const t = (key: TranslationKey) => translate('uk', key);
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
  storageConnected: true,
  restitchConfigured: true,
  catalogSettingsReady: true,
  storageBackend: 'r2',
  ...over
});
const video: MaterialRef = {
  id: 'v',
  teamId: 't1',
  availability: 'ready',
  name: 'Holiday secret.mp4',
  kind: 'file',
  category: 'video'
};
const ran = vi.fn();
const handlers = (): ActionHandlers =>
  Object.fromEntries(
    MATERIAL_ACTIONS.map(action => [action.id, () => ran(action.id)])
  ) as ActionHandlers;
const rowOf = (entries: ReturnType<typeof materialMenuEntries>, id: string) =>
  entries.find(entry => typeof entry === 'object' && 'id' in entry && entry.id === id) as {
    onSelect?: () => void;
  };

it('declares the event in the client contract', () => {
  expect(analyticsEventNames as readonly string[]).toContain('team_material_action');
});

describe('the words', () => {
  it('every action, surface and bucket survives the sanitizer untouched', () => {
    for (const action of MATERIAL_ACTION_WORDS)
      for (const surface of MATERIAL_ACTION_SURFACES)
        for (const bucket of SELECTION_BUCKETS) {
          const properties = {
            action_identifier: action,
            screen_identifier: surface,
            input_method: bucket,
            source_kind: 'r2',
            outcome: 'blocked'
          };
          expect(sanitizeAnalyticsProperties(properties, 'team_material_action')).toEqual(
            properties
          );
        }
  });

  it('keeps every word inside what the database guard accepts for these keys', () => {
    // The guard (analytics_properties_are_safe_v2): a value of at most 128 characters, with no
    // slash or backslash and nothing that smells of a credential.
    const words = [...MATERIAL_ACTION_WORDS, ...MATERIAL_ACTION_SURFACES, ...SELECTION_BUCKETS];
    for (const word of words) {
      expect(word.length).toBeLessThanOrEqual(128);
      expect(word).not.toMatch(/[/\\]/u);
      expect(word).not.toMatch(/(bearer|oauth|token=|authorization)/iu);
    }
  });

  it('puts a selection in its bucket', () => {
    expect([0, 1, 2, 5, 6, 20, 21, 4000].map(selectionBucket)).toEqual([
      '1',
      '1',
      '2_5',
      '2_5',
      '6_20',
      '6_20',
      '21_plus',
      '21_plus'
    ]);
  });

  it('sends nothing for a word outside its set, and never a file name', () => {
    trackMaterialAction({ action: 'Holiday secret.mp4', surface: 'row_menu' });
    trackMaterialAction({ action: 'rename', surface: 'somewhere' });
    trackMaterialAction({ action: '/Users/me/clip.mov', surface: 'row_menu' });
    expect(track).not.toHaveBeenCalled();
    expect(
      sanitizeAnalyticsProperties(
        { action_identifier: 'Holiday secret.mp4' },
        'team_material_action'
      )
    ).toEqual({});
  });

  it('says R2 or Drive from what the surface knows, and says nothing when nothing is known', () => {
    trackMaterialAction({ action: 'rename', surface: 'row_menu', storage: 'r2' });
    trackMaterialAction({ action: 'rename', surface: 'row_menu', teamId: 'unknown-space' });
    trackMaterialAction({ action: 'rename', surface: 'row_menu' });
    expect(track.mock.calls.map(call => call[1].source_kind)).toEqual(['r2', 'drive', undefined]);
  });

  it('never throws when analytics does', () => {
    track.mockImplementation(() => {
      throw new Error('queue is gone');
    });
    expect(() => trackMaterialAction({ action: 'rename', surface: 'row_menu' })).not.toThrow();
  });
});

describe("choosing from a material's own list", () => {
  it('sends one event with the words, then runs the action, from the row menu', () => {
    ran.mockReset();
    const list = resolveMaterialActions(video, context('explorer-row'), handlers());
    rowOf(
      materialMenuEntries(list, t, () => undefined),
      'rename'
    ).onSelect?.();
    expect(track).toHaveBeenCalledTimes(1);
    expect(track).toHaveBeenCalledWith('team_material_action', {
      action_identifier: 'rename',
      screen_identifier: 'row_menu',
      input_method: '1',
      source_kind: 'r2'
    });
    expect(ran).toHaveBeenCalledTimes(1);
    expect(ran).toHaveBeenCalledWith('rename');
  });

  it('tells the right-click copy of the menu from the «…» one', () => {
    const list = resolveMaterialActions(video, context('explorer-tile'), handlers());
    rowOf(
      materialMenuEntries(list, t, () => undefined, 'context'),
      'rename'
    ).onSelect?.();
    expect(track.mock.calls[0]![1].screen_identifier).toBe('context_menu');
  });

  it('names the surface by the host everywhere else', () => {
    const surfaces: Array<[ActionHost, string]> = [
      ['explorer-detail', 'detail_pane'],
      ['preview', 'preview'],
      ['search-result', 'search_result'],
      ['task-attachment', 'task_attachment'],
      ['updater-row', 'updater_row']
    ];
    for (const [host, surface] of surfaces) {
      track.mockReset();
      const list = resolveMaterialActions(video, context(host), handlers());
      rowOf(
        materialMenuEntries(list, t, () => undefined),
        'rename'
      ).onSelect?.();
      expect(track.mock.calls.map(call => call[1].screen_identifier)).toEqual([surface]);
    }
    expect(surfaceOfHost(undefined, 'menu')).toBeNull();
  });

  it('sends from an inline icon, once per press, and runs the action once', async () => {
    ran.mockReset();
    const list = resolveMaterialActions(video, context('explorer-row'), handlers());
    const first = list.inline[0]!;
    render(<MaterialInlineActions list={list} name={video.name} />);
    await userEvent.click(screen.getByRole('button', { name: t(first.action.labelKey) }));
    expect(track).toHaveBeenCalledTimes(1);
    expect(track).toHaveBeenCalledWith('team_material_action', {
      action_identifier: first.action.id,
      screen_identifier: 'inline',
      input_method: '1',
      source_kind: 'r2'
    });
    expect(ran).toHaveBeenCalledTimes(1);
  });

  it('marks a press that only opened the explanation of a lock, and does not run the action', () => {
    ran.mockReset();
    const explain = vi.fn();
    const list = resolveMaterialActions(
      video,
      context('explorer-row', { agentAvailability: 'disconnected' }),
      handlers()
    );
    const process = rowOf(materialMenuEntries(list, t, explain), 'process');
    process.onSelect?.();
    expect(explain).toHaveBeenCalledTimes(1);
    expect(ran).not.toHaveBeenCalled();
    expect(track).toHaveBeenCalledTimes(1);
    expect(track.mock.calls[0]![1]).toMatchObject({
      action_identifier: 'process',
      outcome: 'blocked'
    });
  });

  it('carries no name, path or id of the material in anything it sends', () => {
    const list = resolveMaterialActions(video, context('explorer-row'), handlers());
    for (const entry of materialMenuEntries(list, t, () => undefined))
      if (typeof entry === 'object' && 'onSelect' in entry) entry.onSelect?.();
    const sent = JSON.stringify(track.mock.calls);
    expect(sent).not.toMatch(/Holiday|secret|\.mp4/iu);
    expect(sent).not.toContain('"v"');
    expect(sent).not.toContain('t1');
  });
});
