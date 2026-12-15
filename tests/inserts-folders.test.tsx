// @vitest-environment jsdom
import React from 'react';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { teamApi } from '../apps/web/src/api/team';
import InsertsPage from '../apps/web/src/inserts/InsertsPage';
import type { VoiceoverAnalysis } from '../apps/web/src/inserts/api';

/*
 * One shared folder instead of many (owner, 2026-12-13): a picked folder is searched through
 * every folder inside it, each folder with videos of its own becomes a group named by its path,
 * and the person can leave a group out or describe it before anything is read.
 */

const SPACE = '20000000-0000-4000-8000-000000000001';
const VOICE = '30000000-0000-4000-8000-000000000001';

const mocks = vi.hoisted(() => ({
  analyze: vi.fn(),
  folder: vi.fn(),
  scan: vi.fn(),
  plan: vi.fn(),
  materialUrl: vi.fn(),
  team: { revision: 0 }
}));

vi.mock('../apps/web/src/AgentContext', async original => ({
  ...(await original<typeof import('../apps/web/src/AgentContext')>()),
  useAgentStatus: () => ({
    connection: 'connected',
    connectedOnce: true,
    toolContracts: { inserts: 99, transcription: 7 }
  })
}));
vi.mock('../apps/web/src/team/TeamContext', async original => ({
  ...(await original<typeof import('../apps/web/src/team/TeamContext')>()),
  useTeam: () => ({
    teams: [{ id: SPACE, storageBackend: 'r2', permissions: { process: true } }],
    revision: mocks.team.revision
  })
}));
vi.mock('../apps/web/src/team/tasks/TaskAttachmentPicker', () => ({
  TaskAttachmentPicker: ({
    trigger,
    onAdd
  }: {
    trigger: (open: () => void) => React.ReactNode;
    onAdd: (rows: { id: string; name: string; category: string }[]) => void;
  }) => <>{trigger(() => onAdd([{ id: VOICE, name: 'voice.mp4', category: 'video' }]))}</>
}));
vi.mock('../apps/web/src/team/catalog/FolderPicker', () => ({
  FolderPicker: ({ onSelect }: { onSelect: (folder: { id: string; name: string }) => void }) => (
    <button type="button" onClick={() => onSelect({ id: 'root-1', name: 'Вставки' })}>
      Take the shared folder
    </button>
  )
}));
vi.mock('../apps/web/src/inserts/api', async original => ({
  ...(await original<typeof import('../apps/web/src/inserts/api')>()),
  analyzeVoiceover: mocks.analyze,
  planInserts: mocks.plan
}));
vi.mock('../apps/web/src/inserts/library', async original => ({
  ...(await original<typeof import('../apps/web/src/inserts/library')>()),
  loadLibraryFolder: mocks.folder,
  scanLibraryTree: mocks.scan
}));
vi.mock('../apps/web/src/api/space-storage', async original => ({
  ...(await original<typeof import('../apps/web/src/api/space-storage')>()),
  spaceMaterialUrl: mocks.materialUrl
}));

const LISTENED: VoiceoverAnalysis = {
  durationMs: 20_000,
  width: 1080,
  height: 1920,
  frameRate: 30,
  hasAudio: true,
  language: 'en',
  words: Array.from({ length: 40 }, (_, index) => ({
    text: `w${index}`,
    startMs: index * 500,
    endMs: index * 500 + 400
  }))
};

const FOUND = {
  groups: [
    { id: 'root-1', path: ['Вставки'], clips: 2 },
    { id: 'mountains', path: ['Вставки', 'Природа', 'Гори'], clips: 3 },
    { id: 'city', path: ['Вставки', 'Місто'], clips: 4 }
  ],
  capped: false
};

beforeEach(() => {
  localStorage.setItem('language', 'en');
  mocks.analyze.mockResolvedValue(LISTENED);
  mocks.scan.mockResolvedValue(FOUND);
  mocks.folder.mockImplementation(async ({ folderName }: { folderName: string }) => ({
    clips: [
      {
        clip: { key: `${folderName}/a.mp4`, folder: folderName, durationMs: 5000 },
        name: 'a.mp4',
        url: 'u'
      }
    ],
    truncated: false,
    unreadable: 0
  }));
  mocks.plan.mockRejectedValue(new Error('stop here'));
  mocks.materialUrl.mockImplementation(async ({ materialId }: { materialId: string }) => ({
    url: `https://files.test/${materialId}`,
    expiresAt: '',
    facts: { contentId: 'content-1' }
  }));
  vi.spyOn(teamApi, 'getTranscriptCompanion').mockResolvedValue(null);
  vi.spyOn(teamApi, 'requestDownload').mockResolvedValue({
    kind: 'agent',
    transferUrl: 'https://transfer.test',
    grant: 'grant'
  } as never);
  // The transcription made here would go to the space; that is another test's subject.
  vi.spyOn(teamApi, 'startProcess').mockRejectedValue(new Error('not here'));
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
  mocks.team.revision = 0;
  for (const mock of Object.values(mocks)) if (typeof mock === 'function') mock.mockReset();
});

async function pickSharedFolder() {
  const user = userEvent.setup();
  render(<InsertsPage teamId={SPACE} />);
  await user.click(await screen.findByRole('button', { name: 'Choose a video' }));
  await user.click(screen.getByRole('button', { name: 'Add a folder' }));
  await user.click(screen.getByRole('button', { name: 'Take the shared folder' }));
  return user;
}

describe('a shared folder of clips', () => {
  it('shows the folders with videos found inside it, by path, and reads only those kept', async () => {
    const user = await pickSharedFolder();
    expect(await screen.findByText('Folders: 3 · clips: 9')).toBeTruthy();
    expect(mocks.scan).toHaveBeenCalledWith(
      expect.objectContaining({ root: { id: 'root-1', name: 'Вставки' } })
    );
    expect(screen.getByRole('checkbox', { name: 'Вставки' })).toBeTruthy();
    expect(screen.getByRole('checkbox', { name: 'Природа / Гори' })).toBeTruthy();
    // The parents read quieter than the folder's own name; the count stands apart.
    expect(screen.getByText('Природа /').className).toBe('inserts-muted');
    expect(screen.getByTitle('Природа / Гори')).toBeTruthy();
    const all = screen.getByRole('checkbox', {
      name: 'All folders in "Вставки"'
    }) as HTMLInputElement;
    expect(all.checked).toBe(true);
    expect(all.indeterminate).toBe(false);

    await user.click(screen.getByRole('checkbox', { name: 'Місто' }));
    // A folder left out has nothing to describe; the picked folder is now partly on.
    expect(screen.queryByRole('textbox', { name: 'Description of Місто' })).toBeNull();
    expect(all.indeterminate).toBe(true);
    await user.type(
      screen.getByRole('textbox', { name: 'Description of Природа / Гори' }),
      'snowy peaks'
    );
    await user.click(screen.getByRole('button', { name: 'Analyze for free' }));
    await screen.findByRole('button', { name: /^Create variations/u });
    expect(mocks.folder.mock.calls.map(([input]) => [input.folderId, input.folderName])).toEqual([
      ['root-1', 'Вставки'],
      ['mountains', 'Вставки / Природа / Гори']
    ]);

    await user.click(screen.getByRole('button', { name: /^Create variations/u }));
    await waitFor(() => expect(mocks.plan).toHaveBeenCalledTimes(1));
    expect(mocks.plan.mock.calls[0][0].folders).toEqual([
      { name: 'Вставки' },
      { name: 'Вставки / Природа / Гори', description: 'snowy peaks' }
    ]);
  });

  it('shows the search as it goes and stops it on request', async () => {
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
    const user = await pickSharedFolder();
    expect(await screen.findByText('Folders: 2 · clips: 5')).toBeTruthy();
    expect(
      (screen.getByRole('button', { name: 'Analyze for free' }) as HTMLButtonElement).disabled
    ).toBe(true);
    await user.click(screen.getByRole('button', { name: 'Remove Вставки' }));
    expect(signal?.aborted).toBe(true);
    expect(screen.queryByText('Вставки')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('says when the search stopped at a limit, and when a folder has no videos', async () => {
    mocks.scan.mockResolvedValueOnce({ ...FOUND, capped: true });
    await pickSharedFolder();
    expect(await screen.findByText(/Too many folders/u)).toBeTruthy();
    cleanup();
    // The page keeps its form per space; start the second look from an empty one.
    localStorage.clear();
    localStorage.setItem('language', 'en');
    mocks.scan.mockResolvedValueOnce({ groups: [], capped: false });
    await pickSharedFolder();
    expect(await screen.findByText('No videos here')).toBeTruthy();
    expect(screen.getByText(/at least one clip folder/u)).toBeTruthy();
  });

  /*
   * The folders under a picked one are looked up once, when it is picked, and were then kept as
   * they were found. Subfolders the owner added later never showed up (2026-12-15).
   */
  describe('folders under a picked one that change afterwards', () => {
    const LATER = {
      groups: [
        { id: 'root-1', path: ['Вставки'], clips: 2 },
        { id: 'mountains', path: ['Вставки', 'Природа', 'Гори'], clips: 3 },
        { id: 'sea', path: ['Вставки', 'Море'], clips: 5 }
      ],
      capped: false
    };

    it('shows a new folder when the form is opened again, and drops one that is gone', async () => {
      await pickSharedFolder();
      expect(await screen.findByRole('checkbox', { name: 'Місто' })).toBeTruthy();
      cleanup();
      mocks.scan.mockResolvedValue(LATER);
      render(<InsertsPage teamId={SPACE} />);
      expect(await screen.findByRole('checkbox', { name: 'Море' })).toBeTruthy();
      await waitFor(() => expect(screen.queryByRole('checkbox', { name: 'Місто' })).toBeNull());
      expect(screen.getByText('Folders: 3 · clips: 10')).toBeTruthy();
    });

    it('keeps what the person set on a folder that is still there', async () => {
      const user = await pickSharedFolder();
      await user.type(
        await screen.findByRole('textbox', { name: 'Description of Природа / Гори' }),
        'snowy peaks'
      );
      await user.click(screen.getByRole('checkbox', { name: 'Вставки' }));
      cleanup();
      mocks.scan.mockResolvedValue(LATER);
      render(<InsertsPage teamId={SPACE} />);
      expect(await screen.findByRole('checkbox', { name: 'Море' })).toBeTruthy();
      expect((screen.getByRole('checkbox', { name: 'Вставки' }) as HTMLInputElement).checked).toBe(
        false
      );
      expect(
        (screen.getByRole('textbox', { name: 'Description of Природа / Гори' }) as HTMLInputElement)
          .value
      ).toBe('snowy peaks');
      // A folder that came in is on, and has nothing written yet.
      expect((screen.getByRole('checkbox', { name: 'Море' }) as HTMLInputElement).checked).toBe(
        true
      );
    });

    it('searches again when the same folder is picked again', async () => {
      const user = await pickSharedFolder();
      expect(await screen.findByRole('checkbox', { name: 'Місто' })).toBeTruthy();
      mocks.scan.mockResolvedValue(LATER);
      await user.click(screen.getByRole('button', { name: 'Add a folder' }));
      await user.click(screen.getByRole('button', { name: 'Take the shared folder' }));
      expect(await screen.findByRole('checkbox', { name: 'Море' })).toBeTruthy();
      expect(screen.getAllByRole('checkbox', { name: 'Вставки' })).toHaveLength(1);
    });

    it('searches again when the space reports a change', async () => {
      await pickSharedFolder();
      expect(await screen.findByRole('checkbox', { name: 'Місто' })).toBeTruthy();
      mocks.scan.mockResolvedValue(LATER);
      mocks.team.revision = 1;
      // Any render of the page carries the new revision, as the space's own change does.
      const user = userEvent.setup();
      await user.click(screen.getByRole('checkbox', { name: 'Місто' }));
      expect(await screen.findByRole('checkbox', { name: 'Море' })).toBeTruthy();
    });
  });
});
