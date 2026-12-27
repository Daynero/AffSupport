import { describe, expect, it } from 'vitest';
import {
  AGENT_CAPABILITIES,
  SPACE_FOLDER_CAPABILITY,
  SPACE_FOLDER_FILES,
  parseSpaceFolderBoard,
  parseSpaceFolderCommand,
  parseSpaceFolderConnect,
  parseSpaceFolderPass,
  parseSpaceFolderPrepare,
  type SpaceFolder,
  type SpaceFolderBoard
} from '../packages/shared/src/index.js';
import { advertisedCapabilities } from '../apps/agent/src/server/capabilities.js';
import { capabilities } from '../apps/agent/src/platform/platform.js';

const TEAM = '6f1c2a7e-3b54-4c1d-9a02-1d6f0c5b7e11';
const PERSON = 'b2b0a3d4-91c7-4f0e-8d55-0a9e7c3f2b22';
const ITEM = '0c9d8e7f-6a5b-4c3d-8e1f-2a3b4c5d6e33';
const HASH = 'a'.repeat(64);

const folder: SpaceFolder = {
  team: TEAM,
  person: PERSON,
  name: 'Soty – Space',
  phase: 'on',
  why: null,
  listed: 12,
  total: 12,
  connection: 'good',
  down: false,
  since: 1_800_000_000_000,
  unsent: 1,
  problems: 1,
  files: [{ id: '__fp/fs/docID(7)', name: 'a.mp4', fraction: null, problem: 'QUOTA' }],
  storage: { used: 5, kept: 2, free: 90, space: 40, limit: 'auto', whole: false, refused: null },
  power: false,
  questions: [{ group: 'g1', files: 190, until: null, folder: null, catalogs: 0 }],
  notices: [
    {
      kind: 'returned',
      number: 3,
      entries: [
        { item: ITEM, name: 'b.mp4', reason: 'inUse', names: ['C'], newItem: null, newName: null }
      ]
    }
  ]
};
const board: SpaceFolderBoard = {
  version: 1,
  folders: [folder],
  aside: [{ team: TEAM, person: PERSON, files: 3 }],
  gone: [{ team: TEAM, person: PERSON, why: 'other-person', safe: true }],
  failed: null
};
const plain = (value: object) => JSON.parse(JSON.stringify(value)) as object;

describe('the capability', () => {
  it('is not advertised until a native host says it serves folders', () => {
    expect(AGENT_CAPABILITIES).toContain(SPACE_FOLDER_CAPABILITY);
    expect(advertisedCapabilities()).not.toContain(SPACE_FOLDER_CAPABILITY);
    expect(advertisedCapabilities({ ...capabilities(), spaceFolder: true })).toContain(
      SPACE_FOLDER_CAPABILITY
    );
  });
});

describe('the state', () => {
  it('comes through whole', () => {
    expect(parseSpaceFolderBoard(plain(board))).toEqual(board);
  });

  it('is unknown, and not empty, when a folder in it cannot be read', () => {
    const phase = { ...folder, phase: 'moving' };
    expect(parseSpaceFolderBoard({ ...board, folders: [phase] })).toBeNull();
    expect(parseSpaceFolderBoard({ ...board, version: 2 })).toBeNull();
    expect(parseSpaceFolderBoard(null)).toBeNull();
  });

  it('never says everything is sent above a file that is not', () => {
    const said = parseSpaceFolderBoard({ ...board, folders: [{ ...folder, unsent: 0 }] });
    expect(said?.folders[0]?.unsent).toBe(1);
  });

  it('keeps the rest when one row cannot be read, and no more rows than agreed', () => {
    const many = Array.from({ length: SPACE_FOLDER_FILES + 5 }, (_, n) => ({
      id: `f${n}`,
      name: `${n}.mp4`,
      fraction: 7,
      problem: ''
    }));
    const files = [{ id: 'no name' }, ...many];
    const said = parseSpaceFolderBoard({
      ...board,
      folders: [{ ...folder, unsent: 900, files }]
    })?.folders[0];
    expect(said?.files).toHaveLength(SPACE_FOLDER_FILES);
    expect(said?.files[0]).toEqual({ id: 'f0', name: '0.mp4', fraction: 1, problem: null });
    expect(said?.unsent).toBe(900);
  });

  it('counts the problems past the last row, and never fewer than the rows show', () => {
    const said = (about: object) =>
      parseSpaceFolderBoard({ ...board, folders: [{ ...folder, ...about }] })?.folders[0];
    expect(said({ unsent: 900, problems: 73 })).toMatchObject({ unsent: 900, problems: 73 });
    expect(said({ unsent: 900, problems: 0 })).toMatchObject({ unsent: 900, problems: 1 });
    expect(said({ unsent: 900, problems: undefined })).toMatchObject({ problems: 1 });
    expect(said({ unsent: 2, problems: 73 })).toMatchObject({ unsent: 73, problems: 73 });
  });

  it('says why a folder is gone only as far as it is known', () => {
    const [gone] = board.gone;
    const said = (about: object) => parseSpaceFolderBoard({ ...plain(board), ...about })?.gone;
    expect(said({ gone: undefined })).toEqual([]);
    expect(said({ gone: [{ ...gone, why: 'moved' }, { ...gone, team: 'x' }, gone] })).toEqual([
      gone
    ]);
    // Files are not called safe on a guess.
    expect(said({ gone: [{ ...gone, safe: undefined }] })).toEqual([{ ...gone, safe: false }]);
    const why = (value: unknown) =>
      parseSpaceFolderBoard({ ...board, folders: [{ ...folder, why: value }] })?.folders[0]?.why;
    expect([why('other-person'), why('moved'), why(undefined)]).toEqual([
      'other-person',
      null,
      null
    ]);
  });

  it('reads the reason of a newer program as the plain one', () => {
    const [notice] = folder.notices;
    const entries = [{ ...notice!.entries[0], reason: 'eclipse' }];
    const said = parseSpaceFolderBoard({
      ...board,
      folders: [{ ...folder, notices: [{ ...notice, entries }] }]
    });
    expect(said?.folders[0]?.notices[0]?.entries[0]?.reason).toBe('kept');
  });
});

describe('turning on', () => {
  it('takes only what the server takes', () => {
    const pass = { installation: 'mac-0001', hostHash: HASH, tokenHash: HASH };
    expect(parseSpaceFolderPass({ ...pass, token: 'never' })).toEqual(pass);
    expect(parseSpaceFolderPass({ ...pass, tokenHash: 'A'.repeat(64) })).toBeNull();
    expect(parseSpaceFolderPrepare({ team: TEAM, person: PERSON })).toEqual({
      team: TEAM,
      person: PERSON
    });
    expect(parseSpaceFolderPrepare({ team: TEAM })).toBeNull();
    const connect = { team: TEAM, person: PERSON, space: 'S', expiresAt: '2027-03-24T00:00:00Z' };
    expect(parseSpaceFolderConnect(connect)).toEqual(connect);
    expect(parseSpaceFolderConnect({ ...connect, expiresAt: 'soon' })).toBeNull();
  });
});

describe('commands', () => {
  const to = { team: TEAM, person: PERSON };
  it.each([
    { action: 'show' },
    { action: 'show', file: '__fp/fs/docID(7)' },
    { action: 'show', item: ITEM },
    { action: 'show-aside' },
    { action: 'close-gone' },
    { action: 'retry', file: 'f1' },
    { action: 'answer', group: 'g1', answer: 'delete', shown: 190 },
    { action: 'dismiss', kind: 'returned', number: 3 },
    { action: 'dismiss', kind: 'replaced', number: 1, item: ITEM },
    { action: 'limit', limit: '50' },
    { action: 'keep-whole', on: true },
    { action: 'free-up' },
    { action: 'turn-off', when: 'aside' },
    { action: 'stay' }
  ])('$action passes as it was written', act => {
    expect(parseSpaceFolderCommand({ ...to, ...act })).toEqual({ ...to, ...act });
    expect(parseSpaceFolderCommand({ person: PERSON, ...act })).toBeNull();
    expect(parseSpaceFolderCommand({ team: TEAM, ...act })).toBeNull();
  });

  it('«Вийти» is about every folder of the person', () => {
    expect(parseSpaceFolderCommand({ person: PERSON, action: 'sign-out' })).toEqual({
      person: PERSON,
      action: 'sign-out'
    });
  });

  it.each([
    { action: 'answer', group: 'g1', answer: 'delete' },
    { action: 'answer', group: 'g1', answer: 'yes', shown: 1 },
    { action: 'turn-off' },
    { action: 'limit', limit: 50 },
    { action: 'show', item: 'f1' },
    { action: 'show', item: ITEM, file: 'f1' },
    { action: 'erase' }
  ])('nothing is guessed: $action', act => {
    expect(parseSpaceFolderCommand({ ...to, ...act })).toBeNull();
  });
});
