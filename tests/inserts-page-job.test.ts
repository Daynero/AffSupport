import { describe, expect, it, vi } from 'vitest';
import type {
  FolderPage,
  InsertClip,
  InsertPlacement,
  TeamMaterialRow,
  TeamTransferGrant
} from '@video-compressor/shared';
import {
  INITIAL_SETUP,
  INSERTS_JOURNAL_LIMIT,
  PLAN_REFUNDED,
  appendJournal,
  clipsOfExport,
  distinctFolderNames,
  evenSide,
  exportOutputName,
  exportRunOptions,
  exportUses,
  isClipRow,
  isMusicRow,
  mapLimited,
  missingToRead,
  newJobKey,
  readJournal,
  setupImpact,
  slotTiming,
  variationHook,
  type InsertsSetup
} from '../apps/web/src/inserts/job';
import { loadLibraryFolder, type LibraryClient } from '../apps/web/src/inserts/library';

const grant: TeamTransferGrant = {
  ticket: 't'.repeat(32),
  purpose: 'download_range',
  expiresAt: '2027-01-01T00:00:00Z',
  maxRangeBytes: 8 * 1024 * 1024,
  maxUses: 100
};
const transfer = { transferUrl: 'https://x.test/functions/v1/space-storage/agent/source', grant };

const placement = (
  slotIndex: number,
  startMs: number,
  endMs: number,
  clipKey: string
): InsertPlacement => ({
  slotIndex,
  startMs,
  endMs,
  folder: 'гроші',
  kind: 'theme',
  clipKey,
  clipOffsetMs: 1000,
  loop: false,
  reused: false,
  zoom: 'in'
});

class MemoryStorage {
  values = new Map<string, string>();
  getItem(key: string) {
    return this.values.get(key) ?? null;
  }
  setItem(key: string, value: string) {
    this.values.set(key, value);
  }
}

describe('inserts page job helpers', () => {
  it('keeps render sides even and tells clip rows from the rest', () => {
    expect(evenSide(1081)).toBe(1080);
    expect(evenSide(1)).toBe(2);
    expect(isClipRow({ kind: 'video' })).toBe(true);
    expect(isClipRow({ kind: 'image' })).toBe(false);
    expect(isMusicRow({ kind: 'other', mimeType: 'audio/mpeg' })).toBe(true);
    expect(isMusicRow({ kind: 'other', mimeType: 'text/plain' })).toBe(false);
  });

  it('gives two folders of the same name different names', () => {
    expect(distinctFolderNames(['жінки', 'Жінки', ' ', 'ліки'])).toEqual([
      'жінки',
      'Жінки (2)',
      '—',
      'ліки'
    ]);
  });

  it('makes job keys the plan function accepts', () => {
    const key = newJobKey(() => '1234-abcd-EF');
    expect(key).toBe('ins_1234abcdEF');
    expect(key).toMatch(/^[A-Za-z0-9_-]{8,100}$/);
    expect(newJobKey()).toMatch(/^ins_[A-Za-z0-9]{8,96}$/);
  });

  it('cuts a hook to what the clip and the voiceover have', () => {
    const clips = new Map<string, InsertClip>([
      ['hook', { key: 'hook', folder: 'хуки', durationMs: 5000 }]
    ]);
    const plan = { hook: { clipKey: 'hook', offsetMs: 2000 } } as Parameters<
      typeof variationHook
    >[0];
    const folder = { source: 'folder' as const, durationSeconds: 4 };
    expect(variationHook(plan, folder, clips, 60_000)).toEqual({
      clipKey: 'hook',
      durationMs: 3000,
      offsetMs: 2000
    });
    expect(variationHook(plan, folder, clips, 1200)).toMatchObject({ durationMs: 1200 });
    expect(variationHook(plan, folder, clips, 300)).toBeNull();
    expect(variationHook(plan, { ...folder, source: 'none' }, clips, 60_000)).toBeNull();
    expect(
      variationHook(
        { hook: { clipKey: 'gone', offsetMs: 0 } } as Parameters<typeof variationHook>[0],
        folder,
        clips,
        60_000
      )
    ).toBeNull();
  });

  it('ends the hook where the first insert starts, as inserts never overlap', () => {
    const clips = new Map<string, InsertClip>([
      ['hook', { key: 'hook', folder: 'хуки', durationMs: 20_000 }]
    ]);
    const folder = { source: 'folder' as const, durationSeconds: 4 };
    const hook = { clipKey: 'hook', reused: false, offsetMs: 0 };
    // A slot snapped to a pause a little before the hook's length.
    const snapped = { hook, placements: [placement(0, 3400, 6000, 'a')] };
    expect(variationHook(snapped, folder, clips, 60_000)).toMatchObject({ durationMs: 3400 });
    const later = { hook, placements: [placement(0, 5000, 7000, 'a')] };
    expect(variationHook(later, folder, clips, 60_000)).toMatchObject({ durationMs: 4000 });
    // An insert at the very start leaves the hook as asked, rather than no hook at all.
    const first = { hook, placements: [placement(0, 200, 1000, 'a')] };
    expect(variationHook(first, folder, clips, 60_000)).toMatchObject({ durationMs: 4000 });
  });

  it('builds run options the app accepts and refuses a clip without a grant', () => {
    const hook = { clipKey: 'h', durationMs: 3000, offsetMs: 0 };
    const placements = [placement(0, 2000, 4000, 'a'), placement(1, 6000, 8000, 'a')];
    expect(clipsOfExport({ placements, hook, music: { clipKey: 'm' } })).toEqual(['a', 'h', 'm']);
    const transfers = new Map([
      ['a', transfer],
      ['h', transfer],
      ['m', transfer]
    ]);
    const options = exportRunOptions({
      placements,
      hook,
      music: { clipKey: 'm', offsetMs: 0 },
      voiceVolume: 1,
      musicVolume: 0.2,
      captionsId: null,
      transfers
    });
    expect(options.clips.map(clip => clip.key)).toEqual(['a', 'h', 'm']);
    expect(options.crf).toBe(23);
    expect(() =>
      exportRunOptions({
        placements,
        hook,
        music: null,
        voiceVolume: 1,
        musicVolume: 0.2,
        captionsId: null,
        transfers: new Map([['a', transfer]])
      })
    ).toThrow('INSERTS_CLIP_UNAVAILABLE');
    expect(() =>
      exportRunOptions({
        placements,
        hook: null,
        music: null,
        voiceVolume: 99,
        musicVolume: 0.2,
        captionsId: null,
        transfers
      })
    ).toThrow('INSERTS_OPTIONS_INVALID');
  });

  it('names the finished files after the voiceover', () => {
    expect(exportOutputName('Озвучка 3.mp4', 1, 2, 'вставки')).toBe('Озвучка 3 — вставки 2.mp4');
    expect(exportOutputName('Озвучка 3.mov', 0, 1, 'вставки')).toBe('Озвучка 3 — вставки.mp4');
    expect(exportOutputName('.mp4', 0, 1, 'x')).toBe('video — x.mp4');
  });

  it('remembers used clips per space and drops the oldest past the limit', () => {
    const storage = new MemoryStorage();
    expect(readJournal('team', storage)).toEqual([]);
    storage.setItem('soty.inserts.journal.team', 'not json');
    expect(readJournal('team', storage)).toEqual([]);
    storage.values.clear();

    const uses = exportUses({
      placements: [placement(0, 2000, 4000, 'a')],
      hook: { clipKey: 'h', durationMs: 3000, offsetMs: 500 },
      music: { clipKey: 'm' },
      now: 10
    });
    expect(uses).toEqual([
      { key: 'a', startMs: 1000, endMs: 3000, usedAt: 10 },
      { key: 'h', startMs: 500, endMs: 3500, usedAt: 10 },
      { key: 'm', startMs: 0, endMs: 1, usedAt: 10 }
    ]);
    appendJournal('team', uses, storage);
    expect(readJournal('team', storage)).toHaveLength(3);
    expect(readJournal('other', storage)).toEqual([]);

    const many = Array.from({ length: INSERTS_JOURNAL_LIMIT }, (_, index) => ({
      key: `k${index}`,
      startMs: 0,
      endMs: 1,
      usedAt: 100 + index
    }));
    const next = appendJournal('team', many, storage);
    expect(next).toHaveLength(INSERTS_JOURNAL_LIMIT);
    expect(next.some(use => use.key === 'a')).toBe(false);
  });

  it('runs at most the given number of jobs at once and keeps their order', async () => {
    let running = 0;
    let peak = 0;
    const results = await mapLimited([5, 1, 3, 2], 2, async value => {
      running += 1;
      peak = Math.max(peak, running);
      // Yields instead of a timer: the jobs still overlap, and the suite waits on nothing.
      for (let step = 0; step < value; step += 1) await Promise.resolve();
      running -= 1;
      return value * 10;
    });
    expect(results).toEqual([50, 10, 30, 20]);
    expect(peak).toBe(2);
    expect(await mapLimited([], 4, async () => 1)).toEqual([]);
  });
});

describe('inserts library folders', () => {
  const row = (id: string, kind: TeamMaterialRow['kind'] = 'video') =>
    ({ id, name: `${id}.mp4`, kind }) as TeamMaterialRow;

  const client = (pages: TeamMaterialRow[][], durations: Record<string, number | null>) => {
    const listFolderPage = vi.fn(
      async (_team: string, input: { after?: FolderPage['next'] }): Promise<FolderPage> => {
        const index = input.after ? Number(input.after.id) : 0;
        return {
          rows: pages[index] ?? [],
          total: pages.flat().length,
          next: index + 1 < pages.length ? { sortKey: '', id: String(index + 1) } : null
        };
      }
    );
    const value: LibraryClient = {
      listFolderPage,
      getMaterialNote: vi.fn(async (_team: string, id: string) =>
        id === 'a' ? 'брати після 6 сек, найкращий хук' : null
      ),
      materialUrl: vi.fn(async (_team: string, id: string) => `https://cdn.test/${id}`),
      mediaDuration: vi.fn(async (url: string) => durations[url.split('/').pop() ?? ''] ?? null)
    };
    return { value, listFolderPage };
  };

  it('reads every page, keeps playable clips and reads hints from notes', async () => {
    const { value, listFolderPage } = client(
      [
        [row('a'), row('pic', 'image')],
        [row('b'), row('broken')]
      ],
      { a: 12_000.4, b: 8000, broken: null }
    );
    const onClip = vi.fn();
    const folder = await loadLibraryFolder({
      client: value,
      teamId: 'team',
      folderId: 'f1',
      folderName: 'гроші',
      accept: isClipRow,
      onClip
    });
    expect(listFolderPage).toHaveBeenCalledTimes(2);
    expect(folder.truncated).toBe(false);
    expect(folder.unreadable).toBe(1);
    expect(onClip).toHaveBeenCalledTimes(3);
    expect(folder.clips.map(entry => entry.clip.key)).toEqual(['a', 'b']);
    expect(folder.clips[0]).toMatchObject({
      name: 'a.mp4',
      url: 'https://cdn.test/a',
      clip: { folder: 'гроші', durationMs: 12_000, hints: { startMs: 6000, hook: true } }
    });
    expect(folder.clips[1].clip.hints).toBeUndefined();
  });

  it('stops at the limit and says the folder had more', async () => {
    const { value, listFolderPage } = client([[row('a'), row('b')], [row('c')]], {
      a: 1000,
      b: 1000,
      c: 1000
    });
    const folder = await loadLibraryFolder({
      client: value,
      teamId: 'team',
      folderId: 'f1',
      folderName: 'x',
      accept: isClipRow,
      limit: 1
    });
    expect(folder.truncated).toBe(true);
    expect(folder.clips).toHaveLength(1);
    expect(listFolderPage).toHaveBeenCalledTimes(1);
  });

  it('stops when the job is cancelled', async () => {
    const { value } = client([[row('a')]], { a: 1000 });
    const controller = new AbortController();
    controller.abort();
    await expect(
      loadLibraryFolder({
        client: value,
        teamId: 'team',
        folderId: 'f1',
        folderName: 'x',
        accept: isClipRow,
        signal: controller.signal
      })
    ).rejects.toThrow();
  });
});

describe('what a settings change undoes', () => {
  const read: InsertsSetup = {
    ...INITIAL_SETUP,
    voice: { id: 'v', name: 'voice.mp4' },
    folders: [{ id: 'f1', name: 'pills', description: '' }],
    destination: { id: 'd', name: 'out' }
  };
  const after = (patch: Partial<InsertsSetup>) => setupImpact(read, { ...read, ...patch });

  it('reads again when what is read changes', () => {
    expect(after({ voice: { id: 'v2', name: 'other.mp4' } })).toBe('read');
    // Listening again instead of taking the space's transcript is a new reading.
    expect(after({ fresh: true })).toBe('read');
    expect(after({ folders: [] })).toBe('read');
    expect(after({ folders: [...read.folders, { id: 'f2', name: 'x', description: '' }] })).toBe(
      'read'
    );
    expect(after({ music: { id: 'm', name: 'music' } })).toBe('read');
    expect(after({ hook: { ...read.hook, source: 'folder' } })).toBe('read');
    expect(after({ hook: { ...read.hook, folder: { id: 'h', name: 'hooks' } } })).toBe('read');
  });

  it('keeps the reading and asks for a new plan when only the plan changes', () => {
    expect(after({ folders: [{ ...read.folders[0], description: 'pharmacy' }] })).toBe('plan');
    expect(after({ wish: 'pills 70' })).toBe('plan');
    expect(after({ timing: { ...read.timing, everySeconds: 7 } })).toBe('plan');
    expect(after({ variations: 3 })).toBe('plan');
    expect(after({ zoom: 'none' })).toBe('plan');
    expect(after({ rememberAcrossJobs: false })).toBe('plan');
    expect(after({ hook: { ...read.hook, durationSeconds: 5 } })).toBe('plan');
  });

  it('undoes nothing for the hook line or where to save', () => {
    expect(after({ hook: { ...read.hook, text: 'Doctors won’t tell you' } })).toBeNull();
    expect(after({ destination: { id: 'd2', name: 'elsewhere' } })).toBeNull();
    expect(after({ destination: null })).toBeNull();
  });

  it('names what is still missing before reading, without the destination', () => {
    expect(missingToRead(INITIAL_SETUP)).toEqual(['insertsMissingVoice', 'insertsMissingFolders']);
    expect(missingToRead({ ...read, destination: null })).toEqual([]);
    expect(missingToRead({ ...read, hook: { ...read.hook, source: 'folder' } })).toEqual([
      'insertsMissingHook'
    ]);
  });

  it('starts the inserts after the hook, which is laid over the voiceover', () => {
    const hook = { ...read.hook, source: 'folder' as const, durationSeconds: 4 };
    expect(slotTiming({ timing: read.timing, hook }).leadInSeconds).toBe(4);
    expect(slotTiming({ timing: { ...read.timing, leadInSeconds: 6 }, hook }).leadInSeconds).toBe(
      6
    );
    expect(slotTiming({ timing: read.timing, hook: { ...hook, source: 'none' } })).toBe(
      read.timing
    );
  });

  it('renews the plan key only after a refunded failure the server closed the key for', () => {
    expect(Object.keys(PLAN_REFUNDED).sort()).toEqual([
      'MODEL_OUTPUT_REJECTED',
      'MODEL_UNAVAILABLE'
    ]);
    expect(PLAN_REFUNDED.INSUFFICIENT_CREDITS).toBeUndefined();
    expect(PLAN_REFUNDED.IDEMPOTENCY_CONFLICT).toBeUndefined();
  });
});
