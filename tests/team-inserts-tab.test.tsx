// @vitest-environment jsdom
import React from 'react';
import { cleanup, render, renderHook, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AiCreditsStatus } from '@video-compressor/shared';
import { rememberSpaceBackend } from '../apps/web/src/api/space-storage';
import { crewPeopleApi, type CrewPeople } from '../apps/web/src/api/crew-people';
import * as api from '../apps/web/src/api/team-inserts';
import type { Crew, GivenInserts, InsertsReview } from '../apps/web/src/api/team-inserts';
import { AuthContextOverride } from '../apps/web/src/auth/AuthContext';
import { ToastProvider } from '../apps/web/src/components/toast';
import * as access from '../apps/web/src/credits/access';
import * as credits from '../apps/web/src/credits/store';
import type { FolderPickerClient } from '../apps/web/src/team/catalog/FolderPicker';
import {
  crewStore,
  insertsReview,
  refreshGivenInserts
} from '../apps/web/src/team/inserts/givenStore';
import * as runs from '../apps/web/src/team/inserts/insertsRun';
import { TeamInsertsTab } from '../apps/web/src/team/inserts/TeamInsertsTab';
import { useInsertsKeeper } from '../apps/web/src/team/inserts/useInsertsKeeper';
import { adminAuthStub } from './support/auth-stub';
import { crewOf, crewPlace, crewServer } from './support/crew-people';
import { AgentContextOverride } from '../apps/web/src/AgentContext';
import { fakeAgentValue } from './support/fake-agent';

const none = { count: 0, names: [] };
const folder = (id: string, name: string, over = {}): InsertsReview['roots'][number] => ({
  id,
  name,
  description: '',
  state: 'live',
  leaving: false,
  folders: 1,
  clips: 40,
  changes: { added: none, renamed: none, moved: none, removed: none },
  ...over
});
const NOTHING: InsertsReview = {
  roots: [],
  folders: 0,
  clips: 0,
  waiting: 0,
  preparing: 0,
  left: 0,
  changed: false,
  ready: null,
  spaces: 0,
  run: null
};
const contents = (n: number) => Array.from({ length: n }, (_, i) => `c${i}`);

/** Every test has a space of its own: what was read of one stays with the page. */
let spaces = 0;
let space = '';
let review: InsertsReview;
let crew: Crew;
let people: CrewPeople | null;
let given: GivenInserts;
const start = vi.fn(async () => undefined);
const status = (over: Partial<AiCreditsStatus>) =>
  vi.spyOn(credits, 'useCredits').mockReturnValue({
    status: {
      grant: 100,
      available: 100,
      daily: 100,
      bonus: 0,
      day: '2026-12-29',
      resetsAt: '2026-12-29T22:00:00.000Z',
      paidOpen: true,
      recent: [],
      ...over
    },
    error: false
  });

beforeEach(() => {
  space = `22000000-0000-4000-8000-${String(++spaces).padStart(12, '0')}`;
  localStorage.setItem('language', 'en');
  rememberSpaceBackend(space, 'r2');
  review = NOTHING;
  crew = { role: 'none' };
  people = { role: 'none' };
  given = {
    team: true,
    manage: true,
    content: false,
    resume: false,
    folders: [],
    sources: []
  } as unknown as GivenInserts;
  start.mockClear();
  vi.spyOn(api, 'readInsertsReview').mockImplementation(async () => review);
  vi.spyOn(api, 'readCrew').mockImplementation(async () => crew);
  vi.spyOn(crewPeopleApi, 'read').mockImplementation(async () => people);
  vi.spyOn(api, 'readGivenInserts').mockImplementation(async () => given);
  vi.spyOn(runs, 'startInserts').mockImplementation(start);
  vi.spyOn(access, 'useAiWithheld').mockReturnValue(false);
  access.primeCellsVisible(true);
  status({});
});
afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
});

const client = { listFolderTree: vi.fn(async () => []) } as unknown as FolderPickerClient;
const show = () =>
  render(
    <ToastProvider>
      <TeamInsertsTab teamId={space} client={client} />
    </ToastProvider>
  );

describe('a run the connection cut', () => {
  const away = Object.assign(new Error('away'), { code: 'TEAM_TRANSPORT_UNAVAILABLE' });
  const said = () => document.querySelector('.team-inserts-error')?.textContent;
  const ran = (state: runs.InsertsRunState) =>
    vi.spyOn(runs, 'useInsertsRun').mockReturnValue(state);
  const left = (over = {}) => ({
    ...NOTHING,
    roots: [folder('a', 'Nature')],
    clips: 97,
    waiting: 69,
    left: 500,
    changed: true,
    ...over
  });

  it('is calm while it waits', async () => {
    review = left();
    ran({ run: { done: 28, total: 97, sorting: false, waiting: true }, error: null });
    show();
    expect(await screen.findByText('Waiting for the connection · 28 of 97')).toBeTruthy();
    expect(said()).toBeUndefined();
    expect(screen.getByRole('button', { name: 'Stop' })).toBeTruthy();
  });

  it('says what became of the work, and goes on by one press', async () => {
    // The server still holds the space for the run that was cut.
    const run = { by: null, job: 'mine', done: 28, total: 97, sorting: false, later: false };
    review = left({ run: { ...run, live: true } });
    ran({ run: null, error: { copy: null, cause: away, job: 'mine' } });
    show();
    await waitFor(() =>
      expect(said()).toBe('The connection was lost. What is done is kept, the rest is waiting.')
    );
    await userEvent.click(screen.getByRole('button', { name: 'Resume' }));
    expect(start).toHaveBeenCalledTimes(1);
  });

  it('names the price again when the rest is past the month', async () => {
    review = left({ waiting: 9, left: 0 });
    vi.spyOn(api, 'readInsertsWork').mockResolvedValue([{ id: 'a', contents: contents(9) }]);
    ran({ run: null, error: { copy: null, cause: away, job: 'mine' } });
    show();
    expect(await screen.findByRole('button', { name: /^Resume · \d/u })).toBeTruthy();
  });

  it('is silent when nothing was left after all', async () => {
    review = left({ waiting: 0, changed: false });
    ran({ run: null, error: { copy: null, cause: away, job: 'mine' } });
    show();
    expect(await screen.findByText('Nature')).toBeTruthy();
    expect(said()).toBeUndefined();
  });
});

describe('the team inserts of a space', () => {
  it('has only the way to choose folders while there are none', async () => {
    show();
    expect(await screen.findByRole('button', { name: 'Choose folders' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Analyse/u })).toBeNull();
  });

  it('counts the clips of the space anew among the spaces of the team once they are given', async () => {
    const row = {
      id: space,
      name: 'Head',
      owner: 'Ann',
      own: true,
      people: ['Ann'],
      usedBytes: 0,
      capacityBytes: 1,
      lapsed: false,
      gives: 'on',
      clips: 0,
      total: null
    };
    crew = { role: 'head', spaces: [row], asks: [] } as unknown as Crew;
    review = { ...NOTHING, roots: [folder('a', 'Nature')], waiting: 2, left: 100, changed: true };
    show();
    expect(await screen.findByText('Clips: 0')).toBeTruthy();
    crew = { role: 'head', spaces: [{ ...row, clips: 2 }], asks: [] } as unknown as Crew;
    review = {
      ...review,
      waiting: 0,
      changed: false,
      ready: { clips: 2, at: '2026-12-30T00:00:00.000Z', version: 1 }
    };
    await insertsReview.refresh(space);
    expect(await screen.findByText('Clips: 2')).toBeTruthy();
  });

  it('looks for nothing while the month still has these clips', async () => {
    review = { ...NOTHING, roots: [folder('a', 'Nature')], waiting: 40, left: 100, changed: true };
    show();
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Analyse' }));
    // Not a price was counted, and not a cell is allowed to be spent by the press.
    expect(start).toHaveBeenCalledWith(space, review, {});
  });

  it('says what the press costs, and spends no more than it said', async () => {
    vi.spyOn(api, 'readInsertsWork').mockResolvedValue([{ id: 'a', contents: contents(40) }]);
    review = { ...NOTHING, roots: [folder('a', 'Nature')], waiting: 40, changed: true };
    show();
    const batches = runs.insertBatches([{ id: 'a', contents: contents(40) }], 0);
    const price = runs.priceOf(batches);
    expect(price).toBeGreaterThan(0);
    const button = await screen.findByRole('button', {
      name: new RegExp(`Analyse.*${price}`, 'u')
    });
    await userEvent.setup().click(button);
    expect(start).toHaveBeenCalledWith(space, review, {
      cells: price,
      of: new Set(contents(40))
    });
  });

  it('gives what was only renamed though no cell is left', async () => {
    status({ available: 0, daily: 0 });
    vi.spyOn(api, 'readInsertsWork').mockResolvedValue([{ id: 'a', contents: contents(40) }]);
    review = {
      ...NOTHING,
      roots: [
        folder('a', 'Nature', {
          changes: {
            added: { count: 40, names: ['Peak.mp4'] },
            renamed: { count: 1, names: ['Lake.mp4'] },
            moved: none,
            removed: none
          }
        })
      ],
      waiting: 40,
      changed: true,
      ready: { clips: 12, at: '2026-12-28T10:00:00.000Z', version: 3 }
    };
    show();
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Update' }));
    expect(start).toHaveBeenCalledWith(space, review, {});
  });

  it('shows whose run it is, and stops only its own', async () => {
    const run = {
      by: 'Olena',
      job: 'j',
      done: 12,
      total: 40,
      sorting: false,
      later: false,
      live: true
    };
    review = { ...NOTHING, roots: [folder('a', 'Nature')], waiting: 28, changed: true, run };
    show();
    expect(await screen.findByText(/Olena · Analysing: 12 of 40/u)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Stop|Analyse/u })).toBeNull();
  });

  it('takes a folder out with the next press, and lets it stay', async () => {
    const set = vi.spyOn(api, 'setInsertRoot').mockResolvedValue(undefined as never);
    review = {
      ...NOTHING,
      roots: [folder('a', 'Nature', { leaving: true })],
      changed: true,
      ready: { clips: 40, at: '2026-12-28T10:00:00.000Z', version: 3 }
    };
    show();
    expect(await screen.findByText('Will be removed')).toBeTruthy();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Keep Nature' }));
    expect(set).toHaveBeenCalledWith(space, 'a', { leaving: false });
  });

  it('says what the frames wait for while the app is off, and takes no press', async () => {
    review = {
      ...NOTHING,
      roots: [folder('a', 'Nature')],
      waiting: 3,
      left: 100,
      preparing: 3,
      changed: true
    };
    const at = (connection: 'connected' | 'disconnected') => (
      <AgentContextOverride value={fakeAgentValue({ connection })}>
        <ToastProvider>
          <TeamInsertsTab teamId={space} client={client} />
        </ToastProvider>
      </AgentContextOverride>
    );
    const { rerender } = render(at('disconnected'));
    expect(await screen.findByText('Open Soty on this computer')).toBeTruthy();
    expect(screen.getByRole<HTMLButtonElement>('button', { name: /^Analyse/u }).disabled).toBe(
      true
    );
    rerender(at('connected'));
    expect(await screen.findByText('Preparing frames: 3')).toBeTruthy();
  });

  it('counts the clips too short for a montage', async () => {
    review = {
      ...NOTHING,
      roots: [folder('a', 'Nature')],
      ready: { clips: 3, at: '2026-12-30T00:00:00.000Z', version: 1 }
    };
    given = {
      ...given,
      sources: [{ teamId: space, version: 1, roots: [{ id: 'a', groups: [{ id: 'g' }] }] }]
    } as unknown as GivenInserts;
    const clip = (id: string, durationMs: number | null) => ({ id, durationMs });
    vi.spyOn(api, 'readGivenClips').mockResolvedValue([
      { clips: [clip('1', 2_999), clip('2', 3_000), clip('3', null), clip('4', 900)] }
    ] as unknown as Awaited<ReturnType<typeof api.readGivenClips>>);
    show();
    expect(await screen.findByText('Shorter than 3 s: 2')).toBeTruthy();
  });

  it('says so when the server refused, and is there again after it', async () => {
    vi.spyOn(api, 'readInsertsReview').mockRejectedValueOnce(new Error('offline'));
    show();
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Repeat' }));
    expect(await screen.findByRole('button', { name: 'Choose folders' })).toBeTruthy();
  });

  it('is nothing on a server that knows none', async () => {
    vi.spyOn(api, 'readInsertsReview').mockResolvedValue(null);
    vi.spyOn(api, 'readCrew').mockResolvedValue(null);
    show();
    await waitFor(() => expect(insertsReviewIs(space)).toBe(null));
    expect(screen.queryByRole('button')).toBeNull();
  });
});

/** What the page holds of the space now. */
function insertsReviewIs(teamId: string) {
  return renderHook(() => insertsReview.use(teamId)).result.current.value;
}

describe('a run that waits for the next day', () => {
  const wake = async () => {
    const view = renderHook(() => useInsertsKeeper(space));
    await waitFor(() => expect(api.readGivenInserts).toHaveBeenCalled());
    await refreshGivenInserts(space);
    return view;
  };

  it('goes on once a day, with what is left of the day’s own cells', async () => {
    given = { ...given, resume: true };
    review = { ...NOTHING, waiting: 20 };
    status({ daily: 30, bonus: 500, available: 530 });
    const first = await wake();
    await waitFor(() => expect(start).toHaveBeenCalledWith(space, review, { cells: 30 }));
    first.unmount();
    await wake();
    expect(start).toHaveBeenCalledTimes(1);

    status({ day: '2026-12-30', daily: 100 });
    await wake();
    await waitFor(() => expect(start).toHaveBeenCalledTimes(2));
  });

  it('is nobody else’s to go on with', async () => {
    await wake();
    expect(start).not.toHaveBeenCalled();
  });

  it('is not asked about in a space on Google Drive', async () => {
    rememberSpaceBackend(space, 'drive');
    renderHook(() => useInsertsKeeper(space));
    await Promise.resolve();
    expect(api.readGivenInserts).not.toHaveBeenCalled();
  });
});

describe('the team of a space', () => {
  const joined = (gives: 'off' | 'on'): Crew => ({
    role: 'joined',
    head: 'Roman',
    gives,
    clips: 0,
    spaces: 3,
    tell: false
  });

  it('says who sees the inserts until the team takes them', async () => {
    crew = joined('off');
    review = { ...NOTHING, roots: [folder('a', 'Nature')] };
    show();
    expect(await screen.findByText('Only your space sees them')).toBeTruthy();
    crew = joined('on');
    await crewStore.refresh(space);
    await waitFor(() => expect(screen.queryByText('Only your space sees them')).toBeNull());
  });

  it('asks nobody by a broken email, nor the head by their own', async () => {
    const places = [crewPlace(space, { state: 'head', person: 'Ann' })];
    const server = crewServer(places);
    crew = crewOf(places);
    people = server.lead();
    const add = vi.spyOn(crewPeopleApi, 'add').mockImplementation(server.client.add);
    const auth = adminAuthStub({ user: { email: 'Ann@example.test' } as never });
    render(
      <AuthContextOverride value={auth}>
        <ToastProvider>
          <TeamInsertsTab teamId={space} client={client} />
        </ToastProvider>
      </AuthContextOverride>
    );
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Add a person' }));
    const field = screen.getByRole('textbox', { name: 'Email (Google account)' });
    await user.type(field, 'bob@mail{Enter}');
    expect(await screen.findByText(/^Check the email/u)).toBeTruthy();
    await user.clear(field);
    expect(screen.queryByText(/^Check the email/u)).toBeNull();
    await user.type(field, 'ann@example.test{Enter}');
    expect(await screen.findByText(/^This is your own email\./u)).toBeTruthy();
    expect(add).not.toHaveBeenCalled();
    await user.clear(field);
    await user.type(field, 'bob@example.test{Enter}');
    await waitFor(() => expect(add).toHaveBeenCalledWith(space, 'bob@example.test', 30));
  });

  it('lets a space leave, and reads the team anew', async () => {
    crew = joined('off');
    people = {
      role: 'joined',
      person: 'Roman',
      held: true,
      gb: 30,
      usedGb: 1,
      back: { kind: 'plan', bytes: 0, days: 12 }
    };
    const leave = vi.spyOn(api.crewApi, 'leave').mockImplementation(async () => {
      crew = { role: 'none' };
      people = { role: 'none' };
    });
    show();
    expect(await screen.findByText('Lead: Roman')).toBeTruthy();
    await screen.findByText(/^You have: 30\sGB$/u);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Leave the team' }));
    expect((await screen.findByRole('dialog')).textContent).toContain(
      'The space goes back to its own plan: 12 days.'
    );
    await user.click((await screen.findAllByRole('button', { name: /Leave/u })).at(-1)!);
    await waitFor(() => expect(leave).toHaveBeenCalledWith(space));
    await waitFor(() => expect(screen.queryByText('Lead: Roman')).toBeNull());
    expect(renderHook(() => crewStore.use(space)).result.current.value).toEqual({ role: 'none' });
  });
});
