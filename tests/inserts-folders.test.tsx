// @vitest-environment jsdom
import React, { useState } from 'react';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { INSERTS_MAX_FOLDERS } from '@video-compressor/shared';
import { INITIAL_SETUP, type InsertsSetup } from '../apps/web/src/inserts/job';
import type { PlanModel, ReadingModel, SightsModel } from '../apps/web/src/inserts/model';
import { RecipePanel } from '../apps/web/src/inserts/RecipePanel';
import { useRecipe } from '../apps/web/src/inserts/useRecipe';
import type { MediaLibrary } from '../apps/web/src/studio/montage/types';

/*
 * The folders of the recipe (087): one shared folder instead of many (owner, 2026-12-13). A
 * picked folder is searched through every folder inside it; each folder with videos of its own
 * becomes a group named by its path, and the person can leave a group out or describe it. The
 * panel and `useRecipe` run together here, as in the editor, with only the space's search mocked.
 */

const NO_SIGHTS: SightsModel = {
  waiting: 0,
  today: 0,
  unsorted: false,
  begun: false,
  price: 0,
  missing: 0,
  rest: null,
  auto: null,
  turnsOn: false,
  autoPrice: 0,
  progress: null,
  error: null,
  look: () => undefined,
  stop: () => undefined,
  setAuto: () => undefined,
  move: () => undefined
};
const mocks = vi.hoisted(() => ({ scan: vi.fn() }));
vi.mock('../apps/web/src/inserts/library', async original => ({
  ...(await original<typeof import('../apps/web/src/inserts/library')>()),
  scanLibraryTree: mocks.scan
}));

const library: MediaLibrary = {
  facts: () => null,
  url: () => null,
  tile: () => null,
  sprite: () => null,
  peaks: async () => null,
  hold: () => undefined,
  renew: async () => undefined,
  subscribe: () => () => undefined
};
const reading = {
  voice: 'idle',
  clips: 'idle',
  step: null,
  fraction: null,
  needsAgent: false,
  stopped: false,
  error: null,
  library: { clips: [], hooks: [], music: [], truncated: false, unreadable: 0 },
  cancel: vi.fn(),
  retry: vi.fn()
} as unknown as ReadingModel;
const plan = {
  state: 'waiting',
  price: null,
  short: 0,
  error: null,
  slots: []
} as unknown as PlanModel;

const FOUND = {
  groups: [
    { id: 'root-1', path: ['Вставки'], clips: 2 },
    { id: 'mountains', path: ['Вставки', 'Природа', 'Гори'], clips: 3 },
    { id: 'city', path: ['Вставки', 'Місто'], clips: 4 }
  ],
  capped: false
};
const LATER = {
  groups: [
    { id: 'root-1', path: ['Вставки'], clips: 2 },
    { id: 'mountains', path: ['Вставки', 'Природа', 'Гори'], clips: 3 },
    { id: 'sea', path: ['Вставки', 'Море'], clips: 5 }
  ],
  capped: false
};

let latest: InsertsSetup = INITIAL_SETUP;

function Recipe({
  revision = 0,
  initial = INITIAL_SETUP
}: {
  revision?: number;
  initial?: InsertsSetup;
}) {
  const [setup, setSetup] = useState(initial);
  latest = setup;
  const recipe = useRecipe({
    teamId: 'space',
    scope: 'scope',
    setup,
    apply: make => setSetup(make),
    revision,
    team: null
  });
  return (
    <RecipePanel
      recipe={{ ...recipe }}
      reading={reading}
      plan={plan}
      made={false}
      agent={null}
      library={library}
      sights={NO_SIGHTS}
      assisted
      laid={1}
      onLay={null}
      wished={{ shares: [], apart: false, undone: '' }}
      onInserts={vi.fn()}
      onWished={() => {}}
      onPick={what => {
        if (what === 'folder') recipe.addFolder({ id: 'root-1', name: 'Вставки' });
      }}
    />
  );
}

beforeEach(() => {
  localStorage.setItem('language', 'en');
  mocks.scan.mockResolvedValue(FOUND);
});
afterEach(() => {
  cleanup();
  localStorage.clear();
  mocks.scan.mockReset();
});

async function pickFolder() {
  const user = userEvent.setup();
  render(<Recipe />);
  await user.click(screen.getByRole('button', { name: 'Add a folder' }));
  // The folder's row appears with the count of every clip found under it.
  await screen.findByText('9');
  return user;
}

describe('a shared folder of clips', () => {
  it('lists the folder with the count of clips found under it and the folders inside, by path', async () => {
    const user = await pickFolder();
    expect(mocks.scan).toHaveBeenCalledWith(
      expect.objectContaining({ root: { id: 'root-1', name: 'Вставки' } })
    );
    const row = screen.getByRole('button', { name: 'Вставки' });
    expect(row.getAttribute('aria-expanded')).toBe('false');
    await user.click(row);
    const own = screen.getByRole('checkbox', { name: 'Вставки' }) as HTMLInputElement;
    expect(own).toBeTruthy();
    expect(screen.getByRole('checkbox', { name: 'Природа / Гори' })).toBeTruthy();
    expect(screen.getByRole('checkbox', { name: 'Місто' })).toBeTruthy();
    expect(
      (screen.getByRole('checkbox', { name: 'All folders in "Вставки"' }) as HTMLInputElement)
        .checked
    ).toBe(true);
  });

  it('counts only the folders left on, and marks the picked folder as partly on', async () => {
    const user = await pickFolder();
    await user.click(screen.getByRole('button', { name: 'Вставки' }));
    await user.click(screen.getByRole('checkbox', { name: 'Місто' }));
    const all = screen.getByRole('checkbox', {
      name: 'All folders in "Вставки"'
    }) as HTMLInputElement;
    expect(all.indeterminate).toBe(true);
    expect(latest.folders[0]!.groups!.find(group => group.id === 'city')!.off).toBe(true);
    // 9 clips, 4 of them in the folder that is now off.
    expect(screen.getByText('5')).toBeTruthy();
    // A folder left out has nothing to describe.
    expect(screen.queryByRole('button', { name: 'Description of Місто' })).toBeNull();
    // Pressed while partly on, the picked folder's own box brings the rest; pressed again, none.
    await user.click(all);
    expect(latest.folders[0]!.groups!.every(group => !group.off)).toBe(true);
    await user.click(all);
    expect(latest.folders[0]!.groups!.every(group => group.off)).toBe(true);
  });

  it('keeps the description a person writes for a folder, and shows it as a line', async () => {
    const user = await pickFolder();
    await user.click(screen.getByRole('button', { name: 'Вставки' }));
    await user.click(screen.getByRole('button', { name: 'Description of Природа / Гори' }));
    await user.type(
      screen.getByRole('textbox', { name: 'Description of Природа / Гори' }),
      'snowy peaks{Enter}'
    );
    expect(latest.folders[0]!.groups!.find(group => group.id === 'mountains')!.description).toBe(
      'snowy peaks'
    );
    expect(screen.getByText('snowy peaks')).toBeTruthy();
    expect(screen.queryByRole('textbox', { name: 'Description of Природа / Гори' })).toBeNull();
  });

  it('drops what was written when Escape closes the description', async () => {
    const user = await pickFolder();
    await user.click(screen.getByRole('button', { name: 'Вставки' }));
    await user.click(screen.getByRole('button', { name: 'Description of Місто' }));
    await user.type(screen.getByRole('textbox', { name: 'Description of Місто' }), 'busy{Escape}');
    expect(latest.folders[0]!.groups!.find(group => group.id === 'city')!.description).toBe('');
  });

  it('describes a folder with no folders inside it as a whole', async () => {
    mocks.scan.mockResolvedValue({
      groups: [{ id: 'root-1', path: ['Вставки'], clips: 2 }],
      capped: false
    });
    const user = userEvent.setup();
    render(<Recipe />);
    await user.click(screen.getByRole('button', { name: 'Add a folder' }));
    await user.click(await screen.findByRole('button', { name: 'Description of Вставки' }));
    expect(screen.getByRole('textbox', { name: 'Description of Вставки' })).toBeTruthy();
    // Nothing to expand: there is no folder inside to switch.
    expect(screen.queryByRole('button', { name: 'Вставки' })).toBeNull();
  });

  it('stops the search when the folder is removed', async () => {
    let signal: AbortSignal | undefined;
    mocks.scan.mockImplementation(
      (input: { signal: AbortSignal; onProgress: (groups: number, clips: number) => void }) => {
        signal = input.signal;
        input.onProgress(2, 5);
        return new Promise((_, reject) =>
          input.signal.addEventListener('abort', () => reject(new Error('aborted')))
        );
      }
    );
    const user = userEvent.setup();
    render(<Recipe />);
    await user.click(screen.getByRole('button', { name: 'Add a folder' }));
    // The count grows as the search goes.
    expect(await screen.findByText('5')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Remove Вставки' }));
    expect(signal?.aborted).toBe(true);
    expect(screen.queryByText('Вставки')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(latest.folders).toEqual([]);
  });

  it('takes a folder away again when the search of it fails, and says so', async () => {
    mocks.scan.mockRejectedValue(new Error('offline'));
    const user = userEvent.setup();
    render(<Recipe />);
    await user.click(screen.getByRole('button', { name: 'Add a folder' }));
    await waitFor(() => expect(latest.folders).toEqual([]));
  });

  it('says when the search stopped at a limit', async () => {
    mocks.scan.mockResolvedValue({ ...FOUND, capped: true });
    await pickFolder();
    expect(screen.getByText(/Too many folders, part was taken/u)).toBeTruthy();
  });

  it('stops offering to add folders at the limit of 60, and asks to turn some off past it', () => {
    const roots = Array.from({ length: INSERTS_MAX_FOLDERS }, (_, at) => ({
      id: `f${at}`,
      name: `Folder ${at}`,
      capped: false,
      groups: [{ id: `g${at}`, path: [`Folder ${at}`], clips: 1, description: '', off: false }]
    }));
    mocks.scan.mockReturnValue(new Promise(() => undefined));
    render(<Recipe initial={{ ...INITIAL_SETUP, folders: roots }} />);
    expect(screen.queryByRole('button', { name: 'Add a folder' })).toBeNull();
    expect(screen.queryByText(/Turn some off/u)).toBeNull();
    cleanup();
    const many = [
      {
        id: 'one',
        name: 'One',
        capped: false,
        groups: Array.from({ length: INSERTS_MAX_FOLDERS + 1 }, (_, at) => ({
          id: `g${at}`,
          path: ['One', `Sub ${at}`],
          clips: 1,
          description: '',
          off: false
        }))
      }
    ];
    render(<Recipe initial={{ ...INITIAL_SETUP, folders: many }} />);
    expect(screen.getByText(/Folders turned on: 61, up to 60 allowed/u)).toBeTruthy();
  });
});

/*
 * The folders under a picked one are looked up when it is picked, and again whenever the recipe
 * opens or the space reports a change: subfolders the owner added later never showed up
 * (2026-12-15).
 */
describe('folders under a picked one that change afterwards', () => {
  const picked = (): InsertsSetup => ({
    ...INITIAL_SETUP,
    folders: [
      {
        id: 'root-1',
        name: 'Вставки',
        capped: false,
        groups: FOUND.groups.map(group => ({
          ...group,
          path: [...group.path],
          description: '',
          off: false
        }))
      }
    ]
  });

  it('shows a new folder when the recipe is opened again, and drops one that is gone', async () => {
    mocks.scan.mockResolvedValue(LATER);
    const user = userEvent.setup();
    render(<Recipe initial={picked()} />);
    await waitFor(
      () => expect(latest.folders[0]!.groups!.map(group => group.id)).toContain('sea'),
      { timeout: 3000 }
    );
    expect(latest.folders[0]!.groups!.map(group => group.id)).not.toContain('city');
    await user.click(screen.getByRole('button', { name: 'Вставки' }));
    expect(screen.getByRole('checkbox', { name: 'Море' })).toBeTruthy();
    expect(screen.queryByRole('checkbox', { name: 'Місто' })).toBeNull();
  });

  it('keeps what the person set on a folder that is still there, and turns a new one on', async () => {
    const start = picked();
    start.folders[0]!.groups![1]!.description = 'snowy peaks';
    start.folders[0]!.groups![0]!.off = true;
    mocks.scan.mockResolvedValue(LATER);
    render(<Recipe initial={start} />);
    await waitFor(
      () => expect(latest.folders[0]!.groups!.map(group => group.id)).toContain('sea'),
      { timeout: 3000 }
    );
    const groups = latest.folders[0]!.groups!;
    expect(groups.find(group => group.id === 'root-1')!.off).toBe(true);
    expect(groups.find(group => group.id === 'mountains')!.description).toBe('snowy peaks');
    expect(groups.find(group => group.id === 'sea')).toMatchObject({ off: false, description: '' });
  });

  it('leaves the recipe as it is when the search finds nothing new', async () => {
    mocks.scan.mockResolvedValue(FOUND);
    render(<Recipe initial={picked()} />);
    await waitFor(() => expect(mocks.scan).toHaveBeenCalledTimes(1), { timeout: 3000 });
    const before = latest.folders;
    await act(async () => undefined);
    expect(latest.folders).toBe(before);
  });

  it('searches again when the space reports a change', async () => {
    mocks.scan.mockResolvedValue(FOUND);
    const { rerender } = render(<Recipe initial={picked()} revision={0} />);
    await waitFor(() => expect(mocks.scan).toHaveBeenCalledTimes(1), { timeout: 3000 });
    mocks.scan.mockResolvedValue(LATER);
    rerender(<Recipe initial={picked()} revision={1} />);
    await waitFor(() => expect(mocks.scan).toHaveBeenCalledTimes(2), { timeout: 3000 });
    await waitFor(() => expect(latest.folders[0]!.groups!.map(group => group.id)).toContain('sea'));
  });

  it('searches again, and does not list the folder twice, when the same folder is picked again', async () => {
    mocks.scan.mockResolvedValue(FOUND);
    const user = userEvent.setup();
    render(<Recipe initial={picked()} />);
    await waitFor(() => expect(mocks.scan).toHaveBeenCalledTimes(1), { timeout: 3000 });
    mocks.scan.mockResolvedValue(LATER);
    await user.click(screen.getByRole('button', { name: 'Add a folder' }));
    await waitFor(() => expect(mocks.scan).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(latest.folders[0]!.groups!.map(group => group.id)).toContain('sea'));
    expect(latest.folders).toHaveLength(1);
  });
});
