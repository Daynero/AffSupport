// @vitest-environment jsdom
import React, { useState } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { LaunchDraft } from '@video-compressor/shared';
import { analytics } from '../apps/web/src/analytics/service';

/*
 * О14: creatives dropped into a launch used to be lost in silence when the settings form closed
 * (the Result tab, an old version) or locked (a save) before they were up. The session owns the
 * upload now, and this owner stands in for it.
 */
vi.spyOn(analytics, 'track').mockImplementation(() => undefined);
const seams = vi.hoisted(() => ({ folder: vi.fn(), upload: vi.fn() }));
vi.mock('../apps/web/src/team/preview/MaterialPreview', () => ({ MaterialPreview: () => null }));
vi.mock('../apps/web/src/team/explorer/useThumbnailSession', () => ({
  useThumbnailSession: () => null
}));
vi.mock('../apps/web/src/api/team', () => ({ teamApi: { ensureTaskDropFolder: seams.folder } }));
vi.mock('../apps/web/src/team/catalog/material-actions-client', () => ({
  uploadTeamFile: seams.upload
}));
vi.mock('../apps/web/src/team/tasks/TaskAttachmentPicker', () => ({
  TaskAttachmentPicker: ({ trigger }: { trigger: (open: () => void) => React.ReactNode }) =>
    trigger(() => undefined)
}));
import { LaunchCreativePicker } from '../apps/web/src/team/launches/LaunchCreativePicker';
import { useCreativeUploads } from '../apps/web/src/team/launches/useCreativeUploads';
import { carryCreatives, creativesCarried } from '../apps/web/src/team/launches/creativeDelivery';
import { mergedNotes } from '../apps/web/src/team/launches/launchFieldLabels';
import { addPickedCreatives, draftCreatives } from '../apps/web/src/team/launches/launchCreatives';

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  // A queued answer one test did not use must not reach the next.
  seams.folder.mockReset();
  seams.upload.mockReset();
});

const failed = vi.fn();
let current: LaunchDraft = {};
let flush = () => {};
function Owner({
  form = true,
  locked = false,
  scope = 'person:team',
  launchId = null
}: {
  form?: boolean;
  locked?: boolean;
  scope?: string;
  launchId?: string | null;
}) {
  const [draft, setDraft] = useState<LaunchDraft>({
    method: 'catalog',
    catalog: { productCount: 100 }
  } as LaunchDraft);
  current = draft;
  const uploads = useCreativeUploads({
    teamId: 'team',
    scope,
    ready: !locked,
    ...(launchId ? { launch: { launchId, config: draft, sources: null, receives: false } } : {}),
    onArrived: picked => {
      const { patch, refusal } = addPickedCreatives(draft, picked);
      if (patch) setDraft(old => ({ ...old, ...(addPickedCreatives(old, picked).patch ?? {}) }));
      return refusal;
    },
    onFailed: failed
  });
  flush = uploads.flush;
  return (
    <>
      <output>{uploads.transferring ? 'sending' : uploads.held ? 'held' : 'idle'}</output>
      {form && (
        <LaunchCreativePicker
          teamId="team"
          config={draft}
          disabled={locked}
          uploads={uploads}
          onChange={patch => setDraft(old => ({ ...old, ...patch }))}
        />
      )}
    </>
  );
}
const ids = () => draftCreatives(current).map(creative => creative.materialId);
const state = () => screen.getByRole('status').textContent;
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
const done = (materialId: string) => ({ materialId, state: 'succeeded' });
const dropTwo = () =>
  fireEvent.drop(screen.getByRole('button', { name: 'Choose a creative or drop it here' }), {
    dataTransfer: {
      files: ['a', 'b'].map(name => new File([name], `${name}.mp4`, { type: 'video/mp4' }))
    }
  });
async function dropAndHoldFirst() {
  const first = deferred<ReturnType<typeof done>>();
  seams.folder.mockResolvedValue({ materialId: 'drops' });
  seams.upload.mockReturnValueOnce(first.promise).mockResolvedValueOnce(done('m-b'));
  dropTwo();
  await waitFor(() => expect(seams.upload).toHaveBeenCalledOnce());
  return first;
}

it('goes on with every file after the form is closed, and adds them to the launch', async () => {
  const view = render(<Owner />);
  const first = await dropAndHoldFirst();
  view.rerender(<Owner form={false} />);
  expect(state()).toBe('sending');
  await act(async () => first.resolve(done('m-a')));
  expect(seams.upload).toHaveBeenCalledTimes(2);
  expect(ids()).toEqual(['m-a', 'm-b']);
  expect(state()).toBe('idle');
});

it('goes on through a save that locks the form, and adds the files once it is over', async () => {
  const view = render(<Owner />);
  const first = await dropAndHoldFirst();
  view.rerender(<Owner locked />);
  await act(async () => first.resolve(done('m-a')));
  // Nothing is written into a draft that is being saved, and nothing is lost.
  expect(ids()).toEqual([]);
  expect(state()).toBe('held');
  view.rerender(<Owner />);
  expect(ids()).toEqual(['m-a', 'm-b']);
  view.rerender(<Owner locked />);
  view.rerender(<Owner />);
  expect(ids()).toEqual(['m-a', 'm-b']);
});

it('hands over what is held on the way out, without waiting for the form', async () => {
  const view = render(<Owner />);
  const first = await dropAndHoldFirst();
  view.rerender(<Owner form={false} locked />);
  await act(async () => first.resolve(done('m-a')));
  expect(state()).toBe('held');
  act(() => flush());
  expect(ids()).toEqual(['m-a', 'm-b']);
  expect(state()).toBe('idle');
});

it('says a failure to its owner, and the reopened form still shows it', async () => {
  const view = render(<Owner />);
  const first = await dropAndHoldFirst();
  view.rerender(<Owner form={false} />);
  await act(async () => first.reject(new Error('PERMISSION_DENIED')));
  expect(failed).toHaveBeenCalledOnce();
  view.rerender(<Owner />);
  expect(screen.getByRole('alert').textContent).toBe('You do not have permission for this.');
});

it('drops the result when the person changes', async () => {
  const view = render(<Owner />);
  const first = await dropAndHoldFirst();
  view.rerender(<Owner scope="other:team" />);
  await act(async () => first.resolve(done('m-a')));
  expect(seams.upload).toHaveBeenCalledOnce();
  expect(ids()).toEqual([]);
  expect(state()).toBe('idle');
});

it('never adds one file twice, and judges the draft as it is when the files arrive', () => {
  const video = (id: string) => ({ id, name: `${id}.mp4`, kind: 'video' as const });
  const base = { method: 'catalog', catalog: { productCount: 100 } } as LaunchDraft;
  const one = { ...base, ...addPickedCreatives(base, [video('a')]).patch };
  expect(addPickedCreatives(one, [video('a')])).toEqual({ patch: null, refusal: 'duplicate' });
  const both = addPickedCreatives(one, [video('a'), video('b')]);
  expect(both.refusal).toBe('duplicate');
  expect(draftCreatives({ ...one, ...both.patch }).map(c => c.materialId)).toEqual(['a', 'b']);
  expect(addPickedCreatives(one, [{ ...video('c'), kind: 'image' }]).refusal).toBe('mixed');
  expect(addPickedCreatives({ method: 'other' }, [video('a'), video('b')]).refusal).toBe(
    'selection'
  );
});

it('takes only what the launch does not have yet from an upload that outlived its window', async () => {
  const arrived = vi.fn(() => null);
  const picked = ['m-a', 'm-b'].map(id => ({ id, name: `${id}.mp4`, kind: 'video' as const }));
  // The first was written in by a request whose answer was lost.
  const config = {
    method: 'catalog',
    catalog: { productCount: 100 },
    ...addPickedCreatives(
      { method: 'catalog', catalog: { productCount: 100 } } as LaunchDraft,
      picked.slice(0, 1)
    ).patch
  } as LaunchDraft;
  function Reopened() {
    const uploads = useCreativeUploads({
      teamId: 'team',
      scope: 'person:team',
      ready: true,
      launch: { launchId: 'launch', config, sources: null, receives: true },
      onArrived: arrived
    });
    return <output>{uploads.error?.kind ?? 'fine'}</output>;
  }
  render(<Reopened />);
  await act(async () =>
    carryCreatives(
      { teamId: 'team', launchId: 'launch', config, sources: null },
      Promise.resolve({ picked, error: null })
    )
  );
  await waitFor(() => expect(arrived).toHaveBeenCalledWith([picked[1]]));
  expect(state()).toBe('fine');
});

it('counts the open window’s upload as on its way to the launch, until it is there', async () => {
  const view = render(<Owner launchId="open" />);
  const first = await dropAndHoldFirst();
  expect(creativesCarried('team', 'open')).toBe(true);
  expect(creativesCarried('team', 'other')).toBe(false);
  await act(async () => first.resolve(done('m-a')));
  await waitFor(() => expect(creativesCarried('team', 'open')).toBe(false));
  expect(ids()).toEqual(['m-a', 'm-b']);
  view.unmount();
});

it('keeps the notes of both sides, and of one changed on both the text here', () => {
  const clash = vi.fn();
  const note = (id: string, text: string) => ({ id, title: '', text });
  const read = [note('1', 'a'), note('2', 'b')];
  // Nothing of one's own: the saved ones.
  expect(mergedNotes(read, read, [note('1', 'z')], clash)).toEqual([note('1', 'z')]);
  expect(mergedNotes([note('1', 'mine')], undefined, undefined, clash)).toEqual([
    note('1', 'mine')
  ]);
  expect(clash).not.toHaveBeenCalled();
  expect(
    mergedNotes(
      [note('1', 'mine'), note('2', 'b'), note('3', 'new')],
      read,
      [note('1', 'theirs'), note('2', 'B'), note('4', 'added')],
      clash
    )
  ).toEqual([note('1', 'mine'), note('2', 'B'), note('3', 'new'), note('4', 'added')]);
  expect(clash).toHaveBeenCalledTimes(1);
  // One deleted here is gone, unless it was written in elsewhere meanwhile.
  expect(mergedNotes([note('2', 'b')], read, [note('1', 'a'), note('2', 'B')], clash)).toEqual([
    note('2', 'B')
  ]);
  expect(mergedNotes([note('2', 'b')], read, [note('1', 'z'), note('2', 'b')], clash)).toEqual([
    note('2', 'b'),
    note('1', 'z')
  ]);
  // One deleted elsewhere stays deleted, unless it was written in here meanwhile.
  expect(mergedNotes([note('1', 'mine'), note('2', 'b')], read, [], clash)).toEqual([
    note('1', 'mine')
  ]);
});
