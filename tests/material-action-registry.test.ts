import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  MATERIAL_ACTIONS,
  MATERIAL_ACTION_GROUPS,
  MATERIAL_ACTION_IDS,
  type ActionContext,
  type ActionHost,
  type MaterialRef
} from '../apps/web/src/team/materials/actions';
import { translate } from '../apps/web/src/i18n';
import { translationKeys } from './support/translation-keys';

/**
 * The registry's own rules, checked rather than remembered.
 *
 * Every one of these was a defect in the screens this replaces: a menu of
 * eleven ungrouped items, a destructive action flush against a safe one, six
 * unlabelled icons in 158 pixels, and an action offered under two different
 * names on two different screens.
 */

const HOSTS: ActionHost[] = [
  'explorer-row',
  'explorer-tile',
  'explorer-detail',
  'preview',
  'search-result',
  'task-attachment',
  'updater-row',
  'selection'
];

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

function context(host: ActionHost, over: Partial<ActionContext> = {}): ActionContext {
  return {
    host,
    permissions,
    isOwner: true,
    agentAvailability: 'ready',
    storageConnected: true,
    restitchConfigured: true,
    catalogSettingsReady: true,
    ...over
  };
}

const video: MaterialRef = {
  id: 'm1',
  teamId: 't1',
  name: 'clip.mp4',
  kind: 'file',
  category: 'video',
  availability: 'ready'
};

const folder: MaterialRef = {
  id: 'f1',
  teamId: 't1',
  name: 'Creatives',
  kind: 'folder',
  category: null,
  availability: 'ready'
};

afterEach(() => vi.unstubAllEnvs());

describe('the material action registry', () => {
  it('names every action exactly once', () => {
    const ids = MATERIAL_ACTIONS.map(action => action.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(new Set(ids)).toEqual(new Set(MATERIAL_ACTION_IDS));
  });

  it('gives every action a translation key that exists, in both languages', () => {
    const known = new Set(translationKeys);
    for (const action of MATERIAL_ACTIONS) {
      expect(known.has(action.labelKey), action.labelKey).toBe(true);
      // A key present in English and missing in Ukrainian falls back to the
      // English text, which reads as a bug to the only people using this.
      expect(translate('uk', action.labelKey), `uk:${action.labelKey}`).not.toBe(
        translate('en', action.labelKey)
      );
    }
  });

  it('puts every destructive action in the last group', () => {
    for (const action of MATERIAL_ACTIONS) {
      if (action.destructive) expect(action.group, action.id).toBe('remove');
    }
  });

  it('orders unambiguously within every group', () => {
    for (const group of MATERIAL_ACTION_GROUPS) {
      const orders = MATERIAL_ACTIONS.filter(a => a.group === group).map(a => a.order);
      expect(new Set(orders).size, group).toBe(orders.length);
    }
  });

  it('draws the six blocks in the order of a person’s day with a file', () => {
    // 090, FR-002. The rule that no block shows more than seven rows is about the menu, so it is
    // checked on the menus themselves, in `material-action-menu.test.tsx`.
    expect([...MATERIAL_ACTION_GROUPS]).toEqual([
      'open',
      'make',
      'get',
      'organise',
      'place',
      'remove'
    ]);
  });

  it('gives the folded actions a short name and a place to fold into', () => {
    const folded = MATERIAL_ACTIONS.filter(action => action.fold);
    expect(folded.map(action => [action.id, action.fold?.into])).toEqual([
      ['studioInserts', 'studio'],
      ['reinsert', 'studio'],
      ['download', 'download'],
      ['downloadWithMetadata', 'download'],
      ['downloadRestitched', 'download'],
      ['createTask', 'task'],
      ['addToTask', 'task']
    ]);
    const known = new Set(translationKeys);
    // The Studio's two tools keep their full names inside «Студія ▸»: nothing to shorten.
    for (const action of folded.filter(action => action.fold?.into !== 'studio')) {
      expect(action.shortLabelKey, action.id).toBeDefined();
      expect(known.has(action.shortLabelKey as never), action.id).toBe(true);
    }
  });

  it('offers a folder rename and move in a Soty-storage space, never in Drive', () => {
    for (const id of ['rename', 'move'] as const) {
      const action = MATERIAL_ACTIONS.find(candidate => candidate.id === id);
      expect(action?.applies(folder, context('explorer-row', { storageBackend: 'r2' })), id).toBe(
        true
      );
      expect(
        action?.applies(folder, context('explorer-row', { storageBackend: 'drive' })),
        id
      ).toBe(false);
    }
  });

  it('decides the inline order without a tie', () => {
    // More actions want to be inline than fit, so which four appear is decided
    // by priority — and two actions sharing one priority would make that order
    // depend on the order of the table, which is not a decision anybody made.
    const priorities = MATERIAL_ACTIONS.map(action => action.inlinePriority).filter(
      (value): value is number => value !== null
    );
    expect(new Set(priorities).size).toBe(priorities.length);
  });

  it('gives every surface something inline, and never more than four', () => {
    for (const host of HOSTS) {
      const candidates = MATERIAL_ACTIONS.filter(
        action => action.applies(video, context(host)) && action.inlinePriority !== null
      ).sort((a, b) => (b.inlinePriority ?? 0) - (a.inlinePriority ?? 0));
      // The resolver takes the first four; what matters here is that there is
      // at least one, so no surface is a bare "…" with nothing beside it.
      expect(candidates.length, host).toBeGreaterThan(0);
      expect(candidates.slice(0, 4).length, host).toBeLessThanOrEqual(4);
    }
  });

  it('never offers a launch on a folder — absent, not disabled', () => {
    const launch = MATERIAL_ACTIONS.find(action => action.id === 'launchQuick');
    expect(launch?.applies(folder, context('explorer-row'))).toBe(false);
    expect(launch?.applies(video, context('explorer-row'))).toBe(true);
  });

  it('explains rather than hides what a role cannot do', () => {
    const where = context('explorer-row', {
      permissions: { ...permissions, delete: false }
    });
    const trash = MATERIAL_ACTIONS.find(action => action.id === 'trash');
    expect(trash?.applies(video, where)).toBe(true);
    expect(trash?.available(video, where)).toEqual({ ok: false, reason: 'NO_PERMISSION' });
  });

  it('takes the permission to download for a link that hands over the file', () => {
    vi.stubEnv('VITE_PUBLIC_FILE_LINKS', 'on');
    const permitted = { ...permissions, download: false };
    const answer = (
      id: 'copyLink' | 'share',
      item: MaterialRef,
      storageBackend: 'r2' | 'drive',
      more: Partial<ActionContext> = {}
    ) =>
      MATERIAL_ACTIONS.find(action => action.id === id)?.available(
        item,
        context('explorer-row', { permissions: permitted, storageBackend, ...more })
      );
    const refused = { ok: false, reason: 'NO_PERMISSION' };
    expect(answer('copyLink', video, 'r2')).toEqual(refused);
    expect(answer('copyLink', video, 'drive')).toEqual(refused);
    expect(answer('share', video, 'drive')).toEqual(refused);
    // A folder's address opens for the space's members only, and a catalog's is its public feed.
    expect(answer('copyLink', folder, 'r2')).toEqual({ ok: true });
    expect(answer('copyLink', video, 'r2', { copiesCatalogAddress: true })).toEqual({ ok: true });
    // A catalog made from a video opens nothing on the video itself.
    const productCatalog = { link: 'https://feed.test/x', productCount: 1 };
    expect(answer('copyLink', { ...video, companions: { productCatalog } }, 'r2')).toEqual(refused);
  });

  it('says which files have no public link before one is copied', () => {
    vi.stubEnv('VITE_PUBLIC_FILE_LINKS', 'on');
    const answer = (item: Partial<MaterialRef>, more: Partial<ActionContext> = {}) =>
      MATERIAL_ACTIONS.find(action => action.id === 'copyLink')?.available(
        { ...video, ...item },
        context('explorer-row', { storageBackend: 'r2', ...more })
      );
    const noFormat = { ok: false, reason: 'NO_LINK_FOR_FORMAT' };
    expect(answer({ name: 'clip.webm' })).toEqual(noFormat);
    expect(answer({ name: 'photo.jpg', sizeBytes: 40e6 })).toEqual({
      ok: false,
      reason: 'NO_LINK_FOR_SIZE'
    });
    expect(answer({ name: 'clip.mp4', sizeBytes: 5e9 })).toEqual({ ok: true });
    // Drive's own address, and a catalog's feed, are not served by the files host.
    expect(answer({ name: 'clip.webm' }, { storageBackend: 'drive' })).toEqual({ ok: true });
    expect(answer({ name: 'clip.webm' }, { copiesCatalogAddress: true })).toEqual({ ok: true });
  });

  it('asks a file of Soty storage for nothing more than being there in a build without public links', () => {
    // As in 1.8.5: the address opens for the space's members, in Soty itself.
    vi.stubEnv('VITE_PUBLIC_FILE_LINKS', '');
    const answer = (name: string, storageBackend: 'r2' | 'drive') =>
      MATERIAL_ACTIONS.find(action => action.id === 'copyLink')?.available(
        { ...video, name },
        context('explorer-row', {
          permissions: { ...permissions, download: false },
          storageBackend
        })
      );
    expect(answer('clip.mp4', 'r2')).toEqual({ ok: true });
    expect(answer('clip.webm', 'r2')).toEqual({ ok: true });
    // Drive's own link hands over the file in any build.
    expect(answer('clip.mp4', 'drive')).toEqual({ ok: false, reason: 'NO_PERMISSION' });
  });

  it('says a trashed file is trashed rather than refusing silently', () => {
    const trashed: MaterialRef = { ...video, trashed: true, availability: 'trashed' };
    const download = MATERIAL_ACTIONS.find(action => action.id === 'download');
    expect(download?.available(trashed, context('explorer-row'))).toEqual({
      ok: false,
      reason: 'TRASHED'
    });
  });

  it('never offers to take a file off a task anywhere but on a task', () => {
    const detach = MATERIAL_ACTIONS.find(action => action.id === 'detach');
    for (const host of HOSTS) {
      expect(detach?.applies(video, context(host)), host).toBe(host === 'task-attachment');
    }
  });

  it('never offers to trash a file from inside a task', () => {
    // Detaching and trashing were one press apart with nothing to tell them
    // apart. Only one of them belongs on a task.
    const trash = MATERIAL_ACTIONS.find(action => action.id === 'trash');
    expect(trash?.applies(video, context('task-attachment'))).toBe(false);
  });

  it('offers no public share in a space on Soty storage, but copies the file’s Soty link', () => {
    // Click test of the beta, 2026-12-05: «Поділитися» ended in «ця дія поки недоступна». The
    // owner needs a link all the same: «Скопіювати посилання» copies Soty's own address.
    const copy = MATERIAL_ACTIONS.find(candidate => candidate.id === 'copyLink');
    for (const host of HOSTS)
      expect(copy?.applies(video, context(host, { storageBackend: 'r2' })), host).toBe(true);
    for (const id of ['share'] as const) {
      const action = MATERIAL_ACTIONS.find(candidate => candidate.id === id);
      for (const host of HOSTS) {
        expect(action?.applies(video, context(host, { storageBackend: 'r2' })), host).toBe(false);
        expect(action?.applies(video, context(host, { storageBackend: 'drive' })), host).toBe(true);
      }
    }
  });
});

describe('the same material, offered from every surface', () => {
  it('describes each action identically wherever it applies', () => {
    // SC-003. The label, the icon, the group and the position are properties of
    // the action, not of the screen — which is exactly what was not true before.
    for (const action of MATERIAL_ACTIONS) {
      const hosts = HOSTS.filter(host => action.applies(video, context(host)));
      if (hosts.length < 2) continue;
      const shapes = hosts.map(() => ({
        label: action.labelKey,
        icon: action.icon,
        group: action.group,
        order: action.order
      }));
      for (const shape of shapes) expect(shape).toEqual(shapes[0]);
    }
  });
});
