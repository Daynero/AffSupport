import { describe, expect, it } from 'vitest';
import {
  INSERTS_SYSTEM_PROMPT,
  insertsAnswerFolderNames,
  insertsPlanChoices,
  insertsPlanUserMessage,
  parseInsertsAiPlan
} from '../packages/shared/src/inserts-ask.js';
import { folderCovers, type InsertFolder } from '../packages/shared/src/inserts.js';

const folders: InsertFolder[] = [{ name: 'Гроші' }, { name: 'ліки' }, { name: 'еротика' }];
const NOTHING = { phrases: [], wish: [], without: [] };

describe('the answer of the model', () => {
  it('keeps listed folders whatever their case and drops invented ones', () => {
    const plan = parseInsertsAiPlan(
      {
        phrases: [
          { index: 0, folder: 'гроші', kind: 'theme' },
          { index: 1, folder: 'Space cats', kind: 'theme' },
          { index: 1, folder: 'ліки', kind: 'theme' },
          { index: 9, folder: 'ліки', kind: 'theme' }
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
    expect(plan.phrases).toEqual([
      { index: 0, folder: 'Гроші', kind: 'theme' },
      { index: 1, folder: '', kind: 'fill' }
    ]);
    expect(plan.wish).toEqual([
      { folder: 'еротика', share: 70 },
      { folder: 'ліки', share: 30 }
    ]);
  });

  it('keeps what the wish placed and what it keeps out, only with a listed folder', () => {
    const plan = parseInsertsAiPlan(
      {
        phrases: [
          { index: 0, folder: 'ліки', kind: 'placed' },
          { index: 1, folder: 'Space cats', kind: 'placed' }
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
    expect(plan.phrases).toEqual([
      { index: 0, folder: 'ліки', kind: 'placed' },
      { index: 1, folder: '', kind: 'fill' }
    ]);
    expect(plan.without).toEqual([{ folder: 'еротика', first: 0, last: 1 }]);
  });

  it('survives garbage', () => {
    for (const value of ['nope', null, 7, { phrases: 'x', wish: [null], without: {} }])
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
        phrases: [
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
    expect(plan.phrases).toEqual([
      { index: 0, folder: 'Природа', kind: 'placed' },
      { index: 1, folder: 'Вставки / Природа / Гори', kind: 'theme' },
      // Not a folder of this job: no pick, the rhythm decides.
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
        phrases: [
          { index: 0, folder: 3, kind: 'placed' },
          { index: 1, folder: 1, kind: 'theme' },
          { index: 2, folder: 9, kind: 'theme' },
          { index: 3, folder: 'Вставки / Місто', kind: 'theme' }
        ],
        wish: [{ folder: 4, share: 1 }],
        without: [{ folder: 2, first: 0, last: 1 }]
      },
      tree
    );
    expect(parseInsertsAiPlan(named, tree, 4)).toEqual({
      phrases: [
        { index: 0, folder: 'Вставки', kind: 'placed' },
        { index: 1, folder: 'Вставки / Природа / Море', kind: 'theme' },
        { index: 2, folder: '', kind: 'fill' },
        // Only numbers are read: a name is no answer.
        { index: 3, folder: '', kind: 'fill' }
      ],
      wish: [{ folder: 'Вставки / Природа', share: 1 }],
      without: [{ folder: 'Вставки / Місто', first: 0, last: 1 }]
    });
    expect(insertsAnswerFolderNames('nope', tree)).toBe('nope');
  });

  it('tells the model that names are paths and a parent covers what is under it', () => {
    expect(INSERTS_SYSTEM_PROMPT).toMatch(/" \/ "/u);
    expect(INSERTS_SYSTEM_PROMPT).toMatch(/answer the parent/u);
    expect(INSERTS_SYSTEM_PROMPT).toMatch(/by its number/u);
  });
});

describe('what the model is sent', () => {
  it('shows each folder with its number, each phrase with its second, and the wish', () => {
    const message = insertsPlanUserMessage({
      folders: [
        { name: 'Вставки / Природа / Гори', description: 'світанок' },
        { name: 'Вставки / Місто' }
      ],
      phrases: [
        { text: 'я заробив перші гроші', atSeconds: 1.5 },
        { text: 'і поїхав у гори', atSeconds: 4 }
      ],
      wish: ' місто 70 / природа 30 '
    });
    expect(message).toBe(
      '<folders>\n[0] Вставки / Природа / Гори: світанок\n[1] Вставки / Місто\n' +
        '[2] Вставки (everything under it)\n[3] Вставки / Природа (everything under it)\n' +
        '</folders>\n\n' +
        '<voiceover>\n0 (1.5 s): я заробив перші гроші\n1 (4 s): і поїхав у гори\n</voiceover>\n\n' +
        '<wish>місто 70 / природа 30</wish>'
    );
  });
});
