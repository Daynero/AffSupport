import { readFileSync, readdirSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { pathToFileURL } from 'node:url';
const D = 'apps/web/dist/', m = JSON.parse(readFileSync(D + '.vite/manifest.json', 'utf8'));
const gz = f => gzipSync(readFileSync(D + f)).length;
let total = 0;
const all = new Map();
for (const f of readdirSync(D + 'assets')) if (/\.(js|css)$/.test(f)) { const n = gz('assets/' + f); total += n; all.set('assets/' + f, n); }
const seen = new Set(), css = new Set();
const walk = k => { if (seen.has(k)) return; seen.add(k); (m[k].css ?? []).forEach(c => css.add(c)); (m[k].imports ?? []).forEach(walk); };
for (const k of Object.keys(m)) if (m[k].isEntry || /src\/(ProtectedSoty|team\/TeamSpace|team\/workspace\/WorkspaceShell|team\/explorer\/ExplorerShell)\.tsx$/.test(k)) walk(k);
const js = new Set([...seen].map(k => m[k].file));
const sum = s => [...s].reduce((a, f) => a + gz(f), 0);
console.log('SIZES total', total, 'first-js', sum(js), 'first-css', sum(css), 'chunks', all.size);
const { exclusiveLazyRouteAssets } = await import(pathToFileURL(process.cwd() + '/scripts/lib/lazy-route-assets.mjs').href);
const L = exclusiveLazyRouteAssets(m, 'src/team/launches/LaunchSpace.tsx');
console.log('SIZES launch', L.files.reduce((a, f) => a + gz(f), 0), 'files', L.files.length);
const A = exclusiveLazyRouteAssets(m, 'src/team/accounts/AccountSpace.tsx');
const lb = L.files.reduce((a, f) => a + gz(f), 0), ab = A.files.reduce((a, f) => a + gz(f), 0);
console.log('SIZES accounts', ab, 'shared', total - lb - ab);
const name = new Map();
for (const k of Object.keys(m)) { name.set(m[k].file, `${m[k].name ?? '-'}|${m[k].src ?? ''}`); }
for (const [f, n] of all) {
  const base = f.replace(/^assets\//, '').replace(/-[\w-]{8}\.(js|css)$/, '.$1');
  console.log('FILE', js.has(f) || css.has(f) ? 'first' : 'lazy', n, `${base}|${(name.get(f) ?? '').replace(/\s/g, '_')}`);
}
