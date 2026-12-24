// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AgentContextOverride } from '../apps/web/src/AgentContext';
import { analytics } from '../apps/web/src/analytics/service';
import { FOLDER_COMPUTER, signOutGate } from '../apps/web/src/auth/sign-out-gate';
import { translateFolder, type FolderKey } from '../apps/web/src/team/space-folder/folder-copy';
import { FolderSignOut } from '../apps/web/src/team/space-folder/FolderSignOut';
import SignOutGuard from '../apps/web/src/team/space-folder/SignOutGuard';
import { SPACE_FOLDER_CAPABILITY, type SpaceFolder } from '../packages/shared/src/index';
import { fakeAgentValue } from './support/fake-agent';
import { aFolder, FakeProgram, FakeServer, played } from './support/fake-space-folder';

/** «Вийти» with files that are only on this Mac: nothing is lost without a word. */

vi.mock('../apps/web/src/api/client', async original => ({
  ...(await original<typeof import('../apps/web/src/api/client')>()),
  ...(await import('./support/fake-space-folder')).programRequests
}));
vi.mock(
  '../apps/web/src/api/useAgentEventStream',
  async () => (await import('./support/fake-space-folder')).programStream
);
vi.mock('../apps/web/src/lib/supabase', async original => ({
  ...(await original<typeof import('../apps/web/src/lib/supabase')>()),
  ...(await import('./support/fake-space-folder')).serverRequests
}));

const t = (key: FolderKey) => translateFolder('uk', key);
const PERSON = 'b2b0a3d4-91c7-4f0e-8d55-0a9e7c3f2b22';
const OTHER = 'c3c1b4e5-a2d8-4a1f-9e66-1bae8d4a3c33';
const TEAM = '20000000-0000-4000-8000-000000000001';
const file = (id: string) => ({ id, name: `${id}.mp4`, fraction: null, problem: null });
const mine = (about: Partial<SpaceFolder> = {}, person = PERSON) =>
  aFolder({ team: TEAM, person }, about);
const settle = () => act(async () => void (await new Promise(resolve => setTimeout(resolve, 20))));

function guard() {
  return render(
    <AgentContextOverride
      value={fakeAgentValue({ capabilities: ['event-stream', SPACE_FOLDER_CAPABILITY] })}
    >
      <SignOutGuard />
    </AgentContextOverride>
  );
}
/** Presses «Вийти»; the answer is `null` until it is given. */
function signOut() {
  const said = { go: null as boolean | null };
  act(() => {
    void signOutGate(PERSON)?.then(go => {
      said.go = go;
    });
  });
  return said;
}
const outs = () => played.program.asked('sign-out');

/** What the page keeps of this computer once a folder has been here. */
const COMPUTER = { installation: 'mac-0001', hostHash: 'a'.repeat(64) };
const remember = () => localStorage.setItem(FOLDER_COMPUTER, JSON.stringify(COMPUTER));
const never = () => new Promise<never>(() => undefined);

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem('language', 'uk');
  played.program = new FakeProgram();
  played.server = new FakeServer(PERSON);
  vi.spyOn(analytics, 'track').mockImplementation(() => undefined);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('signing out with a folder on this Mac', () => {
  it('asks nothing when there is no folder of this person', async () => {
    played.program.folders = [mine({ unsent: 4, files: [file('a')] }, OTHER)];
    guard();
    const said = signOut();
    await settle();
    expect(said.go).toBe(true);
    expect(outs()).toEqual([]);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('takes the folder away by itself when everything has been sent', async () => {
    played.program.folders = [mine()];
    guard();
    const said = signOut();
    await settle();
    expect(said.go).toBe(true);
    expect(outs()).toEqual([{ person: PERSON, action: 'sign-out' }]);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('asks about files that have not gone up; closing the window is «stay»', async () => {
    played.program.folders = [mine({ unsent: 2, files: [file('a'), file('b')] })];
    guard();
    const said = signOut();
    expect(await screen.findByRole('dialog', { name: '2 файли ще не надіслано' })).toBeTruthy();
    expect(said.go).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: t('teamClose') }));
    await settle();
    expect(said.go).toBe(false);
    expect(outs()).toEqual([]);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('leaves them on this Mac when told so', async () => {
    played.program.folders = [mine({ unsent: 2, files: [file('a'), file('b')] })];
    guard();
    const said = signOut();
    const dialog = await screen.findByRole('dialog');
    await userEvent.click(
      within(dialog).getByRole('button', { name: t('teamSpaceFolderSignOutLeave') })
    );
    await settle();
    expect(said.go).toBe(true);
    expect(outs()).toHaveLength(1);
  });

  it('waits for them and then signs out by itself', async () => {
    played.program.folders = [mine({ unsent: 1, files: [file('a')] })];
    guard();
    const said = signOut();
    const dialog = await screen.findByRole('dialog');
    await userEvent.click(within(dialog).getByRole('button', { name: t('teamSpaceFolderWait') }));
    await settle();
    expect(said.go).toBeNull();
    played.program.goes({ unsent: 0, files: [] });
    await settle();
    expect(said.go).toBe(true);
    expect(outs()).toHaveLength(1);
  });

  it('does not offer to wait without a connection', async () => {
    played.program.folders = [mine({ connection: 'offline', unsent: 1, files: [file('a')] })];
    guard();
    signOut();
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(t('teamSpaceFolderOffline'))).toBeTruthy();
    expect(within(dialog).queryByRole('button', { name: t('teamSpaceFolderWait') })).toBeNull();
  });

  it('does not hold a person by a program that is silent', async () => {
    vi.useFakeTimers();
    played.program.silent = true;
    guard();
    const said = signOut();
    await act(() => vi.advanceTimersByTimeAsync(1_900));
    expect(said.go).toBeNull();
    await act(() => vi.advanceTimersByTimeAsync(2_200));
    expect(said.go).toBe(true);
  });

  it('keeps the person signed in when the program goes in the middle of the question', async () => {
    played.program.folders = [mine({ unsent: 1, files: [file('a')] })];
    const view = guard();
    const said = signOut();
    await screen.findByRole('dialog');
    view.unmount();
    await settle();
    expect(said.go).toBe(false);
    expect(signOutGate(PERSON)).toBeNull();
  });
});

describe('the server ends the folders of whoever signs out', () => {
  /** As the page draws it: with the program out of reach, the guard stands only for what is remembered. */
  const page = () =>
    render(
      <AgentContextOverride value={fakeAgentValue({ capabilities: [] })}>
        <FolderSignOut />
      </AgentContextOverride>
    );

  it('is asked with no program to be heard of', async () => {
    remember();
    page();
    const said = { go: null as boolean | null };
    await waitFor(() => {
      const gate = signOutGate(PERSON);
      if (!gate) throw new Error('nothing stands in the way yet');
      void gate.then(go => {
        said.go = go;
      });
    });
    await settle();
    expect(said.go).toBe(true);
    expect(played.server.signOuts).toEqual([COMPUTER]);
    expect(outs()).toEqual([]);
  });

  it('is not asked where no folder has been', async () => {
    page();
    await settle();
    expect(signOutGate(PERSON)).toBeNull();
    guard();
    const said = signOut();
    await settle();
    expect(said.go).toBe(true);
    expect(played.server.signOuts).toEqual([]);
  });

  it('is asked after the program has put aside what has not gone up', async () => {
    remember();
    played.program.folders = [mine()];
    const order: string[] = [];
    const { request } = played.program;
    vi.spyOn(played.program, 'request').mockImplementation(async (route, body) => {
      const answer = await request.call(played.program, route, body);
      await new Promise(resolve => setTimeout(resolve, 5));
      order.push(`program, ${played.server.signOuts.length}`);
      return answer;
    });
    guard();
    const said = signOut();
    await waitFor(() => expect(said.go).toBe(true));
    expect(order).toEqual(['program, 0']);
    expect(played.server.signOuts).toEqual([COMPUTER]);
  });

  it('is asked also when the program knows of no folder of this person', async () => {
    remember();
    played.program.folders = [mine({ unsent: 4, files: [file('a')] }, OTHER)];
    guard();
    const said = signOut();
    await settle();
    expect(said.go).toBe(true);
    expect(outs()).toEqual([]);
    expect(played.server.signOuts).toEqual([COMPUTER]);
  });

  it('is not kept waiting by a program that is silent', async () => {
    vi.useFakeTimers();
    remember();
    played.program.silent = true;
    vi.spyOn(played.program, 'request').mockImplementation(never);
    guard();
    const said = signOut();
    await act(() => vi.advanceTimersByTimeAsync(1_900));
    expect(played.server.signOuts).toEqual([]);
    expect(said.go).toBeNull();
    await act(() => vi.advanceTimersByTimeAsync(200));
    expect(played.server.signOuts).toEqual([COMPUTER]);
    expect(said.go).toBe(true);
  });

  it.each([false, true])('holds a person four seconds at most, silent: %s', async silent => {
    vi.useFakeTimers();
    remember();
    played.program.folders = [mine()];
    played.program.silent = silent;
    played.server.answersAfter = never();
    guard();
    const said = signOut();
    // What the program says is drawn when this ends, and only then does the time begin.
    await act(() => vi.advanceTimersByTimeAsync(0));
    await act(() => vi.advanceTimersByTimeAsync(3_900));
    expect(played.server.signOuts).toEqual([COMPUTER]);
    expect(said.go).toBeNull();
    await act(() => vi.advanceTimersByTimeAsync(200));
    expect(said.go).toBe(true);
  });

  it('lets a person go when it refuses', async () => {
    remember();
    played.program.folders = [mine()];
    played.server.refuses.push({ code: 'INTERNAL', status: 500 });
    guard();
    const said = signOut();
    await settle();
    expect(said.go).toBe(true);
    expect(outs()).toHaveLength(1);
  });

  it('is not asked when the person stays', async () => {
    remember();
    played.program.folders = [mine({ unsent: 1, files: [file('a')] })];
    guard();
    const said = signOut();
    await screen.findByRole('dialog');
    await userEvent.click(screen.getByRole('button', { name: t('teamClose') }));
    await settle();
    expect(said.go).toBe(false);
    expect(played.server.signOuts).toEqual([]);
  });
});
