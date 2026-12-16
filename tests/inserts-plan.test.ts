import { describe, expect, it } from 'vitest';
import {
  DEFAULT_INSERTS_SETTINGS,
  DEFAULT_INSERT_TIMING,
  INSERTS_MIN_SLOT_MS,
  adjustInsertPlacement,
  removeInsertPlacement,
  rerollInsertPlacement,
  type InsertPlacement,
  allocateInsertFolders,
  apportion,
  buildInsertSlots,
  INSERTS_SYSTEM_PROMPT,
  folderCovers,
  insertHookPool,
  insertsAnswerFolderNames,
  insertsPlanChoices,
  insertsPlanUserMessage,
  mergeClipHints,
  parseClipNote,
  parseInsertsAiPlan,
  pickHookClip,
  pickInsertClips,
  planInsertsVariations,
  usableWindow,
  type InsertClip,
  type InsertFolder,
  type InsertSlot,
  type InsertWord
} from '../packages/shared/src/inserts.js';

/** A word every 400 ms, 300 ms long: a steady voiceover with a gap between every word. */
function steadyWords(durationMs: number): InsertWord[] {
  const words: InsertWord[] = [];
  for (let at = 200, n = 1; at + 300 < durationMs; at += 400, n++) {
    words.push({ text: `w${n}`, startMs: at, endMs: at + 300 });
  }
  return words;
}

const folders: InsertFolder[] = [{ name: 'Гроші' }, { name: 'ліки' }, { name: 'еротика' }];

function clipsOf(folder: string, count: number, durationMs = 5000): InsertClip[] {
  return Array.from({ length: count }, (_, i) => ({
    key: `${folder}/clip${i + 1}.mp4`,
    folder,
    durationMs
  }));
}

describe('buildInsertSlots', () => {
  it('places a fixed-length insert every N seconds without overlap', () => {
    const slots = buildInsertSlots(steadyWords(30_000), 30_000, DEFAULT_INSERT_TIMING);
    expect(slots.length).toBeGreaterThanOrEqual(5);
    for (const [i, slot] of slots.entries()) {
      expect(slot.index).toBe(i);
      expect(slot.endMs - slot.startMs).toBeGreaterThanOrEqual(600);
      expect(slot.endMs - slot.startMs).toBeLessThanOrEqual(3_000 + 800);
      if (i > 0) expect(slot.startMs).toBeGreaterThanOrEqual(slots[i - 1]!.endMs);
      expect(slot.endMs).toBeLessThanOrEqual(30_000);
    }
    expect(slots[0]!.phrase).toMatch(/w\d/);
  });

  it('is the same for the same seed and varies with it in random mode', () => {
    const settings = { ...DEFAULT_INSERT_TIMING, mode: 'random' as const };
    const words = steadyWords(40_000);
    const a = buildInsertSlots(words, 40_000, settings, 7);
    expect(buildInsertSlots(words, 40_000, settings, 7)).toEqual(a);
    expect(buildInsertSlots(words, 40_000, settings, 8)).not.toEqual(a);
  });

  it('marks full-length slots to be fitted to the clip', () => {
    const slots = buildInsertSlots(steadyWords(20_000), 20_000, {
      ...DEFAULT_INSERT_TIMING,
      mode: 'full'
    });
    expect(slots.length).toBeGreaterThan(0);
    expect(slots.every(slot => slot.fitToClip)).toBe(true);
  });

  it('returns nothing for a video too short to hold an insert', () => {
    expect(buildInsertSlots([], 500, DEFAULT_INSERT_TIMING)).toEqual([]);
  });
});

describe('parseInsertsAiPlan', () => {
  it('keeps listed folders whatever their case and drops invented ones', () => {
    const plan = parseInsertsAiPlan(
      {
        slots: [
          { index: 0, folder: 'гроші', kind: 'theme' },
          { index: 1, folder: 'Space cats', kind: 'theme' },
          { index: 1, folder: 'ліки', kind: 'theme' },
          { index: 9, folder: 'ліки', kind: 'theme' }
        ],
        wish: [
          { folder: 'ЕРОТИКА', share: 70 },
          { folder: 'ліки', share: 30 },
          { folder: 'nothing', share: 10 }
        ]
      },
      folders,
      3
    );
    expect(plan.slots).toEqual([
      { index: 0, folder: 'Гроші', kind: 'theme' },
      { index: 1, folder: '', kind: 'fill' }
    ]);
    expect(plan.wish).toEqual([
      { folder: 'еротика', share: 70 },
      { folder: 'ліки', share: 30 }
    ]);
  });

  it('keeps a slot the wish placed, but only with a listed folder', () => {
    const plan = parseInsertsAiPlan(
      {
        slots: [
          { index: 0, folder: 'ліки', kind: 'placed' },
          { index: 1, folder: 'Space cats', kind: 'placed' }
        ],
        wish: []
      },
      folders,
      2
    );
    expect(plan.slots).toEqual([
      { index: 0, folder: 'ліки', kind: 'placed' },
      { index: 1, folder: '', kind: 'fill' }
    ]);
  });

  it('survives garbage', () => {
    expect(parseInsertsAiPlan('nope', folders, 3)).toEqual({ slots: [], wish: [] });
    expect(parseInsertsAiPlan(null, folders, 3)).toEqual({ slots: [], wish: [] });
  });
});

describe('folders inside folders', () => {
  const tree: InsertFolder[] = [
    { name: 'Вставки / Природа / Гори' },
    { name: 'Вставки / Природа / Море' },
    { name: 'Вставки / Місто' }
  ];

  it('reads an answer naming a parent as all the folders under it', () => {
    const plan = parseInsertsAiPlan(
      {
        slots: [
          { index: 0, folder: 'природа', kind: 'placed' },
          { index: 1, folder: 'Вставки/Природа / гори', kind: 'theme' },
          { index: 2, folder: 'Природа / Ліс', kind: 'theme' }
        ],
        wish: [
          { folder: 'Вставки / Природа', share: 0.6 },
          { folder: 'Місто', share: 0.4 }
        ]
      },
      tree,
      3
    );
    expect(plan.slots).toEqual([
      { index: 0, folder: 'Природа', kind: 'placed' },
      { index: 1, folder: 'Вставки / Природа / Гори', kind: 'theme' },
      // Not a folder of this job: no pick, the slot is filler.
      { index: 2, folder: '', kind: 'fill' }
    ]);
    expect(plan.wish).toEqual([
      { folder: 'Вставки / Природа', share: 0.6 },
      { folder: 'Місто', share: 0.4 }
    ]);
    expect(folderCovers('Природа', 'Вставки / Природа / Море')).toBe(true);
    expect(folderCovers('Природа / Море', 'Вставки / Природа / Гори')).toBe(false);
    expect(folderCovers('Вставки / Місто', 'Вставки')).toBe(false);
  });

  it('draws a parent’s inserts from every folder under it, as one pool', () => {
    const slots: InsertSlot[] = Array.from({ length: 4 }, (_, index) => ({
      index,
      startMs: index * 5000,
      endMs: index * 5000 + 3000,
      phrase: '',
      fitToClip: false
    }));
    const plan = parseInsertsAiPlan(
      { slots: [], wish: [{ folder: 'Природа', share: 1 }] },
      tree,
      slots.length
    );
    const assignments = allocateInsertFolders(slots, plan, tree);
    expect(assignments.every(entry => entry.folder === 'Природа')).toBe(true);
    const clips = [
      ...clipsOf('Вставки / Природа / Гори', 2),
      ...clipsOf('Вставки / Природа / Море', 2),
      ...clipsOf('Вставки / Місто', 4)
    ];
    const { placements } = pickInsertClips(slots, assignments, clips, {
      seed: 5,
      zoom: 'none',
      history: [],
      now: 1
    });
    expect(placements).toHaveLength(4);
    expect(new Set(placements.map(entry => entry.clipKey)).size).toBe(4);
    expect(placements.every(entry => entry.clipKey.includes('Природа'))).toBe(true);
    // Another clip for one of them comes from the same pool too.
    const rerolled = rerollInsertPlacement(placements, 0, clips, { seed: 9, now: 2 });
    expect(rerolled[0].clipKey).toMatch(/Природа/u);
  });

  it('tells the model that names are paths and a parent covers its subfolders', () => {
    expect(INSERTS_SYSTEM_PROMPT).toMatch(/" \/ "/u);
    expect(INSERTS_SYSTEM_PROMPT).toMatch(/answer the parent/u);
  });

  it('numbers every folder, then every parent that is not a folder itself', () => {
    expect(
      insertsPlanChoices([
        ...tree,
        { name: 'вставки/місто' },
        { name: 'Вставки', description: ' ' }
      ])
    ).toEqual([
      { name: 'Вставки / Природа / Гори', parent: false },
      { name: 'Вставки / Природа / Море', parent: false },
      { name: 'Вставки / Місто', parent: false },
      // Its own videos make it a folder: it is listed as one, not again as a parent.
      { name: 'Вставки', parent: false },
      { name: 'Вставки / Природа', parent: true }
    ]);
  });

  it('turns the numbers of an answer back into names, and drops a number not listed', () => {
    const named = insertsAnswerFolderNames(
      {
        slots: [
          { index: 0, folder: 3, kind: 'placed' },
          { index: 1, folder: 1, kind: 'theme' },
          { index: 2, folder: 9, kind: 'theme' },
          { index: 3, folder: 'Вставки / Місто', kind: 'theme' }
        ],
        wish: [{ folder: 4, share: 1 }]
      },
      tree
    );
    expect(parseInsertsAiPlan(named, tree, 4)).toEqual({
      slots: [
        { index: 0, folder: 'Вставки', kind: 'placed' },
        { index: 1, folder: 'Вставки / Природа / Море', kind: 'theme' },
        { index: 2, folder: '', kind: 'fill' },
        // Only numbers are read now: a name is no answer.
        { index: 3, folder: '', kind: 'fill' }
      ],
      wish: [{ folder: 'Вставки / Природа', share: 1 }]
    });
    expect(insertsAnswerFolderNames('nope', tree)).toBe('nope');
  });

  it('shows the model each folder with its number, and each parent as a pool', () => {
    const message = insertsPlanUserMessage({
      folders: [{ name: 'Вставки / Природа / Гори', description: 'світанок' }, ...tree.slice(2)],
      slots: [{ index: 0, phrase: 'гори' }],
      wish: ''
    });
    expect(message).toContain(
      '<folders>\n[0] Вставки / Природа / Гори: світанок\n[1] Вставки / Місто\n' +
        '[2] Вставки (everything under it)\n[3] Вставки / Природа (everything under it)\n</folders>'
    );
    expect(INSERTS_SYSTEM_PROMPT).toMatch(/by its number/u);
  });
});

describe('allocateInsertFolders', () => {
  const slots: InsertSlot[] = Array.from({ length: 12 }, (_, index) => ({
    index,
    startMs: index * 5000,
    endMs: index * 5000 + 3000,
    phrase: '',
    fitToClip: false
  }));

  it('keeps slots the wish placed and shares only the remaining filler', () => {
    const assignments = allocateInsertFolders(
      slots.slice(0, 4),
      {
        slots: [
          { index: 0, folder: 'ліки', kind: 'placed' },
          { index: 1, folder: 'Гроші', kind: 'theme' }
        ],
        wish: [{ folder: 'еротика', share: 1 }]
      },
      folders
    );
    expect(assignments).toEqual([
      { slotIndex: 0, folder: 'ліки', kind: 'wish' },
      { slotIndex: 1, folder: 'Гроші', kind: 'theme' },
      { slotIndex: 2, folder: 'еротика', kind: 'wish' },
      { slotIndex: 3, folder: 'еротика', kind: 'wish' }
    ]);
  });

  it('keeps themed slots and fills the rest in the exact wish proportions', () => {
    const assignments = allocateInsertFolders(
      slots,
      {
        slots: [
          { index: 0, folder: 'Гроші', kind: 'theme' },
          { index: 5, folder: 'Гроші', kind: 'theme' }
        ],
        wish: [
          { folder: 'еротика', share: 70 },
          { folder: 'ліки', share: 30 }
        ]
      },
      folders
    );
    expect(assignments).toHaveLength(12);
    expect(assignments.filter(a => a.kind === 'theme').map(a => a.slotIndex)).toEqual([0, 5]);
    const filler = assignments.filter(a => a.kind === 'wish');
    expect(filler).toHaveLength(10);
    expect(filler.filter(a => a.folder === 'еротика')).toHaveLength(7);
    expect(filler.filter(a => a.folder === 'ліки')).toHaveLength(3);
    // Interleaved, not seven in a row then three.
    const order = filler.map(a => a.folder).join(',');
    expect(order).not.toContain('еротика,еротика,еротика,еротика');
  });

  it('spreads filler over every folder when there is no wish', () => {
    const assignments = allocateInsertFolders(slots, { slots: [], wish: [] }, folders);
    const counts = folders.map(f => assignments.filter(a => a.folder === f.name).length);
    expect(counts.reduce((a, b) => a + b, 0)).toBe(12);
    expect(Math.max(...counts) - Math.min(...counts)).toBeLessThanOrEqual(1);
  });
});

describe('apportion', () => {
  it('always adds up to the total', () => {
    expect(apportion([70, 30], 10)).toEqual([7, 3]);
    expect(apportion([1, 1, 1], 10).reduce((a, b) => a + b, 0)).toBe(10);
    expect(apportion([2, 1], 0)).toEqual([0, 0]);
  });
});

describe('clip picking', () => {
  const slots: InsertSlot[] = Array.from({ length: 4 }, (_, index) => ({
    index,
    startMs: index * 5000,
    endMs: index * 5000 + 3000,
    phrase: '',
    fitToClip: false
  }));
  const assignments = slots.map(slot => ({
    slotIndex: slot.index,
    folder: 'ліки',
    kind: 'wish' as const
  }));

  it('does not repeat a clip within one video while unused ones remain', () => {
    const { placements } = pickInsertClips(slots, assignments, clipsOf('ліки', 4), {
      seed: 3,
      zoom: 'alternate',
      history: [],
      now: 1
    });
    expect(new Set(placements.map(p => p.clipKey)).size).toBe(4);
    expect(placements.map(p => p.zoom)).toEqual(['in', 'out', 'in', 'out']);
  });

  it('gives a second variation the clips the first did not use', () => {
    const [first, second] = planInsertsVariations({
      slots,
      assignments,
      clips: clipsOf('ліки', 8),
      hooks: [],
      settings: { ...DEFAULT_INSERTS_SETTINGS, variations: 2, memory: 'job' },
      journal: [],
      now: 1
    });
    const a = new Set(first!.placements.map(p => p.clipKey));
    const b = second!.placements.map(p => p.clipKey);
    expect(b.some(key => a.has(key))).toBe(false);
  });

  it('ends an insert with a clip shorter than its slot', () => {
    const { placements } = pickInsertClips(
      slots.slice(0, 1),
      assignments.slice(0, 1),
      clipsOf('ліки', 1, 1000),
      { seed: 1, zoom: 'none', history: [], now: 1 }
    );
    expect(placements[0]!.loop).toBe(false);
    expect(placements[0]!.endMs - placements[0]!.startMs).toBe(1000);
    expect(placements[0]!.zoom).toBe('none');
  });
});

describe('hook', () => {
  it('rotates hooks so the next variation opens differently', () => {
    const hooks = clipsOf('хуки', 2);
    const first = pickHookClip(hooks, [], 1);
    const second = pickHookClip(
      hooks,
      [{ key: first!.clip.key, startMs: 0, endMs: 3000, usedAt: 1 }],
      1
    );
    expect(second!.clip.key).not.toBe(first!.clip.key);
    expect(second!.reused).toBe(false);
  });

  it('draws hooks from the hooks folder and from clips whose note calls them a hook', () => {
    const hooks = clipsOf('хуки', 2);
    const noted = { ...clipsOf('гроші', 1)[0]!, hints: { hook: true } };
    const plain = clipsOf('ліки', 1);
    const pool = insertHookPool(hooks, [noted, ...plain, { ...hooks[0]!, hints: { hook: true } }]);
    expect(pool.map(clip => clip.key)).toEqual([
      'хуки/clip1.mp4',
      'хуки/clip2.mp4',
      'гроші/clip1.mp4'
    ]);
  });

  it('has no setting that moves the voiceover: a hook only covers its start', () => {
    expect(Object.keys(DEFAULT_INSERTS_SETTINGS.hook).sort()).toEqual([
      'durationSeconds',
      'path',
      'source',
      'text'
    ]);
  });
});

describe('insertsPlanUserMessage', () => {
  it('puts folders, phrases and the wish in their own sections', () => {
    const message = insertsPlanUserMessage({
      folders: [{ name: 'гроші', description: 'купюри, гаманці' }],
      slots: [{ index: 0, phrase: 'я заробив перші гроші' }],
      wish: 'еротика 70 / медичні 30'
    });
    expect(message).toContain('<folders>');
    expect(message).toContain('гроші');
    expect(message).toContain('я заробив перші гроші');
    expect(message).toContain('еротика 70 / медичні 30');
  });

  it('tells the model where each slot starts, so a wish can name a time', () => {
    const message = insertsPlanUserMessage({
      folders: [{ name: 'ліки' }],
      slots: [
        { index: 0, phrase: 'на початку', atSeconds: 1.5 },
        { index: 1, phrase: 'без часу' }
      ],
      wish: 'без еротики перші 5 с'
    });
    expect(message).toContain('0 (1.5 s): на початку');
    expect(message).toContain('1: без часу');
  });
});

describe('notes as hints', () => {
  it('reads the phrases buyers actually write', () => {
    expect(parseClipNote('брати після 6сєк')).toEqual({ startMs: 6000 });
    expect(parseClipNote('не брати перші 10 сек')).toEqual({ startMs: 10_000 });
    expect(parseClipNote('from 0:12 until 0:40')).toEqual({ startMs: 12_000, endMs: 40_000 });
    expect(parseClipNote('Найкращий хук')).toEqual({ hook: true });
    expect(parseClipNote('не хук')).toBeUndefined();
    expect(parseClipNote('можна використати по декілька разів')).toEqual({ reusable: true });
    expect(parseClipNote('не використовувати')).toEqual({ avoid: true });
    expect(parseClipNote('лікар у халаті')).toBeUndefined();
    expect(parseClipNote(undefined)).toBeUndefined();
  });

  it('lets the clip note override its folder note', () => {
    expect(mergeClipHints({ startMs: 2000, reusable: true }, { startMs: 6000 })).toEqual({
      startMs: 6000,
      reusable: true
    });
    expect(mergeClipHints(undefined, undefined)).toBeUndefined();
  });

  const slot = (index: number): InsertSlot => ({
    index,
    startMs: index * 5000,
    endMs: index * 5000 + 3000,
    phrase: '',
    fitToClip: false
  });
  const assign = (index: number) => ({ slotIndex: index, folder: 'ліки', kind: 'wish' as const });

  it('cuts only from the part a note allows', () => {
    const clip: InsertClip = {
      key: 'ліки/a.mp4',
      folder: 'ліки',
      durationMs: 20_000,
      hints: { startMs: 6000, endMs: 12_000 }
    };
    expect(usableWindow(clip)).toEqual({ startMs: 6000, endMs: 12_000 });
    for (let seed = 1; seed < 20; seed += 1) {
      const { placements } = pickInsertClips([slot(0)], [assign(0)], [clip], {
        seed,
        zoom: 'none',
        history: [],
        now: 1
      });
      expect(placements[0]!.clipOffsetMs).toBeGreaterThanOrEqual(6000);
      expect(placements[0]!.clipOffsetMs + 3000).toBeLessThanOrEqual(12_000);
    }
  });

  it('cuts a reusable long clip several times before repeating a short one', () => {
    const long: InsertClip = {
      key: 'ліки/long.mp4',
      folder: 'ліки',
      durationMs: 30 * 60_000,
      hints: { reusable: true }
    };
    const short: InsertClip = { key: 'ліки/short.mp4', folder: 'ліки', durationMs: 4000 };
    const slots = [0, 1, 2, 3].map(slot);
    const { placements } = pickInsertClips(slots, [0, 1, 2, 3].map(assign), [long, short], {
      seed: 5,
      zoom: 'none',
      history: [],
      now: 1
    });
    expect(placements.filter(p => p.clipKey === long.key).length).toBeGreaterThanOrEqual(3);
    const pieces = placements.filter(p => p.clipKey === long.key).map(p => p.clipOffsetMs);
    expect(new Set(pieces).size).toBe(pieces.length);
  });

  it('skips a clip marked not to use while its folder has others', () => {
    const clips: InsertClip[] = [
      { key: 'ліки/bad.mp4', folder: 'ліки', durationMs: 5000, hints: { avoid: true } },
      { key: 'ліки/good.mp4', folder: 'ліки', durationMs: 5000 }
    ];
    const { placements } = pickInsertClips([slot(0)], [assign(0)], clips, {
      seed: 1,
      zoom: 'none',
      history: [],
      now: 1
    });
    expect(placements[0]!.clipKey).toBe('ліки/good.mp4');
  });

  it('opens with a clip whose note calls it a hook, from its own start point', () => {
    const clips: InsertClip[] = [
      ...clipsOf('ліки', 3),
      {
        key: 'ліки/hook.mp4',
        folder: 'гроші',
        durationMs: 9000,
        hints: { hook: true, startMs: 2000 }
      }
    ];
    const [plan] = planInsertsVariations({
      slots: [slot(0)],
      assignments: [assign(0)],
      clips,
      hooks: [],
      settings: {
        ...DEFAULT_INSERTS_SETTINGS,
        hook: { ...DEFAULT_INSERTS_SETTINGS.hook, source: 'folder' }
      },
      journal: [],
      now: 1
    });
    expect(plan!.hook).toEqual({ clipKey: 'ліки/hook.mp4', reused: false, offsetMs: 2000 });
  });
});

describe('hook and inserts together', () => {
  it('does not show the hook clip again as an insert in the same video', () => {
    const clips: InsertClip[] = [
      { key: 'ліки/hook.mp4', folder: 'ліки', durationMs: 9000, hints: { hook: true } },
      { key: 'ліки/other.mp4', folder: 'ліки', durationMs: 9000 }
    ];
    const slot: InsertSlot = { index: 0, startMs: 0, endMs: 3000, phrase: '', fitToClip: false };
    for (let seed = 1; seed < 10; seed += 1) {
      const [plan] = planInsertsVariations({
        slots: [slot],
        assignments: [{ slotIndex: 0, folder: 'ліки', kind: 'wish' }],
        clips,
        hooks: [],
        settings: {
          ...DEFAULT_INSERTS_SETTINGS,
          seed,
          hook: { ...DEFAULT_INSERTS_SETTINGS.hook, source: 'folder' }
        },
        journal: [],
        now: 1
      });
      expect(plan!.hook?.clipKey).toBe('ліки/hook.mp4');
      expect(plan!.placements[0]!.clipKey).toBe('ліки/other.mp4');
    }
  });
});

describe('what already stands on the timeline', () => {
  const hooks = clipsOf('hooks', 3, 9000);
  const music = clipsOf('музика', 3, 60_000);
  const slot: InsertSlot = { index: 0, startMs: 4000, endMs: 7000, phrase: '', fitToClip: false };
  const plan = (standing: Parameters<typeof planInsertsVariations>[0]['standing'], pool = hooks) =>
    planInsertsVariations({
      slots: [slot],
      assignments: [{ slotIndex: 0, folder: 'гроші', kind: 'wish' }],
      clips: clipsOf('гроші', 4),
      hooks: pool,
      music,
      settings: {
        ...DEFAULT_INSERTS_SETTINGS,
        seed: 3,
        hook: { ...DEFAULT_INSERTS_SETTINGS.hook, source: 'folder' },
        music: { ...DEFAULT_INSERTS_SETTINGS.music, enabled: true }
      },
      journal: [],
      now: 1,
      standing
    })[0]!;

  it('keeps the hook and the music that stand, with where they start, when the folders still have them', () => {
    const made = plan([
      {
        hook: { clipKey: 'hooks/clip3.mp4', offsetMs: 1234 },
        music: { clipKey: 'музика/clip2.mp4', offsetMs: 777 }
      }
    ]);
    expect(made.hook).toMatchObject({ clipKey: 'hooks/clip3.mp4', offsetMs: 1234 });
    expect(made.music).toMatchObject({ clipKey: 'музика/clip2.mp4', offsetMs: 777 });
  });

  it('does not show the standing hook clip again as an insert', () => {
    const made = plan(
      [{ hook: { clipKey: 'hooks/clip1.mp4', offsetMs: 0 }, music: null }],
      [
        ...hooks,
        { key: 'гроші/clip1.mp4', folder: 'гроші', durationMs: 5000, hints: { hook: true } }
      ]
    );
    expect(made.hook?.clipKey).toBe('hooks/clip1.mp4');
    expect(made.placements.every(entry => entry.clipKey !== made.hook?.clipKey)).toBe(true);
  });

  it('picks another hook and another track when the standing clip is no longer in the folder', () => {
    const made = plan([
      {
        hook: { clipKey: 'hooks/gone.mp4', offsetMs: 500 },
        music: { clipKey: 'музика/gone.mp4', offsetMs: 500 }
      }
    ]);
    expect(hooks.map(clip => clip.key)).toContain(made.hook?.clipKey);
    expect(music.map(clip => clip.key)).toContain(made.music?.clipKey);
    expect(made.hook?.offsetMs).not.toBe(500);
  });

  it('plans the inserts as the slots say, whatever stands', () => {
    const made = plan([{ hook: { clipKey: 'hooks/clip2.mp4', offsetMs: 0 }, music: null }]);
    expect(made.placements.map(entry => [entry.startMs, entry.endMs])).toEqual([[4000, 7000]]);
  });
});

describe('background music', () => {
  it('gives each variation its own track while the folder has them', () => {
    const music = clipsOf('музика', 2, 60_000);
    const plans = planInsertsVariations({
      slots: [],
      assignments: [],
      clips: clipsOf('гроші', 6),
      hooks: [],
      music,
      settings: {
        ...DEFAULT_INSERTS_SETTINGS,
        variations: 3,
        music: { ...DEFAULT_INSERTS_SETTINGS.music, enabled: true }
      },
      journal: [],
      now: 1
    });
    const tracks = plans.map(plan => plan.music?.clipKey);
    expect(new Set(tracks.slice(0, 2)).size).toBe(2);
    expect(plans[2].music?.reused).toBe(true);
    expect(plans.every(plan => plan.uses.some(use => use.key === plan.music?.clipKey))).toBe(true);
  });

  it('adds no music when it is off', () => {
    const plans = planInsertsVariations({
      slots: [],
      assignments: [],
      clips: [],
      hooks: [],
      music: clipsOf('музика', 2),
      settings: DEFAULT_INSERTS_SETTINGS,
      journal: [],
      now: 1
    });
    expect(plans[0].music).toBeNull();
  });
});

describe('timeline edits', () => {
  const placement = (slotIndex: number, startMs: number, endMs: number, clipKey: string) =>
    ({
      slotIndex,
      startMs,
      endMs,
      folder: 'гроші',
      kind: 'wish',
      clipKey,
      clipOffsetMs: 0,
      loop: false,
      reused: false,
      zoom: 'in'
    }) satisfies InsertPlacement;
  const timeline = [
    placement(0, 1000, 4000, 'гроші/clip1.mp4'),
    placement(1, 6000, 9000, 'гроші/clip2.mp4'),
    placement(2, 11_000, 14_000, 'гроші/clip3.mp4')
  ];

  it('deletes one insert', () => {
    expect(removeInsertPlacement(timeline, 1).map(p => p.slotIndex)).toEqual([0, 2]);
  });

  it('rerolls an insert into another clip of its folder, not one its neighbours use', () => {
    const next = rerollInsertPlacement(timeline, 1, clipsOf('гроші', 4), { seed: 3, now: 5 });
    const rerolled = next.find(p => p.slotIndex === 1)!;
    expect(rerolled.clipKey).toBe('гроші/clip4.mp4');
    expect(rerolled).toMatchObject({ startMs: 6000, endMs: 9000, zoom: 'in', folder: 'гроші' });
    expect(next.filter(p => p.slotIndex !== 1)).toEqual(timeline.filter(p => p.slotIndex !== 1));
  });

  it('rerolls a single-clip folder into another piece of the same clip', () => {
    const only = [{ key: 'гроші/clip2.mp4', folder: 'гроші', durationMs: 60_000 }];
    const next = rerollInsertPlacement(timeline, 1, only, { seed: 3, now: 5 });
    const rerolled = next.find(p => p.slotIndex === 1)!;
    expect(rerolled.clipKey).toBe('гроші/clip2.mp4');
    expect(rerolled.clipOffsetMs).not.toBe(0);
  });

  it('moves an insert but stops at its neighbours and the end of the video', () => {
    const clip = { key: 'гроші/clip2.mp4', folder: 'гроші', durationMs: 20_000 };
    const moved = adjustInsertPlacement(
      timeline,
      1,
      { startMs: 9000, endMs: 12_000 },
      { videoMs: 20_000, clip }
    );
    expect(moved[1]).toMatchObject({ startMs: 8000, endMs: 11_000 });
    const back = adjustInsertPlacement(
      timeline,
      1,
      { startMs: 0, endMs: 3000 },
      { videoMs: 20_000, clip }
    );
    expect(back[1]).toMatchObject({ startMs: 4000, endMs: 7000 });
  });

  it('keeps an insert after the hook, as after a neighbour', () => {
    const clip = { key: 'гроші/clip1.mp4', folder: 'гроші', durationMs: 20_000 };
    const early = adjustInsertPlacement(
      timeline,
      0,
      { startMs: 0, endMs: 3000 },
      { videoMs: 20_000, clip, floorMs: 2500 }
    );
    expect(early[0]).toMatchObject({ startMs: 2500 });
  });

  it('stretches an insert only as far as its clip allows', () => {
    const short = { key: 'гроші/clip2.mp4', folder: 'гроші', durationMs: 4000 };
    const stretched = adjustInsertPlacement(
      timeline,
      1,
      { startMs: 6000, endMs: 10_500 },
      { videoMs: 20_000, clip: short }
    );
    expect(stretched[1]).toMatchObject({ startMs: 6000, endMs: 10_000 });
    const tooShort = adjustInsertPlacement(
      timeline,
      1,
      { startMs: 6000, endMs: 6100 },
      { videoMs: 20_000, clip: short }
    );
    expect(tooShort[1]).toEqual(timeline[1]);
    expect(INSERTS_MIN_SLOT_MS).toBeGreaterThan(100);
  });
});
