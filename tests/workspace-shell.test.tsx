// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as insertsApi from '../apps/web/src/api/team-inserts';
import { rememberSpaceBackend } from '../apps/web/src/api/space-storage';
import { TeamProvider } from '../apps/web/src/team/TeamContext';
import { TeamSpace } from '../apps/web/src/team/TeamSpace';
import { buildTeamRoute } from '../apps/web/src/team/routes';
import { makeClient, makeTeam } from './team-space-fixtures';
// TeamSpace loads the workspace and its explorer lazily; loaded here, the first test does not
// wait for the module's first transform (seconds on this machine, past the 5 s timeout).
import '../apps/web/src/team/workspace/WorkspaceShell';
import '../apps/web/src/team/explorer/ExplorerShell';

// The tasks chunk, held until the test lets it go: a press on its tab must show the mark for
// as long as the code is on its way (092, W4).
const taskChunk = vi.hoisted(() => {
  let release: () => void = () => {};
  const gate = new Promise<void>(resolve => {
    release = resolve;
  });
  return { gate, release: () => release(), held: { on: false } };
});
vi.mock('../apps/web/src/team/tasks/TaskSpace', async importOriginal => {
  const actual = await importOriginal<typeof import('../apps/web/src/team/tasks/TaskSpace')>();
  if (taskChunk.held.on) await taskChunk.gate;
  return actual;
});

// The assistant is off in the product (no videos yet).
const assistantUi = vi.hoisted(() => ({ on: false }));
vi.mock('../apps/web/src/lib/assistant-flag', () => ({
  get ASSISTANT_UI_ENABLED() {
    return assistantUi.on;
  }
}));

// Counts the widget's chunk being asked for: a hidden assistant must not load at all.
const widgetChunk = vi.hoisted(() => ({ asked: 0 }));
vi.mock('../apps/web/src/team/assistant/AssistantWidget', () => {
  widgetChunk.asked += 1;
  return { AssistantWidget: () => <div data-testid="assistant-widget" /> };
});

// The landing editor's page (097), stood in for: what is held here is its tab.
// The home asks Soty for the last landings; this file renders the shell without the agent.
vi.mock('../apps/web/src/studio/landings', () => ({ useRecentLandings: () => [] }));
vi.mock('../apps/web/src/landing-editor/LandingEditorPage', () => ({
  default: ({ teamId, onOpen }: { teamId: string; onOpen: (id: string) => void }) => (
    <>
      <input aria-label="open landing" defaultValue={teamId} />
      <button type="button" onClick={() => onOpen('l1')}>
        pick a landing
      </button>
    </>
  )
}));

const STORAGE_KEY = 'wishly.active-team.v1';

afterEach(() => {
  cleanup();
  localStorage.clear();
  window.history.replaceState(null, '', '/');
  assistantUi.on = false;
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

function renderEnteredSpace(client: ReturnType<typeof makeClient>, teamId: string) {
  localStorage.setItem(STORAGE_KEY, teamId);
  return render(
    <TeamProvider realtime={false}>
      <TeamSpace client={client} directAddMode="disabled" />
    </TeamProvider>
  );
}

describe('content-first workspace shell', () => {
  // First in the file: the widget's module is asked for once per file, so «never» is read here.
  it('neither draws nor loads the assistant while it is hidden, and draws it when on', async () => {
    const team = makeTeam();
    const client = makeClient({
      listTeams: vi.fn().mockResolvedValue([team]),
      listMaterials: vi.fn().mockResolvedValue([])
    });
    renderEnteredSpace(client, team.id);
    expect(await screen.findByText('This folder is empty.')).toBeTruthy();
    expect(screen.queryByTestId('assistant-widget')).toBeNull();
    expect(widgetChunk.asked).toBe(0);
    cleanup();

    assistantUi.on = true;
    renderEnteredSpace(client, team.id);
    expect(await screen.findByTestId('assistant-widget')).toBeTruthy();
  }, 15_000);

  // Functional navigation includes cold lazy-module startup; product latency is measured separately.
  it('opens an empty space with no filters and no side panels, management behind settings', async () => {
    const team = makeTeam();
    const client = makeClient({
      listTeams: vi.fn().mockResolvedValue([team]),
      listMaterials: vi.fn().mockResolvedValue([])
    });
    const user = userEvent.setup();
    renderEnteredSpace(client, team.id);

    // Content-first: the explorer is the default, showing the folder's empty state (011).
    expect(await screen.findByRole('heading', { name: 'Media buyers' })).toBeTruthy();
    expect(await screen.findByText('This folder is empty.')).toBeTruthy();

    // Empty space → zero facet controls until a search is opened; search itself is one click away.
    expect(screen.queryByText('GEO')).toBeNull();
    expect(screen.getByRole('searchbox', { name: 'Search files' })).toBeTruthy();

    // Management is not shown beside the content by default.
    expect(screen.queryByRole('heading', { name: 'Google Drive storage' })).toBeNull();

    // It is one click away behind the single "Space settings" entry.
    // The space's surfaces live in its menu (024, FR-094).
    await user.click(screen.getByRole('button', { name: 'Space' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Space settings' }));
    expect(await screen.findByRole('heading', { name: 'Google Drive storage' })).toBeTruthy();
  }, 15_000);

  it('closes the space switcher while route-driven settings are open and can switch afterward', async () => {
    const team = makeTeam();
    const other = makeTeam({ id: '20000000-0000-4000-8000-000000000002', name: 'DreamTeam' });
    const client = makeClient({ listTeams: vi.fn().mockResolvedValue([team, other]) });
    const user = userEvent.setup();
    renderEnteredSpace(client, team.id);

    const trigger = await screen.findByRole('button', { name: /Media buyers/ });
    await user.click(trigger);
    expect(await screen.findByRole('link', { name: 'DreamTeam' })).toBeTruthy();

    act(() => {
      window.history.pushState(
        null,
        '',
        buildTeamRoute({ spaceId: team.id, query: { settings: true } })
      );
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    expect(await screen.findByRole('dialog', { name: 'Space settings' })).toBeTruthy();
    // The header may re-render under the dialog; read the switcher afresh each time.
    const current = () =>
      screen.getAllByRole('button', { name: /Media buyers/, hidden: true })[0] as HTMLButtonElement;
    await waitFor(() => expect(current().getAttribute('aria-expanded')).toBe('false'));
    expect(screen.queryByRole('link', { name: 'DreamTeam' })).toBeNull();
    expect(current().disabled).toBe(true);
    // Not `user.click`: under the dialog no pointer can reach the switcher, and a simulated one
    // leaves React Aria holding a press on the disabled button. It clicks by itself 80 ms later,
    // which — once Escape had re-enabled the button — opened or shut the menu on its own.
    fireEvent.click(current());
    expect(screen.queryByRole('link', { name: 'DreamTeam' })).toBeNull();

    await user.keyboard('{Escape}');
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Space settings' })).toBeNull()
    );
    expect(current().getAttribute('aria-expanded')).toBe('false');
    await user.click(current());
    await user.click(await screen.findByRole('link', { name: 'DreamTeam' }));
    expect(await screen.findByRole('heading', { name: 'DreamTeam' })).toBeTruthy();
  }, 15_000);

  it('keeps the indexed catalog browsable, read-only, when storage needs a person', async () => {
    // Found in the beta run: every non-connected state fell through to the
    // state panel, so an expired token hid the whole explorer and read as data
    // loss. What was indexed stays visible; only the writes go dark (FR-033).
    const team = makeTeam({ connectionState: 'needs_reauth' });
    const client = makeClient({
      listTeams: vi.fn().mockResolvedValue([team]),
      listFolderPage: vi.fn().mockResolvedValue({
        rows: [
          {
            id: 'material-1',
            teamId: team.id,
            driveFileId: 'file-1',
            parentFolderId: null,
            name: 'summer-lp.zip',
            kind: 'file',
            category: 'landing',
            mimeType: 'application/zip',
            fileExtension: 'zip',
            sizeBytes: 2048,
            modifiedAt: null,
            driveVersion: '1',
            previewState: 'pending',
            thumbnailReady: false,
            sortKey: '1|summer-lp.zip'
          }
        ],
        total: 1,
        next: null
      }),
      getStorageHealth: vi
        .fn()
        .mockResolvedValue({ kind: 'attention', reason: 'needs_reauth', fixer: 'owner' })
    });
    renderEnteredSpace(client, team.id);

    expect(await screen.findByText('summer-lp.zip')).toBeTruthy();
    // Said once, in the header, with the effect and the cause in one chip (070, US5).
    expect(
      await screen.findByRole('button', { name: 'View only · Drive disconnected' })
    ).toBeTruthy();
    expect(
      screen.queryByText('Read-only until storage is reconnected — nothing here is lost.')
    ).toBeNull();
    // The writes are the only thing that goes away.
    expect(screen.queryByRole('button', { name: 'Upload' })).toBeNull();
  });

  it.each([
    ['launches', 'Launches'],
    ['accounts', 'Accounts']
  ] as const)(
    'tells a content manager whose word opens %s, and the way on',
    async (section, name) => {
      const team = makeTeam({ connectionState: 'connected', storageBackend: 'r2' });
      rememberSpaceBackend(team.id, 'r2');
      vi.spyOn(insertsApi, 'readGivenInserts').mockResolvedValue({
        team: true,
        manage: true,
        content: true,
        resume: false,
        folders: [],
        sources: []
      });
      const client = makeClient({ listTeams: vi.fn().mockResolvedValue([team]) });
      window.history.replaceState(null, '', buildTeamRoute({ spaceId: team.id, section }));
      renderEnteredSpace(client, team.id);
      expect(
        await screen.findByText(
          `“${name}” is not part of your role. Ask the owner of the space.`,
          {},
          { timeout: 4_000 }
        )
      ).toBeTruthy();
      // Nor a tab of the closed section, even while its address is open.
      const tabs = [...document.querySelectorAll('.team-space-tabs .ui-tab')].map(
        tab => tab.textContent
      );
      expect(tabs).toContain('Explorer');
      expect(tabs).not.toContain(name);
      // The catalogs are not theirs either: no door to them at the name of the space.
      expect(document.querySelector('.team-updater-chip')).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Explorer' }));
      await waitFor(() => expect(location.pathname).toBe(`/team/${team.id}`));
    }
  );

  it('keeps the wait mark on the pressed tab while its code is still arriving (092, W4)', async () => {
    const team = makeTeam();
    const client = makeClient({
      listTeams: vi.fn().mockResolvedValue([team]),
      listMaterials: vi.fn().mockResolvedValue([])
    });
    taskChunk.held.on = true;
    renderEnteredSpace(client, team.id);
    await screen.findByText('This folder is empty.');
    const frame = () => document.querySelector('.team-space-tabs-frame');

    fireEvent.click(screen.getByRole('link', { name: /^Tasks/ }));
    await waitFor(() => expect(frame()?.hasAttribute('data-pending')).toBe(true));
    // Past the 1.2 s a section gets to fill, the code is still not here: the mark stays.
    await new Promise(resolve => setTimeout(resolve, 1_500));
    expect(frame()?.hasAttribute('data-pending')).toBe(true);

    taskChunk.release();
    await waitFor(() => expect(frame()?.hasAttribute('data-pending')).toBe(false), {
      timeout: 5_000
    });
  }, 20_000);

  // Last in the file: it asks for the tasks chunk, which the test above has to be first to do.
  it('keeps the landing editor in the Studio, only in a build with it, and keeps it open (097)', async () => {
    // A space without montages: the Studio has the editor and nothing else.
    const team = makeTeam();
    const client = makeClient({
      listTeams: vi.fn().mockResolvedValue([team]),
      listMaterials: vi.fn().mockResolvedValue([])
    });
    const user = userEvent.setup();
    vi.stubEnv('VITE_LANDING_EDITOR', 'on');
    renderEnteredSpace(client, team.id);
    expect(await screen.findByRole('link', { name: /^Tasks/ })).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Landing editor' })).toBeNull();
    // No «still being built» question before it.
    await user.click(screen.getByRole('link', { name: 'Studio' }));
    await user.click(await screen.findByRole('button', { name: 'Create' }));
    const open = await screen.findByRole('textbox', { name: 'open landing' });
    expect(window.location.pathname).toBe(`/team/${team.id}/studio/landing`);
    expect((open as HTMLInputElement).value).toBe(team.id);

    await user.click(screen.getByRole('link', { name: /^Tasks/ }));
    await waitFor(() =>
      expect(open.closest<HTMLElement>('[data-section-panel]')!.hidden).toBe(true)
    );
    await user.click(screen.getByRole('link', { name: 'Studio' }));
    // The same field, not a new one: what was open in it is still open.
    expect(screen.getByRole('textbox', { name: 'open landing' })).toBe(open);

    // Named by `G D` from another tab, the editor comes back with the landing that was open.
    await user.click(screen.getByRole('button', { name: 'pick a landing' }));
    await user.click(screen.getByRole('link', { name: /^Tasks/ }));
    await user.keyboard('gd');
    await waitFor(() =>
      expect(window.location.pathname).toBe(`/team/${team.id}/studio/landing/l1`)
    );
  }, 15_000);
});
