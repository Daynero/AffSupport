// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import type { MenuEntry, MenuItem } from '../apps/web/src/components/ui/index';
import { translate, type TranslationKey } from '../apps/web/src/i18n';
import { materialMenuEntries } from '../apps/web/src/team/materials/MaterialActionMenu';
import {
  MATERIAL_ACTIONS,
  type ActionContext,
  type ActionHost,
  type MaterialRef
} from '../apps/web/src/team/materials/actions';
import {
  resolveMaterialActions,
  withActionAfter,
  type ActionHandlers
} from '../apps/web/src/team/materials/useMaterialActionList';

/**
 * The menu a person sees (090, FR-002 / FR-003 / FR-004 / FR-006): blocks told apart by a
 * line, the downloads and the task ways folded into one row each, a folder that can be
 * renamed and moved in a Soty-storage space, and keys only where the keyboard listens.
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
    storageBackend: 'r2',
    ...over
  };
}

const base = { teamId: 't1', availability: 'ready' as const };
const video: MaterialRef = { ...base, id: 'v', name: 'clip.mp4', kind: 'file', category: 'video' };
const image: MaterialRef = { ...base, id: 'i', name: 'pic.png', kind: 'file', category: 'image' };
const landing: MaterialRef = {
  ...base,
  id: 'l',
  name: 'page.zip',
  kind: 'file',
  category: 'landing'
};
const text: MaterialRef = {
  ...base,
  id: 'x',
  name: 'clip.txt',
  kind: 'file',
  category: 'transcript'
};
const other: MaterialRef = { ...base, id: 'o', name: 'brief.pdf', kind: 'file', category: 'other' };
const folder: MaterialRef = { ...base, id: 'f', name: 'Creatives', kind: 'folder', category: null };
// The most a video can carry: a transcript beside it and a lineage behind it.
const withText: MaterialRef = {
  ...video,
  hasLineage: true,
  companions: { transcript: { ready: true } }
};

const MATERIALS: Array<[string, MaterialRef]> = [
  ['video', withText],
  ['image', image],
  ['landing', landing],
  ['text', text],
  ['other file', other],
  ['folder', folder],
  ['video with an open link', { ...withText, closableLinks: 1 }],
  ['folder with open links', { ...folder, closableLinks: 24 }]
];

const handlers = (omit: readonly string[] = []): ActionHandlers =>
  Object.fromEntries(
    MATERIAL_ACTIONS.filter(action => !omit.includes(action.id)).map(action => [
      action.id,
      () => undefined
    ])
  ) as ActionHandlers;

/** What the explorer's own row hands the registry: no details card, no edit-the-data, no lineage. */
const EXPLORER_OMITS = ['detail', 'editMetadata', 'copyText', 'provenance', 'restore', 'detach'];

const t = (key: TranslationKey) => translate('uk', key);

function menuOf(
  material: MaterialRef,
  host: ActionHost,
  over: Partial<ActionContext> = {},
  omit: readonly string[] = []
) {
  const list = resolveMaterialActions(material, context(host, over), handlers(omit));
  return materialMenuEntries(list, t, () => undefined);
}

/** The menu the explorer's row really draws. */
const explorerMenu = (material: MaterialRef, host: ActionHost = 'explorer-row') =>
  menuOf(material, host, {}, EXPLORER_OMITS);

const isItem = (entry: MenuEntry): entry is MenuItem => typeof entry === 'object' && 'id' in entry;

/** The blocks of a menu, each as its rows' labels, split on the lines between them. */
function blocks(entries: MenuEntry[]): MenuItem[][] {
  const result: MenuItem[][] = [[]];
  for (const entry of entries) {
    if (entry === 'separator') result.push([]);
    else if (isItem(entry)) result[result.length - 1]?.push(entry);
  }
  return result.filter(block => block.length > 0);
}

const labelsOf = (entries: MenuEntry[]) =>
  blocks(entries).map(block => block.map(item => String(item.label)));

describe('the menu of one material', () => {
  it('has no group headings: only rows and the lines between blocks', () => {
    for (const [, material] of MATERIALS)
      for (const host of HOSTS)
        for (const entry of menuOf(material, host)) {
          expect(entry === 'separator' || isItem(entry)).toBe(true);
        }
  });

  it('never shows more than seven rows in one block, for any material, host or storage', () => {
    for (const [name, material] of MATERIALS)
      for (const host of HOSTS)
        for (const storageBackend of ['r2', 'drive'] as const)
          for (const row of blocks(menuOf(material, host, { storageBackend }))) {
            expect(row.length, `${name} · ${host} · ${storageBackend}`).toBeLessThanOrEqual(7);
          }
  });

  it('never draws one icon for two rows of the same menu', () => {
    const glyphs = (items: MenuItem[]) => items.map(item => (item.icon as { type: unknown }).type);
    for (const [name, material] of MATERIALS)
      for (const host of HOSTS)
        for (const storageBackend of ['r2', 'drive'] as const) {
          const rows = blocks(menuOf(material, host, { storageBackend })).flat();
          const where = `${name} · ${host} · ${storageBackend}`;
          expect(new Set(glyphs(rows)).size, where).toBe(rows.length);
          // A submenu is a menu of its own: its rows are told apart from each other.
          for (const row of rows) {
            const inside = (row.submenu ?? []).filter(isItem);
            expect(new Set(glyphs(inside)).size, `${where} · ${row.id}`).toBe(inside.length);
          }
        }
  });

  it('draws a video in the explorer in the order of FR-002', () => {
    expect(labelsOf(explorerMenu(video))).toEqual([
      ['Відкрити', 'Швидкий запуск', 'Детальний запуск', 'Студія'],
      ['Зробити текст', 'Обробити'],
      ['Скачати', 'Копіювати посилання'],
      ['Перейменувати', 'Перемістити…', 'Теги', 'Примітка', 'До завдання'],
      ['Копіювати', 'Вирізати'],
      ['Видалити']
    ]);
  });

  it('draws an image without the video-only rows', () => {
    const rows = labelsOf(explorerMenu(image));
    expect(rows[0]).toEqual(['Відкрити', 'Швидкий запуск', 'Детальний запуск']);
    expect(rows[1]).toEqual(['Скачати', 'Копіювати посилання']);
    expect(rows.flat()).not.toContain('Зробити текст');
    expect(rows.flat()).not.toContain('Обробити');
  });

  it('draws a folder in the order of FR-006', () => {
    expect(labelsOf(explorerMenu(folder))).toEqual([
      ['Відкрити', 'Завантажити сюди'],
      ['Обробити все всередині'],
      ['Скачати', 'Копіювати посилання'],
      ['Перейменувати', 'Перемістити…', 'Теги', 'До завдання'],
      ['Копіювати', 'Вирізати', 'Вставити'],
      ['Видалити']
    ]);
  });

  it('gives a folder no note', () => {
    expect(labelsOf(explorerMenu(folder)).flat()).not.toContain('Примітка');
  });

  it('offers «Зробити текст» in the menu of a video', () => {
    const rows = blocks(explorerMenu(video)).flat();
    expect(rows.map(row => row.id)).toContain('transcribe');
    expect(rows.find(row => row.id === 'transcribe')?.label).toBe('Зробити текст');
  });
});

describe('the folded rows', () => {
  it('holds the three downloads of a video in one «Скачати» row with a submenu', () => {
    const row = blocks(explorerMenu(video))
      .flat()
      .find(item => item.id === 'fold:download');
    expect(row?.label).toBe('Скачати');
    expect(row?.submenu?.filter(isItem).map(item => String(item.label))).toEqual([
      'Скачати',
      'З метаданими',
      'Перезашите'
    ]);
  });

  it('holds the two ways to a task in one «До завдання» row', () => {
    const row = blocks(explorerMenu(video))
      .flat()
      .find(item => item.id === 'fold:task');
    expect(row?.label).toBe('До завдання');
    expect(row?.submenu?.filter(isItem).map(item => String(item.label))).toEqual([
      'Нове завдання',
      'Наявне завдання…'
    ]);
  });

  it('makes no submenu when one download applies: the row downloads at once', () => {
    const rows = blocks(explorerMenu(other)).flat();
    const download = rows.find(item => item.id === 'download');
    expect(download?.label).toBe('Скачати');
    expect(download?.submenu).toBeUndefined();
    expect(rows.find(item => item.id === 'fold:download')).toBeUndefined();
  });

  it('makes no submenu of a single way to a task, and names it in full', () => {
    // On a task's own attachment neither applies; on a folder both do. Take one away by
    // handing the resolver one handler only.
    const only: ActionHandlers = { ...handlers(), addToTask: undefined };
    const list = resolveMaterialActions(other, context('explorer-row'), only);
    const rows = blocks(materialMenuEntries(list, t, () => undefined)).flat();
    const task = rows.find(item => item.id === 'createTask');
    expect(task?.label).toBe('Створити завдання');
    expect(task?.submenu).toBeUndefined();
  });

  it('keeps the inline buttons and the details card on the unfolded list', () => {
    const list = resolveMaterialActions(video, context('explorer-detail'), handlers());
    const ids = list.groups.flatMap(group => group.actions.map(entry => entry.action.id));
    expect(ids).toEqual(expect.arrayContaining(['download', 'downloadWithMetadata', 'createTask']));
  });
});

describe('a folder in a space', () => {
  const ids = (material: MaterialRef, backend: 'r2' | 'drive') =>
    blocks(menuOf(material, 'explorer-row', { storageBackend: backend }, EXPLORER_OMITS))
      .flat()
      .map(item => item.id);

  it('can be renamed and moved in a space on Soty storage', () => {
    expect(ids(folder, 'r2')).toEqual(expect.arrayContaining(['rename', 'move']));
  });

  it('keeps Drive’s folders as they were: no rename, no move', () => {
    const drive = ids(folder, 'drive');
    expect(drive).not.toContain('rename');
    expect(drive).not.toContain('move');
  });
});

describe('keys in the rows', () => {
  const keysOf = (host: ActionHost) =>
    Object.fromEntries(
      blocks(explorerMenu(video, host))
        .flat()
        .filter(item => item.shortcut)
        .map(item => [item.id, item.shortcut])
    );

  it('shows them on the explorer’s rows and tiles', () => {
    for (const host of ['explorer-row', 'explorer-tile'] as const) {
      const keys = keysOf(host);
      expect(Object.keys(keys).sort(), host).toEqual(
        ['copyToClipboard', 'cutToClipboard', 'open', 'rename', 'trash'].sort()
      );
      expect(keys.open).toBe('↵');
      expect(keys.trash).toBe('⌫');
      expect(keys.rename).toBe('F2');
    }
  });

  it('shows none anywhere else', () => {
    for (const host of HOSTS.filter(host => host !== 'explorer-row' && host !== 'explorer-tile'))
      expect(keysOf(host), host).toEqual({});
  });

  it('gives paste no key: ⌘V pastes into the open folder, the row into this one', () => {
    const paste = blocks(explorerMenu(folder))
      .flat()
      .find(item => item.id === 'pasteInto');
    expect(paste?.shortcut).toBeUndefined();
  });
});

describe('withActionAfter', () => {
  it('stands an action right after another, in the other’s block, and leaves the rest', () => {
    const list = resolveMaterialActions(other, context('explorer-row'), handlers());
    const moved = withActionAfter(list, 'copyLink', 'open');
    const first = moved.groups[0]?.actions.map(entry => entry.action.id);
    expect(first?.slice(0, 2)).toEqual(['open', 'copyLink']);
    expect(moved.count).toBe(list.count);
    const all = moved.groups.flatMap(group => group.actions.map(entry => entry.action.id));
    expect(all.filter(id => id === 'copyLink')).toHaveLength(1);
  });

  it('returns the list as it was for an action or an anchor that is not there', () => {
    const list = resolveMaterialActions(other, context('explorer-row'), handlers());
    expect(withActionAfter(list, 'copyLink', 'detach')).toBe(list);
    expect(withActionAfter(list, 'detach', 'open')).toBe(list);
  });
});
