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
  activeGroups,
  appendJournal,
  clipBudgets,
  clipsOfExport,
  distinctFolderNames,
  evenSide,
  exportOutputName,
  exportRunOptions,
  exportUses,
  groupName,
  groupsOf,
  insertsPlanFailure,
  isClipRow,
  isMusicRow,
  mapLimited,
  missingToRead,
  newJobKey,
  stablePlanKey,
  readJournal,
  setupImpact,
  slotTiming,
  variationHook,
  type InsertsGroup,
  type InsertsRoot,
  type InsertsSetup
} from '../apps/web/src/inserts/job';
import {
  INSERTS_SCAN_DEPTH,
  loadLibraryFolder,
  loadLibraryTree,
  scanLibraryTree,
  type LibraryClient
} from '../apps/web/src/inserts/library';
import type { SpaceClipFacts } from '../apps/web/src/api/space-storage';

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

  it('derives the same plan key from the same inputs, a new one from a salt', async () => {
    const inputs = { team: 't', call: { wish: 'a', variations: 2 } };
    const key = await stablePlanKey(inputs);
    expect(key).toMatch(/^[A-Za-z0-9_-]{8,100}$/);
    expect(await stablePlanKey({ ...inputs })).toBe(key);
    expect(await stablePlanKey({ ...inputs, call: { wish: 'b', variations: 2 } })).not.toBe(key);
    expect(await stablePlanKey(inputs, 'salt')).not.toBe(key);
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
    expect(folder.clips.map(entry => entry.key)).toEqual(['a', 'b']);
    expect(folder.clips[0]).toMatchObject({
      name: 'a.mp4',
      folder: 'гроші',
      durationMs: 12_000,
      hints: { startMs: 6000, hook: true }
    });
    expect(folder.clips[1].hints).toBeUndefined();
  });

  describe('with the facts call', () => {
    const facts = (id: string, patch: Partial<SpaceClipFacts> = {}): SpaceClipFacts => ({
      id,
      contentId: id.padEnd(64, '0'),
      name: `${id}.mp4`,
      durationMs: 5000,
      width: 1080,
      height: 1920,
      note: null,
      ...patch
    });

    it('asks once for the whole folder and reads no file in the browser', async () => {
      const { value } = client([[row('a'), row('b')], [row('c')]], {});
      value.clipFacts = vi.fn(async (_team: string, ids: readonly string[]) =>
        ids.map(id => facts(id, id === 'a' ? { note: 'брати після 6 сек' } : {}))
      );
      const folder = await loadLibraryFolder({
        client: value,
        teamId: 'team',
        folderId: 'f1',
        folderName: 'x',
        accept: isClipRow
      });
      expect(value.clipFacts).toHaveBeenCalledTimes(1);
      expect(value.materialUrl).not.toHaveBeenCalled();
      expect(value.mediaDuration).not.toHaveBeenCalled();
      expect(value.getMaterialNote).not.toHaveBeenCalled();
      expect(folder.clips).toHaveLength(3);
      expect(folder.clips[0]).toMatchObject({
        key: 'a',
        width: 1080,
        height: 1920,
        hints: { startMs: 6000 }
      });
    });

    it('measures in the browser only the files with no recorded length', async () => {
      const { value } = client([[row('a'), row('b')]], { b: 7000 });
      value.clipFacts = vi.fn(async (_team: string, ids: readonly string[]) =>
        ids.map(id => facts(id, id === 'b' ? { durationMs: null, note: 'note' } : {}))
      );
      const folder = await loadLibraryFolder({
        client: value,
        teamId: 'team',
        folderId: 'f1',
        folderName: 'x',
        accept: isClipRow
      });
      expect(value.mediaDuration).toHaveBeenCalledTimes(1);
      // The note came with the facts: it is not asked for again.
      expect(value.getMaterialNote).not.toHaveBeenCalled();
      expect(folder.clips.map(entry => [entry.key, entry.durationMs])).toEqual([
        ['a', 5000],
        ['b', 7000]
      ]);
    });

    it('reads every file the old way when the server has no such call', async () => {
      const { value } = client([[row('a'), row('b')]], { a: 4000, b: 6000 });
      value.clipFacts = vi.fn(async () => null);
      const folder = await loadLibraryFolder({
        client: value,
        teamId: 'team',
        folderId: 'f1',
        folderName: 'x',
        accept: isClipRow
      });
      expect(folder.clips.map(entry => entry.durationMs)).toEqual([4000, 6000]);
      expect(value.getMaterialNote).toHaveBeenCalledTimes(2);
    });

    it('asks once more for a file that gave no length, and leaves it out only after two refusals', async () => {
      vi.useFakeTimers();
      try {
        const { value } = client([[row('a'), row('b')]], {});
        const asked: Record<string, number> = {};
        value.mediaDuration = vi.fn(async (url: string) => {
          const id = url.split('/').pop() ?? '';
          asked[id] = (asked[id] ?? 0) + 1;
          // «a» answers the second time; «b» never does.
          return id === 'a' && asked[id] > 1 ? 6000 : null;
        });
        value.clipFacts = vi.fn(async (_team: string, ids: readonly string[]) =>
          ids.map(id => facts(id, { durationMs: null }))
        );
        const loading = loadLibraryFolder({
          client: value,
          teamId: 'team',
          folderId: 'f1',
          folderName: 'x',
          accept: isClipRow
        });
        await vi.advanceTimersByTimeAsync(2000);
        const folder = await loading;
        expect(asked).toEqual({ a: 2, b: 2 });
        expect(folder.clips.map(entry => [entry.key, entry.durationMs])).toEqual([['a', 6000]]);
        expect(folder.unreadable).toBe(1);
      } finally {
        vi.useRealTimers();
      }
    });

    it('counts a file the server no longer has as unreadable', async () => {
      const { value } = client([[row('a'), row('b')]], {});
      value.clipFacts = vi.fn(async () => [facts('a')]);
      const folder = await loadLibraryFolder({
        client: value,
        teamId: 'team',
        folderId: 'f1',
        folderName: 'x',
        accept: isClipRow
      });
      expect(folder.clips.map(entry => entry.key)).toEqual(['a']);
      expect(folder.unreadable).toBe(1);
    });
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

const group = (id: string, path: string[], patch: Partial<InsertsGroup> = {}): InsertsGroup => ({
  id,
  path,
  clips: 3,
  description: '',
  off: false,
  ...patch
});
const root = (id: string, groups: InsertsGroup[] | null): InsertsRoot => ({
  id,
  name: id,
  groups,
  capped: false
});

describe('what a settings change undoes', () => {
  const read: InsertsSetup = {
    ...INITIAL_SETUP,
    voice: { id: 'v', name: 'voice.mp4' },
    folders: [root('f1', [group('f1', ['pills']), group('g2', ['pills', 'blue'])])],
    destination: { id: 'd', name: 'out' }
  };
  const withGroup = (patch: Partial<InsertsGroup>) => [
    {
      ...read.folders[0],
      groups: [{ ...read.folders[0].groups![0], ...patch }, read.folders[0].groups![1]]
    }
  ];
  const after = (patch: Partial<InsertsSetup>) => setupImpact(read, { ...read, ...patch });

  it('reads again when what is read changes', () => {
    expect(after({ voice: { id: 'v2', name: 'other.mp4' } })).toBe('read');
    // Listening again instead of taking the space's transcript is a new reading.
    expect(after({ fresh: true })).toBe('read');
    expect(after({ folders: [] })).toBe('read');
    expect(after({ folders: [...read.folders, root('f2', null)] })).toBe('read');
    // A folder left out is not read; taking it back in is a reading again.
    expect(after({ folders: withGroup({ off: true }) })).toBe('read');
    expect(after({ music: { id: 'm', name: 'music' } })).toBe('read');
    expect(after({ hook: { ...read.hook, source: 'folder' } })).toBe('read');
    expect(after({ hook: { ...read.hook, folder: { id: 'h', name: 'hooks' } } })).toBe('read');
  });

  it('keeps the reading and asks for a new plan when only the plan changes', () => {
    expect(after({ folders: withGroup({ description: 'pharmacy' }) })).toBe('plan');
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
    // Still being searched: not missing yet. Searched and empty, or all left out: missing.
    expect(missingToRead({ ...read, folders: [root('f1', null)] })).toEqual([]);
    expect(missingToRead({ ...read, folders: [root('f1', [])] })).toEqual([
      'insertsMissingFolders'
    ]);
    expect(
      missingToRead({ ...read, folders: [root('f1', [group('f1', ['pills'], { off: true })])] })
    ).toEqual(['insertsMissingFolders']);
  });

  it('starts the inserts after the hook, which is laid over the voiceover', () => {
    const hook = { ...read.hook, source: 'folder' as const, durationSeconds: 4 };
    expect(slotTiming({ timing: read.timing, hook }).leadInSeconds).toBe(
      4 + read.timing.leadInSeconds
    );
    expect(slotTiming({ timing: { ...read.timing, leadInSeconds: 6 }, hook }).leadInSeconds).toBe(
      10
    );
    expect(slotTiming({ timing: read.timing, hook: { ...hook, source: 'none' } })).toBe(
      read.timing
    );
  });

  it('renews the plan key only when the server says the old one is spent', () => {
    expect(insertsPlanFailure('MODEL_UNAVAILABLE', { refunded: true })).toEqual({
      copy: 'insertsPlanUnavailable',
      freshKey: true
    });
    expect(insertsPlanFailure('MODEL_OUTPUT_REJECTED', { refunded: true })).toEqual({
      copy: 'insertsPlanRejected',
      freshKey: true
    });
    expect(insertsPlanFailure('KEY_REUSED')).toEqual({ copy: null, freshKey: true });
    // Nothing said to be refunded: no word of a refund, and the key stays for the server to settle.
    for (const code of ['MODEL_UNAVAILABLE', 'MODEL_OUTPUT_REJECTED'])
      for (const details of [undefined, null, {}, { refunded: false }])
        expect(insertsPlanFailure(code, details)).toEqual({
          copy: 'insertsPlanUnavailableRetry',
          freshKey: false
        });
    expect(insertsPlanFailure('IDEMPOTENCY_CONFLICT')).toEqual({
      copy: 'insertsPlanBusy',
      freshKey: false
    });
    expect(insertsPlanFailure('INSUFFICIENT_CREDITS')).toEqual({ copy: null, freshKey: false });
    expect(insertsPlanFailure(null)).toEqual({ copy: null, freshKey: false });
  });
});

describe('folders under a picked folder', () => {
  it('lists a group once when two picks reach it, with the first pick', () => {
    const nature = root('nature', [group('n', ['Nature']), group('m', ['Nature', 'Mountains'])]);
    const mountains = root('m', [group('m', ['Mountains']), group('s', ['Mountains', 'Snow'])]);
    expect(groupsOf([nature, mountains]).map(entry => entry.path.join(' / '))).toEqual([
      'Nature',
      'Nature / Mountains',
      'Mountains / Snow'
    ]);
    expect(groupsOf([nature, root('later', null)])).toHaveLength(2);
    const off = root('nature', [
      group('n', ['Nature'], { off: true }),
      group('m', ['Nature', 'M'])
    ]);
    expect(activeGroups([off]).map(entry => entry.id)).toEqual(['m']);
  });

  it('names a group by its path, tidily, and shortens a long one from the start', () => {
    expect(groupName(['Природа', ' Гори ', 'Світанок  над   морем'])).toBe(
      'Природа / Гори / Світанок над морем'
    );
    expect(groupName(['Clips'])).toBe('Clips');
    expect(groupName(['', 'x'])).toBe('— / x');
    const long = groupName(['a'.repeat(60), 'b'.repeat(40), 'c'.repeat(40)]);
    expect(long).toBe(`… / ${'b'.repeat(40)} / ${'c'.repeat(40)}`);
    // Room for " (2)" stays, so the plan function never cuts a name the page knows.
    expect(groupName(['x'.repeat(500)]).length).toBe(114);
    expect(
      distinctFolderNames([groupName(['x'.repeat(500)]), groupName(['x'.repeat(500)])])[1].length
    ).toBeLessThanOrEqual(120);
  });

  it('shares the clip budget out: small groups bring all, large ones split the rest', () => {
    expect(clipBudgets([3, 200, 200], 100, 120)).toEqual([3, 49, 48]);
    expect(clipBudgets([3, 5], 400, 120)).toEqual([3, 5]);
    expect(clipBudgets([500], 400, 120)).toEqual([120]);
    expect(clipBudgets([], 400, 120)).toEqual([]);
    const many = clipBudgets(
      Array.from({ length: 60 }, () => 50),
      400,
      120
    );
    expect(many.reduce((sum, count) => sum + count, 0)).toBe(400);
    expect(Math.min(...many)).toBeGreaterThanOrEqual(6);
  });
});

describe('searching a picked folder', () => {
  const video = (id: string) => ({ id, name: `${id}.mp4`, kind: 'video' }) as TeamMaterialRow;
  const folder = (id: string, name = id) =>
    ({ id: `row-${id}`, driveFileId: id, name, kind: 'folder' }) as TeamMaterialRow;

  /** A space as folder id → its pages of rows. */
  const tree = (folders: Record<string, TeamMaterialRow[][]>) => {
    const listFolderPage = vi.fn(
      async (
        _team: string,
        input: { parentFolderId: string | null; after?: FolderPage['next']; signal?: AbortSignal }
      ): Promise<FolderPage> => {
        input.signal?.throwIfAborted();
        const pages = folders[input.parentFolderId ?? ''] ?? [[]];
        const index = input.after ? Number(input.after.id) : 0;
        return {
          rows: pages[index] ?? [],
          total: pages.flat().length,
          next: index + 1 < pages.length ? { sortKey: '', id: String(index + 1) } : null
        };
      }
    );
    const client: LibraryClient = {
      listFolderPage,
      getMaterialNote: vi.fn(async () => null),
      materialUrl: vi.fn(async (_team: string, id: string) => `https://cdn.test/${id}`),
      mediaDuration: vi.fn(async () => 4000)
    };
    return { client, listFolderPage };
  };

  it('finds every folder with clips at any depth, over pages, and passes empty ones by', async () => {
    const { client } = tree({
      root: [
        [video('r1'), folder('nature', 'Природа')],
        [folder('empty'), folder('city', 'Місто')]
      ],
      nature: [[folder('mountains', 'Гори'), { id: 'pic', kind: 'image' } as TeamMaterialRow]],
      mountains: [[video('m1')], [video('m2'), folder('dawn', 'Світанок')]],
      dawn: [[video('d1')]],
      empty: [[folder('deeper')]],
      city: [[video('c1'), video('c2')]]
    });
    const progress = vi.fn();
    const result = await scanLibraryTree({
      client,
      teamId: 'team',
      root: { id: 'root', name: 'Вставки' },
      accept: isClipRow,
      onProgress: progress
    });
    expect(result.capped).toBe(false);
    expect(result.groups.map(entry => [entry.path.join(' / '), entry.clips])).toEqual([
      ['Вставки', 1],
      ['Вставки / Місто', 2],
      ['Вставки / Природа / Гори', 2],
      ['Вставки / Природа / Гори / Світанок', 1]
    ]);
    expect(result.groups[2].id).toBe('mountains');
    expect(progress).toHaveBeenLastCalledWith(4, 6);
  });

  it('opens a folder reached twice once', async () => {
    const { client, listFolderPage } = tree({
      root: [[folder('a'), folder('a')]],
      a: [[video('x'), folder('root')]]
    });
    const result = await scanLibraryTree({
      client,
      teamId: 'team',
      root: { id: 'root', name: 'R' },
      accept: isClipRow
    });
    expect(result.groups.map(entry => entry.id)).toEqual(['a']);
    expect(listFolderPage).toHaveBeenCalledTimes(2);
  });

  it('stops at the depth and group limits and says so', async () => {
    const chain: Record<string, TeamMaterialRow[][]> = {};
    for (let depth = 0; depth <= INSERTS_SCAN_DEPTH + 2; depth += 1)
      chain[`d${depth}`] = [[video(`v${depth}`), folder(`d${depth + 1}`)]];
    const deep = await scanLibraryTree({
      client: tree(chain).client,
      teamId: 'team',
      root: { id: 'd0', name: 'd0' },
      accept: isClipRow
    });
    expect(deep.groups).toHaveLength(INSERTS_SCAN_DEPTH);
    expect(deep.capped).toBe(true);

    const wide = await scanLibraryTree({
      client: tree({
        root: [Array.from({ length: 5 }, (_, index) => folder(`f${index}`))],
        ...Object.fromEntries(
          Array.from({ length: 5 }, (_, index) => [`f${index}`, [[video(`v${index}`)]]])
        )
      }).client,
      teamId: 'team',
      root: { id: 'root', name: 'root' },
      accept: isClipRow,
      maxGroups: 3
    });
    expect(wide.groups).toHaveLength(3);
    expect(wide.capped).toBe(true);
  });

  it('stops when cancelled', async () => {
    const controller = new AbortController();
    const { client } = tree({ root: [[folder('a')]], a: [[video('x')]] });
    const listing = scanLibraryTree({
      client,
      teamId: 'team',
      root: { id: 'root', name: 'R' },
      accept: isClipRow,
      signal: controller.signal,
      onProgress: () => undefined
    });
    controller.abort();
    await expect(listing).rejects.toThrow();
  });

  it('reads hooks or music from a folder and all under it, as one pool within the limit', async () => {
    const { client } = tree({
      hooks: [[video('h1'), folder('more')]],
      more: [[video('h2'), video('h3'), video('h4')]]
    });
    const pool = await loadLibraryTree({
      client,
      teamId: 'team',
      root: { id: 'hooks', name: 'Hooks' },
      folderName: '__hooks',
      accept: isClipRow,
      limit: 3
    });
    expect(pool.clips.map(entry => entry.key).sort()).toEqual(['h1', 'h2', 'h3']);
    expect(pool.clips.every(entry => entry.folder === '__hooks')).toBe(true);
    expect(pool.truncated).toBe(true);
  });

  it('asks for the facts of the whole pool in one call, not one per folder', async () => {
    const { client } = tree({
      hooks: [[video('h1'), folder('more'), folder('other')]],
      more: [[video('h2'), video('h3')]],
      other: [[video('h4')]]
    });
    client.clipFacts = vi.fn(async (_team: string, ids: readonly string[]) =>
      ids.map(id => ({
        id,
        contentId: null,
        name: id,
        durationMs: 3000,
        width: null,
        height: null,
        note: null
      }))
    );
    const pool = await loadLibraryTree({
      client,
      teamId: 'team',
      root: { id: 'hooks', name: 'Hooks' },
      folderName: '__hooks',
      accept: isClipRow,
      limit: 10
    });
    expect(client.clipFacts).toHaveBeenCalledTimes(1);
    expect(pool.clips).toHaveLength(4);
  });
});
