import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { describeRequiring, requirePath } from './support/requires.js';

/**
 * A guard on the `space-core` group in apps/web/vite.config.ts (090).
 *
 * The group gathers the space's small modules into one file. A group takes every module its
 * pattern names, whoever imports it, so a careless addition fails where no test of the code looks:
 *
 * - a module that the sign-in screen also wants pulls the whole chunk into the entry's static
 *   closure, and every visitor downloads the space's code before signing in;
 * - a module that belongs to one of the explorer's lazy pieces empties that piece into the
 *   chunk, and what was fetched on the first right-click is fetched on the first screen.
 *
 * Neither breaks anything a person can see. Both are a larger first download. A third way is
 * loud but late: a module that a chunk below this one imports back closes a circle of static
 * imports, which can throw on load in the built app alone.
 */

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(root, 'apps/web/dist');
const MANIFEST = path.join(DIST, '.vite/manifest.json');

type Entry = {
  file: string;
  name?: string;
  imports?: string[];
  dynamicImports?: string[];
  isEntry?: boolean;
  isDynamicEntry?: boolean;
};

/** The explorer's pieces that are fetched on a person's action, not with the first screen. */
const LAZY_PIECES = [
  'src/team/catalog/TrashView.tsx',
  'src/team/explorer/ExplorerSelection.tsx',
  'src/team/explorer/ExplorerBackgroundMenu.tsx',
  'src/team/explorer/UploadConflictDialog.tsx',
  'src/team/explorer/UploadVideoQuestion.tsx',
  // The cleaner of files (073), wanted by a clean download alone.
  'src/team/materials/clean-bytes.ts'
];

/** What the space draws at once: the shell and the explorer inside it. */
const FIRST_SCREEN = [
  'src/team/workspace/WorkspaceShell.tsx',
  'src/team/explorer/ExplorerShell.tsx'
];

function staticClosure(manifest: Record<string, Entry>, roots: string[]): Set<string> {
  const seen = new Set<string>();
  const pending = [...roots];
  while (pending.length) {
    const key = pending.pop()!;
    if (seen.has(key)) continue;
    seen.add(key);
    pending.push(...(manifest[key]?.imports ?? []));
  }
  return seen;
}

describeRequiring(requirePath('apps/web/dist/assets', MANIFEST), 'the space-core chunk', () => {
  const read = () => JSON.parse(readFileSync(MANIFEST, 'utf8')) as Record<string, Entry>;
  const groupKeys = (manifest: Record<string, Entry>) =>
    Object.keys(manifest).filter(key => manifest[key]!.name === 'space-core');

  it('is one file, and the space draws with it', () => {
    const manifest = read();
    const group = groupKeys(manifest);
    expect(group).toHaveLength(1);
    // A guard on the guard: a group nothing loads would pass every check below.
    expect(staticClosure(manifest, FIRST_SCREEN).has(group[0]!)).toBe(true);
  });

  it('stays out of what a visitor downloads before signing in', () => {
    const manifest = read();
    const entries = Object.keys(manifest).filter(key => manifest[key]!.isEntry);
    expect(entries.length).toBeGreaterThan(0);
    const beforeSignIn = staticClosure(manifest, entries);
    expect(groupKeys(manifest).filter(key => beforeSignIn.has(key))).toEqual([]);
  });

  it('is never what an import on demand asks for', () => {
    // A module fetched on demand from inside the group brings the group and all it imports:
    // sign-out, which clears two of the explorer's memories, would download the space's code.
    const manifest = read();
    const [group] = groupKeys(manifest);
    const askers = Object.keys(manifest).filter(key =>
      (manifest[key]!.dynamicImports ?? []).includes(group!)
    );
    expect(askers).toEqual([]);
  });

  it('is in no circle of static imports', () => {
    // Two chunks that import each other load in an order nobody chose; a binding read while
    // the other half is still loading throws only in the built app, never in a test or in dev.
    const manifest = read();
    const [group] = groupKeys(manifest);
    const below = staticClosure(manifest, manifest[group!]?.imports ?? []);
    expect(below.has(group!)).toBe(false);
  });

  it("leaves the explorer's lazy pieces files of their own, off the first screen", () => {
    const manifest = read();
    const firstScreen = staticClosure(manifest, FIRST_SCREEN);
    for (const piece of LAZY_PIECES) {
      expect(manifest[piece]?.isDynamicEntry, `${piece} is a chunk of its own`).toBe(true);
      expect(firstScreen.has(piece), `${piece} rides with the first screen`).toBe(false);
    }
  });
});

/**
 * The same rules for the groups added after `space-core`: `space-small` (the space's mid-size
 * shared modules) and `app-entry` (the entry's own small modules), and under each the leaves they
 * and their neighbours read, `space-leaves` and `first-leaves`. The space's two must stay out of
 * what a visitor downloads before signing in; the entry's two are the opposite, they must be in it.
 * Neither may be what an import on demand asks for, nor sit in a circle of static imports.
 */
describeRequiring(
  requirePath('apps/web/dist/assets', MANIFEST),
  'the space and entry groups',
  () => {
    const read = () => JSON.parse(readFileSync(MANIFEST, 'utf8')) as Record<string, Entry>;
    const groups = [
      { name: 'space-small', inEntry: false },
      { name: 'space-leaves', inEntry: false },
      { name: 'app-entry', inEntry: true },
      { name: 'first-leaves', inEntry: true },
      // What the entry's lazy seams stand on; a lazy chunk that shares half of it must not split it.
      { name: 'tool-registry', inEntry: true },
      // The signed-in page's own, not a space's: what it keeps awake for updates and news.
      { name: 'page-watch', inEntry: false, drawnBy: ['src/ProtectedSoty.tsx'] }
    ];

    for (const { name, inEntry, drawnBy = FIRST_SCREEN } of groups) {
      it(`${name} is one file, ${inEntry ? 'in' : 'outside'} the entry's closure, and its screen draws with it`, () => {
        const manifest = read();
        const group = Object.keys(manifest).filter(key => manifest[key]!.name === name);
        expect(group).toHaveLength(1);
        const entries = Object.keys(manifest).filter(key => manifest[key]!.isEntry);
        expect(staticClosure(manifest, entries).has(group[0]!)).toBe(inEntry);
        expect(staticClosure(manifest, drawnBy).has(group[0]!)).toBe(true);
      });

      it(`${name} is never what an import on demand asks for, and is in no circle`, () => {
        const manifest = read();
        const [group] = Object.keys(manifest).filter(key => manifest[key]!.name === name);
        const askers = Object.keys(manifest).filter(key =>
          (manifest[key]!.dynamicImports ?? []).includes(group!)
        );
        expect(askers).toEqual([]);
        const below = staticClosure(manifest, manifest[group!]?.imports ?? []);
        expect(below.has(group!)).toBe(false);
      });
    }

    it('what a space as a folder shares with the first screen is no chunk of its own', () => {
      // Each one was, and cost everybody's first screen a request and its wrapping: 640 B in all.
      const names = Object.values(read()).map(({ name }) => name);
      for (const shared of [
        'ChunkFailedWindow',
        'recoverable-lazy',
        'sign-out-gate',
        'useFolderMac'
      ])
        expect(names, shared).not.toContain(shared);
    });
  }
);
