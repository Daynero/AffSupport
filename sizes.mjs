import { readFileSync, readdirSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
const D='apps/web/dist/', m=JSON.parse(readFileSync(D+'.vite/manifest.json','utf8'));
const gz=f=>gzipSync(readFileSync(D+f)).length;
let total=0; for (const f of readdirSync(D+'assets')) if (/\.(js|css)$/.test(f)) total+=gz('assets/'+f);
const seen=new Set(), css=new Set();
const walk=k=>{ if(seen.has(k))return; seen.add(k); (m[k].css??[]).forEach(c=>css.add(c)); (m[k].imports??[]).forEach(walk); };
for (const k of Object.keys(m)) if (m[k].isEntry || /src\/(ProtectedSoty|team\/TeamSpace[A-Za-z]*)\.tsx$/.test(k)) walk(k);
const first=[...new Set([...seen].map(k=>m[k].file)),...css].reduce((a,f)=>a+gz(f),0);
console.log('SIZES total',total,'first-screen',first);
const eng=Object.keys(m).find(k=>/updates\/UpdateEngine/.test(k));
if (eng) { const e=m[eng]; const own=[e.file,...(e.css??[])]; console.log('SIZES engine',own.map(f=>f+' '+gz(f)).join(', '),'dynamic',!!e.isDynamicEntry,'in first screen',seen.has(eng)); }
for (const k of Object.keys(m)) if (/uk\.ts|en\.ts|AdminPage|updates\//.test(k)) console.log('SIZES',k,gz(m[k].file),seen.has(k)?'first':'lazy');
/* ui-stability: launch graph and first-screen files by chunk name, to pair the two sides. */
const { exclusiveLazyRouteAssets } = await import(process.cwd() + '/scripts/lib/lazy-route-assets.mjs');
const L = exclusiveLazyRouteAssets(m, 'src/team/launches/LaunchSpace.tsx');
const lx = L.files.reduce((a, f) => a + gz(f), 0);
console.log('SIZES launch-root', gz(L.rootFile), 'launch-exclusive', lx, 'files', L.files.length, 'shared', total - lx - 18252);
const nm = f => f.replace(/^assets\//, '').replace(/-[\w-]{8}\.(js|css)$/, '.$1');
const names = new Map([...seen].map(k => [m[k].file, `${m[k].name ?? '-'}|${m[k].src ?? ''}`]));
for (const [f, n] of names) console.log('SIZES first', n.replace(/\s/g, '_') + '.js', gz(f));
for (const f of css) console.log('SIZES first', nm(f), gz(f));
for (const k of Object.keys(m)) if (/whats-new/.test(k)) console.log('NEWS', k, 'js', gz(m[k].file), 'css', (m[k].css??[]).map(c=>nm(c)+' '+gz(c)).join(', ')||'-', seen.has(k)?'FIRST':'lazy', 'dynamic', !!m[k].isDynamicEntry);
