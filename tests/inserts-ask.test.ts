import { describe, expect, it } from 'vitest';
import {
  clipLabels,
  INSERTS_CLIP_LABELS,
  insertsAnswerFolderNames,
  insertsPlanChoices,
  insertsPlanUserMessage,
  parseInsertsAiPlan
} from '../packages/shared/src/inserts-ask.js';
import { folderCovers, type InsertFolder } from '../packages/shared/src/inserts.js';

const folders: InsertFolder[] = [{ name: 'Гроші' }, { name: 'ліки' }, { name: 'еротика' }];
const NOTHING = { parts: [], wish: [], without: [] };

describe('the answer of the model', () => {
  it('keeps listed folders whatever their case and drops invented ones', () => {
    const plan = parseInsertsAiPlan(
      {
        parts: [
          { first: 2, last: 2, folder: 'Space cats', also: [], kind: 'theme' },
          { first: 0, last: 1, folder: 'гроші', also: ['ліки', 'cats', 'Гроші'], kind: 'theme' },
          { first: 9, last: 12, folder: 'ліки', kind: 'theme' }
        ],
        wish: [
          { folder: 'ЕРОТИКА', share: 70 },
          { folder: 'ліки', share: 30 },
          { folder: 'nothing', share: 10 },
          { folder: 'Гроші', share: -1 }
        ]
      },
      folders,
      3
    );
    expect(plan.parts).toEqual([
      { first: 0, last: 1, folder: 'Гроші', also: ['ліки'], kind: 'theme' },
      { first: 2, last: 2, folder: '', kind: 'fill' }
    ]);
    expect(plan.wish).toEqual([
      { folder: 'еротика', share: 70 },
      { folder: 'ліки', share: 30 }
    ]);
  });

  it('gives every phrase to one part, the first that speaks of it', () => {
    const parts = [
      { first: 0, last: 3, folder: 'ліки', kind: 'theme' },
      { first: 2, last: 6, folder: 'Гроші', kind: 'theme' },
      { first: 4, last: 5, folder: 'еротика', kind: 'theme' },
      { first: 8, last: 99, folder: 'еротика', kind: 'fill' }
    ];
    expect(
      parseInsertsAiPlan({ parts }, folders, 10).parts.map(({ first, last }) => [first, last])
    ).toEqual([
      [0, 3],
      [4, 6],
      [8, 9]
    ]);
  });

  it('keeps what the wish placed and what it keeps out, only with a listed folder', () => {
    const plan = parseInsertsAiPlan(
      {
        parts: [
          { first: 0, last: 0, folder: 'ліки', kind: 'placed' },
          { first: 1, last: 1, folder: 'Space cats', kind: 'placed' }
        ],
        without: [
          { folder: 'еротика', first: 0, last: 99 },
          { folder: 'ліки', first: 1, last: 0 },
          { folder: 'Space cats', first: 0, last: 1 },
          { folder: 'Гроші', first: 'soon', last: 'late' }
        ]
      },
      folders,
      2
    );
    expect(plan.parts).toEqual([
      { first: 0, last: 0, folder: 'ліки', kind: 'placed' },
      { first: 1, last: 1, folder: '', kind: 'fill' }
    ]);
    expect(plan.without).toEqual([{ folder: 'еротика', first: 0, last: 1 }]);
  });

  it('survives garbage', () => {
    for (const value of [
      'nope',
      null,
      7,
      { parts: [{ folder: 'ліки' }], wish: [null], without: {} }
    ])
      expect(parseInsertsAiPlan(value, folders, 3)).toEqual(NOTHING);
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
        parts: [
          { first: 0, last: 0, folder: 'природа', kind: 'placed' },
          { first: 1, last: 1, folder: 'Вставки/Природа / гори', kind: 'theme' },
          { first: 2, last: 2, folder: 'Природа / Ліс', kind: 'theme' }
        ],
        wish: [
          { folder: 'Вставки / Природа', share: 0.6 },
          { folder: 'Місто', share: 0.4 }
        ]
      },
      tree,
      3
    );
    expect(plan.parts).toEqual([
      { first: 0, last: 0, folder: 'Природа', kind: 'placed' },
      { first: 1, last: 1, folder: 'Вставки / Природа / Гори', kind: 'theme' },
      // Not a folder of this job: no pick, the rhythm decides.
      { first: 2, last: 2, folder: '', kind: 'fill' }
    ]);
    expect(plan.wish).toEqual([
      { folder: 'Вставки / Природа', share: 0.6 },
      { folder: 'Місто', share: 0.4 }
    ]);
    expect(folderCovers('Природа', 'Вставки / Природа / Море')).toBe(true);
    expect(folderCovers('Природа / Море', 'Вставки / Природа / Гори')).toBe(false);
    expect(folderCovers('Вставки / Місто', 'Вставки')).toBe(false);
  });

  it('numbers every folder, then every parent that is not a folder itself', () => {
    expect(
      insertsPlanChoices([
        ...tree,
        { name: 'вставки/місто' },
        { name: 'Вставки', description: ' ' }
      ])
    ).toEqual([
      { name: 'Вставки / Природа / Гори', note: '', parent: false },
      { name: 'Вставки / Природа / Море', note: '', parent: false },
      { name: 'Вставки / Місто', note: '', parent: false },
      // Its own videos make it a folder: it is listed as one, not again as a parent.
      { name: 'Вставки', note: '', parent: false },
      { name: 'Вставки / Природа', note: '', parent: true }
    ]);
  });

  it('turns the numbers of an answer back into names, and drops a number not listed', () => {
    const named = insertsAnswerFolderNames(
      {
        parts: [
          { first: 0, last: 0, about: 'intro', folders: [3], fit: 'wished' },
          { first: 1, last: 1, about: 'the sea', folders: [1, 0, 9], fit: 'shows' },
          { first: 2, last: 2, about: 'cats', folders: [9], fit: 'shows' },
          { first: 3, last: 3, about: 'a street', folders: ['Вставки / Місто'], fit: 'shows' },
          { first: 4, last: 4, about: 'a walk', folders: [2], fit: 'near' },
          { first: 5, last: 5, about: 'hurry', folders: [], fit: 'nothing' }
        ],
        wish: [{ folder: 4, share: 1 }],
        without: [{ folder: 2, first: 0, last: 1 }]
      },
      tree
    );
    const sea = { folder: 'Вставки / Природа / Море', also: ['Вставки / Природа / Гори'] };
    expect(parseInsertsAiPlan(named, tree, 6)).toEqual({
      parts: [
        { first: 0, last: 0, folder: 'Вставки', kind: 'placed', about: 'intro' },
        { first: 1, last: 1, ...sea, kind: 'theme', about: 'the sea' },
        { first: 2, last: 2, folder: '', kind: 'fill', about: 'cats' },
        // Only numbers are read: a name is no answer.
        { first: 3, last: 3, folder: '', kind: 'fill', about: 'a street' },
        // What only has to do with the words is not a picture of them.
        { first: 4, last: 4, folder: 'Вставки / Місто', kind: 'near', about: 'a walk' },
        { first: 5, last: 5, folder: '', kind: 'fill', about: 'hurry' }
      ],
      wish: [{ folder: 'Вставки / Природа', share: 1 }],
      without: [{ folder: 'Вставки / Місто', first: 0, last: 1 }]
    });
    expect(insertsAnswerFolderNames('nope', tree)).toBe('nope');
  });
});

describe('what the model is sent', () => {
  it('shows each folder with its number, each phrase with its second, and the wish', () => {
    const message = insertsPlanUserMessage({
      folders: [
        { name: 'Вставки / Природа / Гори', description: 'світанок', clips: ['вершина', 'ліс'] },
        { name: 'Вставки / Місто' }
      ],
      phrases: [
        { text: 'я заробив перші гроші', atSeconds: 1.5 },
        { text: 'і поїхав у гори', atSeconds: 4 }
      ],
      wish: ' місто 70 / природа 30 '
    });
    expect(message).toBe(
      '<folders>\n[0] Вставки / Природа / Гори: світанок; clips: вершина, ліс\n[1] Вставки / Місто\n' +
        '[2] Вставки (everything under it)\n[3] Вставки / Природа (everything under it)\n' +
        '</folders>\n\n' +
        '<voiceover>\n0 (1.5 s): я заробив перші гроші\n1 (4 s): і поїхав у гори\n</voiceover>\n\n' +
        '<wish>місто 70 / природа 30</wish>'
    );
  });

  it('says which language the person reads, and only one Soty speaks', () => {
    const asked = { folders: [{ name: 'Місто' }], phrases: [], wish: '' };
    expect(insertsPlanUserMessage({ ...asked, aboutIn: 'uk' })).toMatch(
      /<\/wish>\n\n<about-language>Ukrainian<\/about-language>$/u
    );
    for (const aboutIn of [undefined, 'xx', 'constructor', '</about-language>'])
      expect(insertsPlanUserMessage({ ...asked, aboutIn })).toMatch(/<\/wish>$/u);
  });

  it('names the clips by what tells them apart, and says nothing of names that tell nothing', () => {
    expect(
      clipLabels([
        'гроші_долари-в-руках_005_compressed.mp4',
        'гроші_долари-купа_006_compressed.mp4',
        'гроші_долари-купа_007_compressed.mp4'
      ])
    ).toEqual(['долари-в-руках', 'долари-купа']);
    expect(clipLabels(['IMG_2031.MOV', 'VID 20260101.mp4', '9f2c.mp4'])).toEqual([]);
    const many = clipLabels(
      Array.from({ length: 26 }, (_, at) => `scene ${String.fromCharCode(97 + at).repeat(4)}.mp4`)
    );
    expect(many).toHaveLength(INSERTS_CLIP_LABELS);
    expect(many[0]).toBe('aaaa');
    expect(many.at(-1)! > 'ssss').toBe(true);
  });
});
