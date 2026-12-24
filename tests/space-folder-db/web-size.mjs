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
/** Comes to every Mac, after the first screen. */
const ENTRY = ['src/team/space-folder/SpaceFolderEntry.tsx'];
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
  const own = (roots, before = first) => (manifest[roots[0]] ? bytes(reach(roots, before)) : 0);
  const onMac = manifest[ENTRY[0]] ? new Set([...first, ...reach(ENTRY, first)]) : first;
  return {
    'first screen, code': bytes(first, /\.js$/u),
    'first screen, styles': bytes(first, /\.css$/u),
    'words, uk': words('uk'),
    'words, en': words('en'),
    everything: readdirSync(join(dist, 'assets'))
      .filter(name => /\.(?:js|css)$/u.test(name))
      .reduce((sum, name) => sum + gzip(join('assets', name)), 0),
    'after it on a Mac': own(ENTRY),
    'the window': own(WINDOW, onMac),
    'the question before signing out': own(GUARD, onMac)
  };
}

const dists = process.argv.slice(2);
const [now, before] = dists.map(sizes);
for (const [name, size] of Object.entries(now))
  console.log(`${name}: ${size} B, was ${before[name]} B, ${size - before[name]} B more`);

// What the window is made of, the chunks other screens share with it included.
const manifest = JSON.parse(readFileSync(join(dists[0], '.vite/manifest.json'), 'utf8'));
const seen = new Set();
const list = (key, depth) => {
  if (seen.has(key)) return;
  seen.add(key);
  const { file, css = [], imports = [] } = manifest[key];
  const size = [file, ...css].map(name => gzipSync(readFileSync(join(dists[0], name))).length);
  if (depth) console.log(`  ${key}: ${size.join(' + ')} B`);
  for (const next of imports) list(next, depth);
};
for (const root of [...Object.keys(manifest).filter(key => manifest[key].isEntry), ...FIRST_SCREEN])
  list(root, 0);
for (const root of [...ENTRY, ...WINDOW, ...GUARD]) {
  console.log(root);
  list(root, 1);
}
