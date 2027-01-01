import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { CREW_PLACE_PATH } from '../apps/web/src/lib/redirects';
import { webTools } from '../apps/web/src/lib/tool-registry';

/**
 * The set of routes the application answers, and the set the accessibility
 * sweep walks, have to be the same set.
 *
 * They are written down twice — once as comparisons in the router, once as a
 * list in the sweep — and nothing connected them. A route added to the router
 * was simply never swept, and the sweep stayed green by not looking. That is
 * the worst shape a check can have: it reports success for the part it forgot.
 *
 * This does not try to unify them, because the router's list is deliberately
 * fuller: it includes routes a signed-out visitor cannot reach and the sweep
 * therefore cannot render. It asserts the containment that matters — every
 * route the sweep walks must exist in the router — and names the ones the
 * sweep skips, so the gap is a decision rather than an oversight.
 */

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ROUTER = readFileSync(path.join(root, 'apps/web/src/Root.tsx'), 'utf8');
const PROTECTED = readFileSync(path.join(root, 'apps/web/src/ProtectedSoty.tsx'), 'utf8');
const SWEEP = readFileSync(path.join(root, 'scripts/verify-a11y.mjs'), 'utf8');

/**
 * Every path the application answers.
 *
 * Two sources, because there are two. `Root.tsx` and `ProtectedSoty.tsx`
 * compare against literals; the tools are resolved from the registry by
 * `toolByPath`, so their paths appear as data rather than as comparisons. A
 * check that read only the literals would call a tool route unserved — which is
 * how adding `/transcription` to the sweep looked like a mistake instead of a
 * gap being closed.
 */
function routerPaths(): string[] {
  const literals = [...`${ROUTER}${PROTECTED}`.matchAll(/path === '([^']+)'/gu)].map(
    match => match[1]
  );
  // Written by its name, because the link a head sends is made from the same one.
  const named = ROUTER.includes('path === CREW_PLACE_PATH') ? [CREW_PLACE_PATH] : [];
  return [...new Set([...literals, ...named, ...webTools.map(tool => tool.path)])].sort();
}

/** The routes the accessibility sweep walks. */
function sweptPaths(): string[] {
  const list = /const ROUTES = \[([^\]]+)\]/u.exec(SWEEP)?.[1] ?? '';
  return [...list.matchAll(/'([^']+)'/gu)].map(match => match[1]).sort();
}

describe('the route matrix', () => {
  it('finds routes on both sides', () => {
    // A guard on the guard: an empty list either side would make the
    // containment below trivially true.
    expect(routerPaths().length).toBeGreaterThan(2);
    expect(sweptPaths().length).toBeGreaterThan(2);
  });

  it('sweeps only routes the router actually serves', () => {
    const router = new Set(routerPaths());
    const missing = sweptPaths().filter(route => !router.has(route));
    // A swept route the router does not answer renders the fallback, and the
    // sweep then reports a clean page that nobody can reach.
    expect(missing).toEqual([]);
  });

  it('records which router routes are not swept', () => {
    const swept = new Set(sweptPaths());
    const unswept = routerPaths().filter(route => !swept.has(route));
    // These need a signed-in session or an OAuth round trip, so a headless
    // sweep cannot render them. Listing them here means adding a public route
    // and forgetting to sweep it shows up as a change to this expectation
    // rather than as silence.
    //
    // `/account` and `/admin` joined the list when this check learned to read
    // ProtectedSoty as well as Root — they were always unswept, and were simply
    // invisible to a check that read one file. The tool paths are not here
    // because a signed-out visitor asking for one is a real arrival: it
    // redirects to sign-in, and that redirect is worth sweeping.
    //
    // `/design` is the component demo (021). It is behind `import.meta.env.DEV`
    // — a compile-time constant, so the branch and the module behind it are
    // dropped from a production build — and there is nothing in a shipped app
    // for a sweep to reach.
    //
    // `/design/nav` is the chooser of the navigation prototypes, on mock data.
    // It sits behind the same `import.meta.env.DEV` constant as `/design`, so a
    // production build has neither the route nor the module. `/design/update`
    // (098, the approved look of the update window) is behind it as well, and so are
    // `/design/space-folder`, the clickable mock of a space opened as a folder, and
    // `/design/whats-new`, the release's news without a session.
    expect(unswept).toEqual([
      '/account',
      '/admin',
      '/auth/callback',
      '/billing',
      '/design',
      '/design/nav',
      '/design/space-folder',
      '/design/update',
      '/design/whats-new',
      '/referral'
    ]);
  });
});
