import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { describeRequiring, requirePath } from './support/requires.js';

/**
 * A guard on the preload filter in apps/web/vite.config.ts (entryPreloadPlugin, 096).
 *
 * The filter shortens the `__vite__mapDeps` lists Vite writes into chunks, on the claim that
 * what it leaves out is fetched some other way. For a chunk that is true by construction. For a
 * stylesheet it is not: a lazy chunk's .css is fetched only because some list (or index.html)
 * names it, and when no list does, the chunk runs unstyled and nothing fails loudly.
 *
 * So: every stylesheet that belongs to a lazy chunk must still be named in at least one
 * `__vite__mapDeps` list in dist, or be linked from index.html.
 */

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(root, 'apps/web/dist');
const MANIFEST = path.join(DIST, '.vite/manifest.json');

type Entry = {
  file: string;
  css?: string[];
  imports?: string[];
  isEntry?: boolean;
};

/** Stylesheets of every chunk that is not in an entry's static closure. */
function lazyStylesheets(manifest: Record<string, Entry>): string[] {
  const eager = new Set<string>();
  const pending = Object.keys(manifest).filter(key => manifest[key]!.isEntry);
  while (pending.length) {
    const key = pending.pop()!;
    if (eager.has(key)) continue;
    eager.add(key);
    pending.push(...(manifest[key]?.imports ?? []));
  }
  const css = new Set<string>();
  for (const [key, entry] of Object.entries(manifest))
    if (!eager.has(key)) for (const file of entry.css ?? []) css.add(file);
  return [...css].sort();
}

/** Every path inside an `m.f||(m.f=[...])` array, the shape Vite gives __vite__mapDeps. */
function namedInMapDeps(): Set<string> {
  const named = new Set<string>();
  const assets = path.join(DIST, 'assets');
  for (const name of readdirSync(assets)) {
    if (!name.endsWith('.js')) continue;
    const source = readFileSync(path.join(assets, name), 'utf8');
    for (const list of source.matchAll(/\.f\|\|\(\w+\.f=\[([^\]]*)\]/gu))
      for (const item of list[1]!.matchAll(/"([^"]+)"/gu)) named.add(item[1]!);
  }
  return named;
}

describeRequiring(
  requirePath('apps/web/dist/assets', MANIFEST, path.join(DIST, 'index.html')),
  'preload lists keep lazy stylesheets',
  () => {
    it('names every lazy chunk stylesheet in a __vite__mapDeps list or in index.html', () => {
      const manifest = JSON.parse(readFileSync(MANIFEST, 'utf8')) as Record<string, Entry>;
      const lazy = lazyStylesheets(manifest);
      // A guard on the guard: with no lazy stylesheets or no lists, nothing below is checked.
      expect(lazy.length).toBeGreaterThan(3);
      const named = namedInMapDeps();
      expect(named.size).toBeGreaterThan(10);
      const html = readFileSync(path.join(DIST, 'index.html'), 'utf8');
      const unnamed = lazy.filter(file => !named.has(file) && !html.includes(file));
      expect(unnamed).toEqual([]);
    });
  }
);
