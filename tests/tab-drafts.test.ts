// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest';
import type { TeamTaskSummary } from '@video-compressor/shared';

/** Words not saved yet are still there after the page reloaded itself for a new build. */
beforeEach(() => {
  sessionStorage.clear();
  vi.resetModules();
});

/** The page as it starts: every module anew, only the tab's own storage as it was left. */
async function page(actor: string) {
  vi.resetModules();
  const scope = await import('../apps/web/src/team/private-cache-scope');
  scope.setPrivateCacheScope(actor, 'view');
  return {
    ...(await import('../apps/web/src/team/tasks/unsentTaskEdits')),
    ...(await import('../apps/web/src/team/materials/materialNotes'))
  };
}

it('gives a task and a note their unsaved words back after a reload, to the same person only', async () => {
  const base = { id: 'task', title: 'Old' } as TeamTaskSummary;
  const before = await page('alice');
  before.keepUnsentTaskEdit({ patch: { title: 'New' }, base });
  before.keepUnsentTaskEdit({ patch: { note: 'Said' }, base });
  const words = { text: 'half a sen', over: 'Said before' };
  before.keepNoteDraft('team', 'file', words);

  const other = await page('bob');
  expect(other.unsentTaskEdit('task')).toBeUndefined();
  expect(other.noteDraft('team', 'file')).toBeUndefined();

  const after = await page('alice');
  expect(after.unsentTaskEdit('task')).toEqual({
    patch: { title: 'New', note: 'Said' },
    base
  });
  expect(after.noteDraft('team', 'file')).toEqual(words);

  // Saved or given up, they do not come back.
  after.dropUnsentTaskEdit('task');
  after.keepNoteDraft('team', 'file', null);
  const last = await page('alice');
  expect(last.unsentTaskEdit('task')).toBeUndefined();
  expect(last.noteDraft('team', 'file')).toBeUndefined();
  expect(sessionStorage).toHaveLength(0);
});

it('starts empty from a store it cannot read, and holds the words where nothing can be kept', async () => {
  sessionStorage.setItem('soty.tab-drafts.note-drafts.v1', '{broken');
  const full = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new DOMException('full', 'QuotaExceededError');
  });
  const here = await page('alice');
  expect(here.noteDraft('team', 'file')).toBeUndefined();
  here.keepNoteDraft('team', 'file', { text: 'kept', over: '' });
  expect(here.noteDraft('team', 'file')?.text).toBe('kept');
  full.mockRestore();
});

it('never takes words an earlier build kept for typed over what is there now', async () => {
  const base = { id: 'task', title: 'Theirs', updatedAt: 'old' } as TeamTaskSummary;
  const keep = (name: string, key: string, value: unknown) =>
    sessionStorage.setItem(`soty.tab-drafts.${name}.v1`, JSON.stringify([[key, value]]));
  // A newer task had been read by then: `base` says what it held, not what was typed over.
  keep('task-edits', 'alice:task', { patch: { title: 'Mine' }, base, behind: true });
  keep('material-notes', JSON.stringify(['alice', 'team', 'file']), 'half a sen');

  const now = await page('alice');
  const edit = now.unsentTaskEdit('task')!;
  expect(edit.patch).toEqual({ title: 'Mine' });
  expect(now.unsentEditIsStale(edit, base)).toBe(true);
  expect(now.unsentEditIsStale(edit, { ...base, title: 'Mine' })).toBe(false);
  expect(now.noteDraft('team', 'file')).toEqual({ text: 'half a sen', over: '' });

  // Once taken over they are held the new way only.
  const later = await page('alice');
  expect(later.noteDraft('team', 'file')).toEqual({ text: 'half a sen', over: '' });
  expect(sessionStorage.getItem('soty.tab-drafts.material-notes.v1')).toBeNull();
});

it('keeps each field over what it was typed over when a second edit is lost behind the first', async () => {
  const base = { id: 'task', title: 'Old', note: 'Old', updatedAt: '1' } as TeamTaskSummary;
  const here = await page('alice');
  here.keepUnsentTaskEdit({ patch: { note: 'Mine' }, base });
  const now = { ...base, note: 'Theirs', updatedAt: '2' };
  here.keepUnsentTaskEdit({ patch: { title: 'New' }, base: now });
  const edit = here.unsentTaskEdit('task')!;
  expect(edit.patch).toEqual({ note: 'Mine', title: 'New' });
  expect(edit.base).toMatchObject({ title: 'Old', note: 'Old', updatedAt: '1' });
  expect(here.unsentEditIsStale(edit, now)).toBe(true);
});
