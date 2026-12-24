// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AgentContextOverride } from '../apps/web/src/AgentContext';
import { analytics } from '../apps/web/src/analytics/service';
import { signOutGate } from '../apps/web/src/auth/sign-out-gate';
import { translateFolder, type FolderKey } from '../apps/web/src/team/space-folder/folder-copy';
import SignOutGuard from '../apps/web/src/team/space-folder/SignOutGuard';
import { SPACE_FOLDER_CAPABILITY, type SpaceFolder } from '../packages/shared/src/index';
import { fakeAgentValue } from './support/fake-agent';
import { aFolder, FakeProgram, played } from './support/fake-space-folder';

/** «Вийти» with files that are only on this Mac: nothing is lost without a word. */

vi.mock('../apps/web/src/api/client', async original => ({
  ...(await original<typeof import('../apps/web/src/api/client')>()),
  ...(await import('./support/fake-space-folder')).programRequests
}));
vi.mock(
  '../apps/web/src/api/useAgentEventStream',
  async () => (await import('./support/fake-space-folder')).programStream
);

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

beforeEach(() => {
  localStorage.setItem('language', 'uk');
  played.program = new FakeProgram();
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
    await act(() => vi.advanceTimersByTimeAsync(4_200));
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
