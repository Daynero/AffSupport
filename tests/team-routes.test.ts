import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_SECTION,
  TEAM_SECTIONS,
  buildTeamRoute,
  emptyTeamRouteQuery,
  parseTeamRoute,
  teamResolverRoute
} from '../apps/web/src/team/routes';

/**
 * The route model is the one place that decides what a team URL *means*, so
 * these tests are the contract for `contracts/routes-and-navigation.md`: URL is
 * truth, refresh restores the view, and a hand-edited address always lands
 * somewhere explainable instead of throwing.
 */
describe('parseTeamRoute', () => {
  it.each([
    ['', false],
    ['&updater=1', true]
  ])(
    'opens the restored Catalog settings tab while preserving context%s',
    (updater, overManager) => {
      const route = parseTeamRoute(
        `/team/space-1/launches?settings=1&tab=product-catalog&folder=folder-1&launch=launch-1&q=needle${updater}`
      );
      expect(route).toMatchObject({
        kind: 'space',
        spaceId: 'space-1',
        section: 'launches',
        query: {
          settings: true,
          settingsTab: 'product-catalog',
          updater: overManager,
          folderId: 'folder-1',
          launchId: 'launch-1',
          q: 'needle'
        }
      });
      if (route?.kind !== 'space') throw new Error('Expected a space route');
      const canonical = buildTeamRoute(route);
      expect(canonical).toContain('settings=1');
      expect(canonical).toContain('tab=product-catalog');
      expect(canonical.includes('updater=1')).toBe(overManager);
    }
  );

  it('ignores routes outside /team', () => {
    expect(parseTeamRoute('/')).toBeNull();
    expect(parseTeamRoute('/account')).toBeNull();
    expect(parseTeamRoute('/teams/abc')).toBeNull();
    // A prefix match must not swallow a sibling path that merely starts the same.
    expect(parseTeamRoute('/teamwork')).toBeNull();
  });

  it('leads every old address of the landing editor into the Studio (097)', () => {
    vi.stubEnv('VITE_LANDING_EDITOR', 'on');
    expect(parseTeamRoute('/team?to=landing-editor')).toMatchObject({
      kind: 'resolver',
      landing: true
    });
    expect(parseTeamRoute('/team?to=members')).not.toHaveProperty('landing');
    for (const address of ['/team/abc/landing-editor', '/team/abc/studio/landing'])
      expect(parseTeamRoute(address)).toMatchObject({
        kind: 'space',
        section: 'studio',
        query: { studioTool: 'landing' }
      });
    expect(parseTeamRoute('/team/abc/studio/landing/p1')).toMatchObject({
      query: { studioTool: 'landing', studioProject: 'p1' }
    });
    // The older address of the explorer's landings keeps its own meaning.
    expect(parseTeamRoute('/team/abc/landings')).toMatchObject({ section: 'explorer' });
    // A build without the editor knows neither: the files, as for any unknown address.
    vi.stubEnv('VITE_LANDING_EDITOR', '');
    expect(parseTeamRoute('/team?to=landing-editor')).not.toHaveProperty('landing');
    expect(parseTeamRoute('/team/abc/landing-editor')).toMatchObject({ section: 'explorer' });
    vi.unstubAllEnvs();
  });

  it('reads the bare resolver address and its Drive return', () => {
    expect(parseTeamRoute('/team')).toEqual({
      kind: 'resolver',
      driveReturn: null,
      showAll: false
    });
    expect(parseTeamRoute('/team/')).toEqual({
      kind: 'resolver',
      driveReturn: null,
      showAll: false
    });
    expect(parseTeamRoute('/team?drive=folder-1')).toEqual({
      kind: 'resolver',
      driveReturn: 'folder-1',
      showAll: false
    });
  });

  /**
   * `/team` is a question the resolver may answer by entering a space. `?all=1`
   * says the lobby was asked for by name, which is a different question and has
   * to survive a refresh — otherwise reloading the lobby drops you back into a
   * space, which is the loop the parameter exists to break.
   */
  it('tells an explicit request for the lobby from an ordinary arrival', () => {
    expect(parseTeamRoute('/team?all=1')).toMatchObject({ showAll: true });
    expect(parseTeamRoute('/team?all=1&drive=folder-1')).toMatchObject({
      showAll: true,
      driveReturn: 'folder-1'
    });
    // Only the value the builder writes counts, so a stray `all` in a pasted
    // link cannot quietly change what the address means.
    expect(parseTeamRoute('/team?all=0')).toMatchObject({ showAll: false });
    expect(parseTeamRoute('/team?all=yes')).toMatchObject({ showAll: false });
  });

  it('treats a bare space address as the explorer, the canonical default', () => {
    const route = parseTeamRoute('/team/space-1');
    expect(route).toMatchObject({ kind: 'space', spaceId: 'space-1', section: 'explorer' });
  });

  it('parses every declared section', () => {
    for (const section of TEAM_SECTIONS) {
      const route = parseTeamRoute(`/team/space-1/${section}`);
      expect(route).toMatchObject({ kind: 'space', section });
    }
  });

  it('degrades an unrecognized section to the explorer rather than failing', () => {
    expect(parseTeamRoute('/team/space-1/bogus')).toMatchObject({
      kind: 'space',
      spaceId: 'space-1',
      section: DEFAULT_SECTION
    });
  });

  it('carries an unrecognized space id through verbatim', () => {
    // The neutral no-access screen is the resolver's job; parsing must not
    // pre-judge, or "absent" and "denied" would stop being indistinguishable.
    expect(parseTeamRoute('/team/not-a-uuid')).toMatchObject({
      kind: 'space',
      spaceId: 'not-a-uuid'
    });
  });

  it('restores the query half of the view state', () => {
    const route = parseTeamRoute('/team/space-1?q=banner&folder=folder-9');
    expect(route).toMatchObject({
      kind: 'space',
      query: { q: 'banner', folderId: 'folder-9', taskId: null }
    });
  });

  it('restores an open task over the Tasks section', () => {
    expect(parseTeamRoute('/team/space-1/tasks?task=task-7')).toMatchObject({
      query: { taskId: 'task-7' }
    });
  });

  it('restores repeated filter params', () => {
    const route = parseTeamRoute('/team/space-1?geo=US&geo=DE&lang=en&kind=file');
    expect(route).toMatchObject({
      query: { filters: { geo: ['US', 'DE'], language: ['en'], kind: ['file'] } }
    });
  });

  it('drops filter values the search contract would reject', () => {
    const route = parseTeamRoute('/team/space-1?geo=NOT_A_GEO&kind=made-up');
    expect(route).toMatchObject({ query: { filters: { geo: [], kind: [] } } });
  });

  it('keeps a comma inside a free-text offer filter', () => {
    const route = parseTeamRoute(`/team/space-1?offer=${encodeURIComponent('acme, inc')}`);
    expect(route).toMatchObject({ query: { filters: { offer: ['acme, inc'] } } });
  });

  it('ignores the hash and blank query values', () => {
    expect(parseTeamRoute('/team/space-1?q=&folder=#anchor')).toMatchObject({
      query: { q: '', folderId: null }
    });
  });
});

describe('buildTeamRoute', () => {
  it('omits the suffix for the canonical explorer section', () => {
    expect(buildTeamRoute({ spaceId: 'space-1' })).toBe('/team/space-1');
    expect(buildTeamRoute({ spaceId: 'space-1', section: 'explorer' })).toBe('/team/space-1');
  });

  it('writes the suffix for every other section', () => {
    expect(buildTeamRoute({ spaceId: 'space-1', section: 'tasks' })).toBe('/team/space-1/tasks');
    expect(buildTeamRoute({ spaceId: 'space-1', section: 'members' })).toBe(
      '/team/space-1/members'
    );
  });

  it('carries the account scope of the task list, agent over account (017)', () => {
    expect(parseTeamRoute('/team/space-1/tasks?agent=agent-4')).toMatchObject({
      query: { agentId: 'agent-4', accountId: null }
    });
    expect(parseTeamRoute('/team/space-1/tasks?account=acc-2')).toMatchObject({
      query: { agentId: null, accountId: 'acc-2' }
    });
    expect(
      buildTeamRoute({ spaceId: 'space-1', section: 'tasks', query: { accountId: 'acc-2' } })
    ).toBe('/team/space-1/tasks?account=acc-2');
    // An agent is narrower than its account, so only it is written.
    expect(
      buildTeamRoute({
        spaceId: 'space-1',
        section: 'tasks',
        query: { agentId: 'agent-4', accountId: 'acc-2' }
      })
    ).toBe('/team/space-1/tasks?agent=agent-4');
    // The explorer has no use for it.
    expect(buildTeamRoute({ spaceId: 'space-1', query: { agentId: 'agent-4' } })).toBe(
      '/team/space-1'
    );
    // Accounts open on the agent a task's chip points at (070, T048).
    expect(
      buildTeamRoute({ spaceId: 'space-1', section: 'accounts', query: { agentId: 'agent-4' } })
    ).toBe('/team/space-1/accounts?agent=agent-4');
    expect(parseTeamRoute('/team/space-1/accounts?agent=agent-4')).toMatchObject({
      section: 'accounts',
      query: { agentId: 'agent-4' }
    });
  });

  it('drops query state the section cannot act on', () => {
    // One view, one address: a Tasks link carrying a catalog filter would make
    // Back walk through addresses that render identically.
    const route = buildTeamRoute({
      spaceId: 'space-1',
      section: 'tasks',
      query: { q: 'banner', folderId: 'folder-9', taskId: 'task-7' }
    });
    expect(route).toBe('/team/space-1/tasks?task=task-7');
  });

  it('round-trips an explorer view with search, filters and position', () => {
    const built = buildTeamRoute({
      spaceId: 'space-1',
      query: {
        q: 'banner',
        filters: { ...emptyTeamRouteQuery().filters, geo: ['US'], language: ['en'] },
        folderId: 'folder-9'
      }
    });
    const parsed = parseTeamRoute(built);
    expect(parsed).toMatchObject({
      kind: 'space',
      spaceId: 'space-1',
      section: 'explorer',
      query: { q: 'banner', folderId: 'folder-9', filters: { geo: ['US'], language: ['en'] } }
    });
  });

  it('round-trips every section through the parser', () => {
    for (const section of TEAM_SECTIONS) {
      const parsed = parseTeamRoute(buildTeamRoute({ spaceId: 'space-1', section }));
      expect(parsed).toMatchObject({ section });
    }
  });
});

describe('teamResolverRoute', () => {
  it('is the bare address where entry decisions are made', () => {
    expect(teamResolverRoute()).toBe('/team');
    expect(parseTeamRoute(teamResolverRoute())).toMatchObject({
      kind: 'resolver',
      showAll: false
    });
  });

  it('round-trips an explicit request for the lobby', () => {
    expect(teamResolverRoute({ showAll: true })).toBe('/team?all=1');
    expect(parseTeamRoute(teamResolverRoute({ showAll: true }))).toMatchObject({ showAll: true });
  });
});

describe('the old sections, as aliases (011)', () => {
  it('opens /files, /landings, /creatives, /settings and /trash inside the explorer', () => {
    expect(parseTeamRoute('/team/space-1/files')).toMatchObject({ section: 'explorer' });
    expect(parseTeamRoute('/team/space-1/landings')).toMatchObject({
      section: 'explorer',
      query: { kinds: ['landing'], view: 'grid' }
    });
    expect(parseTeamRoute('/team/space-1/creatives')).toMatchObject({
      section: 'explorer',
      query: { kinds: ['image', 'video'], view: 'grid' }
    });
    // Found in the beta run: scoped to the current folder these opened on an
    // empty screen, because the kind lives further down the tree. The gallery
    // they replace listed the whole space, so the alias does too.
    expect(parseTeamRoute('/team/space-1/landings')).toMatchObject({ query: { scope: 'space' } });
    expect(parseTeamRoute('/team/space-1/creatives')).toMatchObject({ query: { scope: 'space' } });
    expect(parseTeamRoute('/team/space-1/files')).toMatchObject({ query: { scope: 'folder' } });
    expect(parseTeamRoute('/team/space-1/settings')).toMatchObject({
      section: 'explorer',
      query: { settings: true }
    });
    expect(parseTeamRoute('/team/space-1/trash')).toMatchObject({
      section: 'explorer',
      query: { trash: true }
    });
  });

  it('opens the catalog updater over whatever section is open (023, revised by 024)', () => {
    const route = buildTeamRoute({
      spaceId: 'space-1',
      section: 'explorer',
      query: { folderId: 'f-1', updater: true }
    });
    expect(route).toContain('updater=1');
    expect(parseTeamRoute(route)).toMatchObject({ query: { folderId: 'f-1', updater: true } });
    expect(parseTeamRoute('/team/space-1')).toMatchObject({ query: { updater: false } });
    /*
     * 023 wrote it onto an explorer address only, which meant opening it from
     * Tasks threw you into Files and closing it left you there. The updater is
     * the space's, not the explorer's — it is about every catalog in the space
     * — so it rides on top of the section you were reading (024, FR-045).
     */
    expect(buildTeamRoute({ spaceId: 'space-1', section: 'tasks', query: { updater: true } })).toBe(
      '/team/space-1/tasks?updater=1'
    );
  });

  it('round-trips the explorer view state through the address', () => {
    const route = buildTeamRoute({
      spaceId: 'space-1',
      section: 'explorer',
      query: {
        folderId: 'f-1',
        kinds: ['image', 'video'],
        view: 'list',
        scope: 'space',
        trash: false,
        settings: true,
        itemId: 'm-1'
      }
    });
    expect(parseTeamRoute(route)).toMatchObject({
      section: 'explorer',
      query: {
        folderId: 'f-1',
        kinds: ['image', 'video'],
        view: 'list',
        scope: 'space',
        settings: true,
        itemId: 'm-1'
      }
    });
    expect(parseTeamRoute('/team/space-1?k=image,nonsense')).toMatchObject({
      query: { kinds: ['image'] }
    });
  });
});

/**
 * T115 — the space's own surfaces ride on top of the section (024, FR-045).
 *
 * Settings, the updater, the trash and the palette were written into the
 * address only for the explorer, so opening any of them from Tasks or Accounts
 * threw you into Files — and closing one left you there, looking at a folder
 * you had not asked for. They belong to the space; the section underneath them
 * is whatever you were reading.
 */
describe('surfaces that are the space’s, not a section’s', () => {
  const SPACE = '27000000-0000-4000-8000-000000000001';

  for (const section of ['explorer', 'tasks', 'accounts', 'members'] as const) {
    it(`keeps ${section} underneath, and comes back to it`, () => {
      for (const surface of [
        'settings',
        'updater',
        'trash',
        'palette',
        'process',
        'storage'
      ] as const) {
        const opened = buildTeamRoute({ spaceId: SPACE, section, query: { [surface]: true } });
        const parsed = parseTeamRoute(opened);
        expect(parsed?.kind, `${section}/${surface}`).toBe('space');
        if (parsed?.kind !== 'space') continue;
        // The surface is in the address…
        expect(parsed.query[surface], `${section}/${surface}`).toBe(true);
        // …and so is the section it was opened from, which is the half that
        // used to be lost.
        expect(parsed.section, `${section}/${surface}`).toBe(section);

        // Closing it returns to exactly that section, with nothing else moved.
        const closed = buildTeamRoute({
          spaceId: SPACE,
          section: parsed.section,
          query: { ...parsed.query, [surface]: false }
        });
        const back = parseTeamRoute(closed);
        expect(back?.kind === 'space' && back.section, `${section}/${surface}`).toBe(section);
        expect(back?.kind === 'space' && back.query[surface], `${section}/${surface}`).toBe(false);
      }
    });
  }
});

/**
 * T108 — Members exist once (024, FR-047). The settings dialog's "People" tab
 * was a second copy of the section; its links are out there, and they land on
 * the survivor rather than on the settings' first tab.
 */
describe('members, once', () => {
  it('turns an old settings link to members into the Members section', () => {
    expect(parseTeamRoute('/team/space-1/tasks?settings=1&tab=members')).toMatchObject({
      kind: 'space',
      section: 'members',
      query: { settings: false, settingsTab: null }
    });
  });

  it('no longer names members as a settings tab', () => {
    expect(
      buildTeamRoute({
        spaceId: 'space-1',
        section: 'tasks',
        query: { settings: true, settingsTab: 'tags' }
      })
    ).toBe('/team/space-1/tasks?settings=1&tab=tags');
    // The history left the settings (024); an old link to its tab opens the history panel.
    expect(parseTeamRoute('/team/space-1?settings=1&tab=history')).toMatchObject({
      query: { settings: false, history: true }
    });
  });
});

/**
 * T109 — making a space is reachable from inside one (024, FR-048). The wizard
 * has an address, so the space switcher can link to it rather than to the
 * lobby that holds its button.
 */
describe('a new space, asked for by address', () => {
  it('round-trips the wizard address', () => {
    expect(teamResolverRoute({ create: true })).toBe('/team?new=1');
    expect(parseTeamRoute('/team?new=1')).toEqual({
      kind: 'resolver',
      driveReturn: null,
      showAll: false,
      create: true
    });
  });
});

/**
 * T111 — the dialogs worth restoring have addresses (024, FR-050).
 */
describe('dialogs worth coming back to', () => {
  it('reopens a file being looked at, and only beside the file it names', () => {
    const route = buildTeamRoute({
      spaceId: 'space-1',
      section: 'explorer',
      query: { folderId: 'f-1', itemId: 'm-1', open: true }
    });
    expect(route).toBe('/team/space-1?folder=f-1&item=m-1&open=1');
    expect(parseTeamRoute(route)).toMatchObject({ query: { itemId: 'm-1', open: true } });
    // `open` with nothing to open is not a state the address can be in.
    expect(buildTeamRoute({ spaceId: 'space-1', query: { open: true } })).toBe('/team/space-1');
    expect(parseTeamRoute('/team/space-1?open=1')).toMatchObject({ query: { open: false } });
  });

  it('keeps the whole-space batch and the storage detail over any section', () => {
    expect(buildTeamRoute({ spaceId: 'space-1', section: 'tasks', query: { process: true } })).toBe(
      '/team/space-1/tasks?process=1'
    );
    expect(parseTeamRoute('/team/space-1/accounts?storage=1')).toMatchObject({
      section: 'accounts',
      query: { storage: true, process: false }
    });
  });
});

describe('Launch navigation', () => {
  it('round-trips only Launch route identifiers without leaking configuration', () => {
    const address = buildTeamRoute({
      spaceId: 'space',
      section: 'launches',
      query: { launchId: 'launch-id', launchTab: 'result', revisionId: 'revision-id' }
    });
    expect(address).toBe(
      '/team/space/launches?launch=launch-id&launchTab=result&revision=revision-id'
    );
    const parsed = parseTeamRoute(address);
    expect(parsed?.kind).toBe('space');
    if (parsed?.kind === 'space') expect(parsed.query.launchId).toBe('launch-id');
    expect(
      buildTeamRoute({ spaceId: 'space', section: 'tasks', query: { launchId: 'launch-id' } })
    ).toBe('/team/space/tasks');
  });
});

it('preserves the selected material when opening a new launch', () => {
  const path = buildTeamRoute({
    spaceId: 'space',
    section: 'launches',
    query: {
      launchId: 'new',
      launchTab: 'settings',
      launchMaterialId: 'video-id'
    }
  });
  const parsed = parseTeamRoute(path);
  expect(parsed?.kind).toBe('space');
  if (parsed?.kind === 'space') {
    expect(parsed.query.launchMaterialId).toBe('video-id');
    expect(parsed.query.launchId).toBe('new');
  }
  expect(
    buildTeamRoute({
      spaceId: 'space',
      section: 'launches',
      query: {
        launchId: 'saved-launch',
        launchMaterialId: 'video-id'
      }
    })
  ).not.toContain('launchMaterial');
});

it('carries the chosen creative name with its material into a new launch', () => {
  const path = buildTeamRoute({
    spaceId: 'space',
    section: 'launches',
    query: {
      launchId: 'new',
      launchTab: 'settings',
      launchMaterialId: 'video-id',
      launchMaterialName: 'Мій ролик 1.mp4'
    }
  });
  const parsed = parseTeamRoute(path);
  if (parsed?.kind !== 'space') throw new Error('expected a space route');
  expect(parsed.query.launchMaterialId).toBe('video-id');
  expect(parsed.query.launchMaterialName).toBe('Мій ролик 1.mp4');
  expect(
    buildTeamRoute({
      spaceId: 'space',
      section: 'launches',
      query: { launchId: 'saved-launch', launchMaterialName: 'Мій ролик 1.mp4' }
    })
  ).not.toContain('launchMaterialName');
});

it('keeps the studio home’s shelf in the address, and only on the home', () => {
  const shelf = buildTeamRoute({
    spaceId: 'space',
    section: 'studio',
    query: { studioShelf: 'ready' }
  });
  expect(shelf).toBe('/team/space/studio?shelf=ready');
  const parsed = parseTeamRoute(shelf);
  if (parsed?.kind !== 'space') throw new Error('expected a space route');
  expect(parsed.query.studioShelf).toBe('ready');
  // The montages are the home without a parameter; a tool's page has no shelf.
  expect(buildTeamRoute({ spaceId: 'space', section: 'studio' })).toBe('/team/space/studio');
  expect(
    buildTeamRoute({
      spaceId: 'space',
      section: 'studio',
      query: { studioTool: 'inserts', studioShelf: 'ready' }
    })
  ).toBe('/team/space/studio/inserts');
  const other = parseTeamRoute('/team/space/studio?shelf=other');
  if (other?.kind !== 'space') throw new Error('expected a space route');
  expect(other.query.studioShelf).toBeUndefined();
});

describe('the assignee a person asks the tasks for (Members → Tasks)', () => {
  const ID = '11000000-0000-4000-8000-000000000002';

  it('is read and written for the tasks only', () => {
    const route = parseTeamRoute(`/team/space/tasks?assignee=${ID}`);
    if (route?.kind !== 'space') throw new Error('expected a space route');
    expect(route.query.assignee).toBe(ID);
    expect(buildTeamRoute(route)).toBe(`/team/space/tasks?assignee=${ID}`);
    expect(buildTeamRoute({ spaceId: 'space', section: 'launches', query: { assignee: ID } })).toBe(
      '/team/space/launches'
    );
    const elsewhere = parseTeamRoute(`/team/space/launches?assignee=${ID}`);
    if (elsewhere?.kind !== 'space') throw new Error('expected a space route');
    expect(elsewhere.query.assignee).toBeUndefined();
  });

  it('drops what is not a person’s id', () => {
    const route = parseTeamRoute('/team/space/tasks?assignee=not-an-id');
    if (route?.kind !== 'space') throw new Error('expected a space route');
    expect(route.query.assignee).toBeUndefined();
    expect(
      buildTeamRoute({ spaceId: 'space', section: 'tasks', query: { assignee: 'not-an-id' } })
    ).toBe('/team/space/tasks');
  });
});
