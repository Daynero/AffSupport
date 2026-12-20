// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { TeamTaskWork } from '@video-compressor/shared';
import { parseTeamTaskWork, parseTeamWorkTasks } from '@video-compressor/shared';

/*
 * 089, US7: the work started from a task's file comes back to the task — the catalogs with their
 * state and address — and the launch carries the task it was started from.
 */

const state = vi.hoisted(() => ({ copy: vi.fn() }));
vi.mock('../apps/web/src/api/team', async original => {
  const real = await original<typeof import('../apps/web/src/api/team')>();
  return {
    ...real,
    launchApi: { ...real.launchApi, list: async () => ({ items: [], nextCursor: null }) }
  };
});

const { TaskWork } = await import('../apps/web/src/team/tasks/TaskWork');
const { launchOriginTask, readLaunchSeed, stashLaunchSeed } =
  await import('../apps/web/src/team/launches/launchSeed');

const TEAM = '17d5b2c2-fffd-49c3-a006-d86317450be0';
const TASK = '6a1308aa-f31a-437a-b043-596478ca90f6';
const ATTEMPT = '7b1308aa-f31a-437a-b043-596478ca90f7';
const WHO = '8c1308aa-f31a-437a-b043-596478ca90f8';

const catalog = (ordinal: number, over: Partial<TeamTaskWork['catalogs'][number]> = {}) => ({
  attemptId: ATTEMPT,
  ordinal,
  state: 'ready' as const,
  catalogId: WHO,
  name: `Pro Caps TR ${ordinal}`,
  url: `https://docs.example.com/sheet/${ordinal}`,
  startedAt: '2026-12-20T10:00:00.000Z',
  startedBy: WHO,
  startedByLabel: 'Oleksii',
  ...over
});

beforeEach(() => {
  localStorage.setItem('language', 'en');
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText: state.copy.mockResolvedValue(undefined) }
  });
});
afterEach(() => {
  cleanup();
  localStorage.clear();
  sessionStorage.clear();
  state.copy.mockReset();
});

it('shows nothing for a task that has produced nothing', async () => {
  const listTaskWork = vi.fn(async () => ({ catalogs: [], launches: [] }));
  const { container } = render(<TaskWork teamId={TEAM} taskId={TASK} client={{ listTaskWork }} />);
  await waitFor(() => expect(listTaskWork).toHaveBeenCalledOnce());
  expect(container.innerHTML).toBe('');
});

it('lists the catalogs with who started them, and copies the address of a ready one', async () => {
  const listTaskWork = vi.fn(async () => ({
    catalogs: [catalog(1), catalog(2, { state: 'failed', url: null })],
    launches: []
  }));
  render(<TaskWork teamId={TEAM} taskId={TASK} client={{ listTaskWork }} />);
  expect(await screen.findByText('Pro Caps TR 1')).toBeTruthy();
  expect(screen.getByText('Pro Caps TR 2')).toBeTruthy();
  // Who started the batch is said once, on its first catalog.
  expect(screen.getAllByText('Oleksii')).toHaveLength(1);
  const copy = screen.getAllByRole('button', { name: 'Copy link' });
  expect(copy).toHaveLength(1);
  fireEvent.click(copy[0]!);
  await waitFor(() => expect(state.copy).toHaveBeenCalledWith('https://docs.example.com/sheet/1'));
  expect(await screen.findByRole('button', { name: 'Copied' })).toBeTruthy();
});

it('asks again while a catalog is still being made, and stops when it is ready', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const answers: TeamTaskWork[] = [
    { catalogs: [catalog(1, { state: 'running', name: null, url: null })], launches: [] },
    { catalogs: [catalog(1)], launches: [] }
  ];
  let calls = 0;
  const listTaskWork = vi.fn(async () => answers[Math.min(calls++, 1)]!);
  render(<TaskWork teamId={TEAM} taskId={TASK} client={{ listTaskWork }} />);
  expect(await screen.findByText('Catalog 1')).toBeTruthy();
  await vi.advanceTimersByTimeAsync(4_100);
  expect(await screen.findByText('Pro Caps TR 1')).toBeTruthy();
  await vi.advanceTimersByTimeAsync(9_000);
  expect(listTaskWork).toHaveBeenCalledTimes(2);
  vi.useRealTimers();
});

it('a failed read leaves the task without the section', async () => {
  const listTaskWork = vi.fn(async () => {
    throw new Error('TEAM_TRANSPORT_UNAVAILABLE');
  });
  const { container } = render(<TaskWork teamId={TEAM} taskId={TASK} client={{ listTaskWork }} />);
  await waitFor(() => expect(listTaskWork).toHaveBeenCalledOnce());
  expect(container.innerHTML).toBe('');
});

it('a launch started from an open task carries that task', () => {
  expect(launchOriginTask(TEAM, `/team/${TEAM}/tasks?task=${TASK}`)).toBe(TASK);
  expect(launchOriginTask(TEAM, `/team/${TEAM}/tasks`)).toBeNull();
  expect(launchOriginTask(TEAM, `/team/${TEAM}?task=${TASK}`)).toBeNull();
  expect(launchOriginTask(WHO, `/team/${TEAM}/tasks?task=${TASK}`)).toBeNull();
  expect(launchOriginTask(TEAM, `/team/${TEAM}/tasks?task=not-a-task`)).toBeNull();

  const key = stashLaunchSeed(TEAM, {
    mode: 'quick',
    kind: 'video',
    materials: [{ id: WHO, name: 'a.mp4' }],
    taskId: TASK
  });
  expect(readLaunchSeed(TEAM, key)?.taskId).toBe(TASK);
  const plain = stashLaunchSeed(TEAM, {
    mode: 'quick',
    kind: 'video',
    materials: [{ id: WHO, name: 'a.mp4' }]
  });
  expect(readLaunchSeed(TEAM, plain)).not.toHaveProperty('taskId');
});

it('reads the answers of the database, and refuses what is not them', () => {
  expect(parseTeamTaskWork({ catalogs: [catalog(1)], launches: [TASK] })).toEqual({
    catalogs: [catalog(1)],
    launches: [TASK]
  });
  expect(
    parseTeamTaskWork({ catalogs: [catalog(1, { url: 'javascript:alert(1)' })], launches: [] })
  ).toBeNull();
  expect(
    parseTeamTaskWork({ catalogs: [{ ...catalog(1), state: 'canceled' }], launches: [] })
  ).toBeNull();
  expect(parseTeamTaskWork({ catalogs: [] })).toBeNull();
  const row = { attemptId: ATTEMPT, launchId: null, taskId: TASK, title: 'launch', status: 'todo' };
  expect(parseTeamWorkTasks([row])).toEqual([row]);
  expect(parseTeamWorkTasks([{ ...row, attemptId: null }])).toBeNull();
  expect(parseTeamWorkTasks([{ ...row, status: 'gone' }])).toBeNull();
});
