// node tests/space-folder-db/web-size.mjs <dist of this branch> <dist of the commit it grew from>
//
// What the window «Відкрити як папку» costs a person, gzipped: the first screen of a space, one dictionary,
// everything there is, and the window itself, which comes only where a program serves folders. The commit is
// written into both builds, so a few hundred bytes of the whole are noise.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';

const FIRST_SCREEN = [
  'src/ProtectedSoty.tsx',
  'src/team/TeamSpace.tsx',
  'src/team/workspace/WorkspaceShell.tsx',
  'src/team/explorer/ExplorerShell.tsx'
];
const WINDOW = ['src/team/space-folder/SpaceFolderLayer.tsx'];
const GUARD = ['src/team/space-folder/SignOutGuard.tsx'];

function sizes(dist) {
  const manifest = JSON.parse(readFileSync(join(dist, '.vite/manifest.json'), 'utf8'));
  const gzip = file => gzipSync(readFileSync(join(dist, file))).length;
  const reach = (roots, before = new Set()) => {
    const seen = new Set();
    const visit = key => {
      if (seen.has(key) || before.has(key)) return;
      if (!manifest[key]) throw new Error(`${key} is not a chunk of ${dist}`);
      seen.add(key);
      manifest[key].imports?.forEach(visit);
    };
    roots.forEach(visit);
    return seen;
  };
  const bytes = (keys, kind = /./u) => {
    const files = new Set(
      [...keys].flatMap(key => [manifest[key].file, ...(manifest[key].css ?? [])])
    );
    return [...files].filter(file => kind.test(file)).reduce((sum, file) => sum + gzip(file), 0);
  };
  const first = reach([
    ...Object.keys(manifest).filter(key => manifest[key].isEntry),
    ...FIRST_SCREEN
  ]);
  // By the name `vite.config.ts` gives to the chunk of a dictionary.
  const words = language => {
    const keys = Object.keys(manifest).filter(key => manifest[key].name === `locale-${language}`);
    if (!keys.length) throw new Error(`no dictionary "${language}" in ${dist}`);
    return bytes(keys);
  };
  const own = roots => (manifest[roots[0]] ? bytes(reach(roots, first)) : 0);
  return {
    'first screen, code': bytes(first, /\.js$/u),
    'first screen, styles': bytes(first, /\.css$/u),
    'words, uk': words('uk'),
    'words, en': words('en'),
    everything: readdirSync(join(dist, 'assets'))
      .filter(name => /\.(?:js|css)$/u.test(name))
      .reduce((sum, name) => sum + gzip(join('assets', name)), 0),
    'the window': own(WINDOW),
    'the question before signing out': own(GUARD)
  };
}

const [now, before] = process.argv.slice(2).map(sizes);
for (const [name, size] of Object.entries(now))
  console.log(`${name}: ${size} B, was ${before[name]} B, ${size - before[name]} B more`);
