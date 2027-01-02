// @vitest-environment jsdom
/** The team where it stands: «Команда» of the settings, for its head and for whoever is in it. */
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { CrewMine } from '../apps/web/src/api/crew-people';
import { TeamApiError } from '../apps/web/src/api/team';
import { ToastProvider } from '../apps/web/src/components/toast';
import { crewOf, crewPlace, crewServer } from './support/crew-people';

const api = vi.hoisted(() => ({
  read: vi.fn(),
  set: vi.fn(),
  crew: vi.fn(),
  remove: vi.fn(),
  leave: vi.fn(),
  setGives: vi.fn()
}));
vi.mock('../apps/web/src/api/team-inserts', async load => {
  const real = await load<typeof import('../apps/web/src/api/team-inserts')>();
  return {
    ...real,
    readCrew: api.crew,
    readInsertsReview: async () => null,
    readGivenInserts: async () => null,
    crewApi: { ...real.crewApi, remove: api.remove, leave: api.leave, setGives: api.setGives }
  };
});
vi.mock('../apps/web/src/api/crew-people', async load => ({
  ...(await load<typeof import('../apps/web/src/api/crew-people')>()),
  crewPeopleApi: { read: api.read, set: api.set, add: vi.fn(), buy: vi.fn() }
}));
// The files of a re-stitch have a test of their own (crew-restitch).
vi.mock('../apps/web/src/api/team-restitch-pools', async load => ({
  ...(await load<typeof import('../apps/web/src/api/team-restitch-pools')>()),
  readCrewRestitchSources: async () => null
}));
const { TeamInsertsTab } = await import('../apps/web/src/team/inserts/TeamInsertsTab');

const places = () => [
  crewPlace('a', { state: 'head', space: 'Goor', person: 'Голова' }),
  crewPlace('b', { space: 'Обід', person: 'Сова' }),
  crewPlace('c', { space: 'Вечеря', person: 'Пугач' })
];
const open = (teamId: string) =>
  render(
    <ToastProvider>
      <TeamInsertsTab teamId={teamId} client={{} as never} />
    </ToastProvider>
  ).container;
const row = async (person: string) => within(await screen.findByRole('listitem', { name: person }));
const mine = (over: Partial<CrewMine> = {}): CrewMine => ({
  role: 'joined',
  person: 'Голова',
  held: true,
  gb: 30,
  usedGb: 5,
  back: { kind: 'room', bytes: 5_000_000_000, days: null },
  ...over
});
const inTeam = { role: 'joined', head: 'Голова', gives: 'off', clips: 0, spaces: 2, tell: false };

let server: ReturnType<typeof crewServer>;
beforeEach(() => {
  localStorage.setItem('language', 'uk');
  server = crewServer(places());
  api.read.mockReset().mockImplementation(async () => server.lead());
  api.set.mockReset().mockImplementation(server.client.set);
  api.crew.mockReset().mockImplementation(async () => crewOf(server.lead().places));
  api.remove.mockReset().mockImplementation(async (_home, id: string) => void server.drop(id));
  api.setGives.mockReset().mockResolvedValue(undefined);
  api.leave.mockReset().mockResolvedValue(undefined);
});
afterEach(cleanup);

it('has a person gone from every list once they are taken off the team', async () => {
  open('tab-remove');
  fireEvent.click((await row('Пугач')).getByRole('button', { name: 'Дії: Пугач' }));
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Прибрати з команди' }));
  const asked = within(await screen.findByRole('dialog', { name: 'Прибрати з команди: Пугач?' }));
  expect(
    asked.getByText(/Пам’ять простору стане 25\sГБ\. Файли залишаться\./u).textContent
  ).toContain('Командні картинки й відео для зашивки зникнуть одразу');
  fireEvent.click(asked.getByRole('button', { name: 'Прибрати з команди' }));
  await waitFor(() => expect(api.remove).toHaveBeenCalledWith('tab-remove', 'c'));
  await waitFor(() => expect(screen.queryByText('Пугач')).toBeNull());
  expect(screen.queryByText('Вечеря')).toBeNull();
  expect((await row('Сова')).getByText('Обід')).toBeTruthy();
});

it('reads the team anew after a change, and the people once', async () => {
  open('tab-give');
  const second = await row('Сова');
  await waitFor(() => expect(api.crew).toHaveBeenCalledTimes(1));
  fireEvent.click(second.getByRole('button', { name: 'Більше пам’яті: Сова' }));
  await waitFor(() => expect(api.set).toHaveBeenCalledWith('tab-give', 'b', { gb: 35 }));
  await waitFor(() => expect(api.crew).toHaveBeenCalledTimes(2));
  expect(api.read).toHaveBeenCalledTimes(1);
});

const ASK = 'Попросити ділитися вставками';
/** What the menu of the person says of their inserts. */
const inserts = async (name: string) => {
  fireEvent.click((await row('Сова')).getByRole('button', { name: 'Дії: Сова' }));
  return screen.findByRole('menuitem', { name });
};
const gives = (state: 'on' | 'off' | 'asked') =>
  api.crew.mockImplementation(async () => {
    const team = crewOf(server.lead().places);
    return {
      ...team,
      spaces:
        team.role === 'head'
          ? team.spaces.map(space => (space.id === 'b' ? { ...space, gives: state } : space))
          : []
    };
  });

it('asks a person to share their inserts, says so, and keeps what came of it in the menu', async () => {
  open('tab-ask');
  api.setGives.mockImplementation(async () => void gives('asked'));
  fireEvent.click(await inserts(ASK));
  expect(await screen.findByText('Запит надіслано: Сова')).toBeTruthy();
  expect(api.setGives).toHaveBeenCalledWith('tab-ask', 'b', true);
  const block = within(await screen.findByRole('list', { name: 'Хто дає вставки' }));
  expect(block.getByText('Сова')).toBeTruthy();
  expect(block.getByText('Чекаємо відповіді')).toBeTruthy();
  const asked = await inserts('Вставки: чекаємо відповіді');
  expect(asked.getAttribute('aria-disabled')).toBe('true');
  fireEvent.click(asked);
  expect(api.setGives).toHaveBeenCalledTimes(1);
});

it('says in the menu that a person shares their inserts', async () => {
  gives('on');
  open('tab-shares');
  const item = await inserts('Вставки: ділиться');
  expect(item.getAttribute('aria-disabled')).toBe('true');
});

it('can ask again whoever refused, and says nothing was sent when it was not', async () => {
  gives('off');
  open('tab-again');
  api.setGives.mockRejectedValue(new TeamApiError('NOT_FOUND', false));
  const item = await inserts(ASK);
  expect(item.getAttribute('aria-disabled')).not.toBe('true');
  fireEvent.click(item);
  expect(await screen.findByRole('alert')).toBeTruthy();
  expect(screen.queryByText(/^Запит надіслано/u)).toBeNull();
  expect(await inserts(ASK)).toBeTruthy();
});

it('says that the people did not come, and reads them again by a press', async () => {
  api.read.mockRejectedValueOnce(new Error('offline'));
  open('tab-refused');
  fireEvent.click(await screen.findByRole('button', { name: 'Повторити' }));
  expect((await row('Сова')).getByText('Обід')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Повторити' })).toBeNull();
});

it('shows whoever is in it the head and their own room, and says what leaving costs', async () => {
  api.crew.mockImplementation(async () => inTeam);
  api.read.mockImplementation(async () => mine());
  open('tab-joined');
  expect(await screen.findByText('Голова: Голова')).toBeTruthy();
  expect(await screen.findByText(/^Вам дано: 30\sГБ$/u)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Вийти з команди' }));
  const words = (await screen.findByRole('dialog')).textContent;
  expect(words).toMatch(/Пам’ять простору стане 5\sГБ\. Файли залишаться\./u);
  expect(words).toContain('Командні картинки й відео для зашивки зникнуть одразу');
});

it('promises the days of the own plan to who has them, and no room under a head without a plan', async () => {
  api.crew.mockImplementation(async () => inTeam);
  api.read.mockImplementation(async () =>
    mine({ held: false, gb: null, back: { kind: 'plan', bytes: 0, days: 12 } })
  );
  open('tab-own-days');
  fireEvent.click(await screen.findByRole('button', { name: 'Вийти з команди' }));
  expect(await screen.findByText(/Простір повернеться на власний тариф: 12 днів\./u)).toBeTruthy();
  expect(screen.queryByText(/Вам дано/u)).toBeNull();
});

it('tells the person that their space will close, and that the files can still be taken out', async () => {
  api.crew.mockImplementation(async () => inTeam);
  api.read.mockImplementation(async () =>
    mine({ back: { kind: 'closes', bytes: 25_000_000_000, days: null, exit: true } })
  );
  open('tab-closes');
  fireEvent.click(await screen.findByRole('button', { name: 'Вийти з команди' }));
  const words = (await screen.findByRole('dialog')).textContent;
  expect(words).toMatch(
    /Простір закриється.*Файли збережуться\. Ви зможете лише скачати або видалити їх\./u
  );
  expect(words).not.toMatch(/Пам’ять простору/u);
});

it('promises the files of a space that will close only when the server says they can be taken', async () => {
  api.crew.mockImplementation(async () => inTeam);
  api.read.mockImplementation(async () =>
    mine({ back: { kind: 'closes', bytes: 25_000_000_000, days: null } })
  );
  open('tab-closes-for-good');
  fireEvent.click(await screen.findByRole('button', { name: 'Вийти з команди' }));
  const words = (await screen.findByRole('dialog')).textContent;
  expect(words).toMatch(/Простір закриється.*Файли збережуться\./u);
  expect(words).not.toMatch(/скачати/u);
});

it.each([
  [
    'closes',
    true,
    /Простір закриється.*Файли збережуться.*Власник зможе лише скачати або видалити їх\./u
  ],
  ['closes', false, /Простір закриється.*Файли збережуться\.(?!.*скачати)/u],
  ['plan', false, /Простір повернеться на власний тариф\./u]
] as const)('tells the head before they take a person off: %s, %s', async (kind, exit, words) => {
  server = crewServer([
    crewPlace(`tab-head-${kind}-${exit}`, { state: 'head', space: 'Дім', person: 'Голова' }),
    crewPlace('c', {
      space: 'Вечеря',
      person: 'Пугач',
      back: { kind, bytes: 25_000_000_000, days: null, exit }
    })
  ]);
  api.read.mockImplementation(async () => server.lead());
  open(`tab-head-${kind}-${exit}`);
  fireEvent.click((await row('Пугач')).getByRole('button', { name: 'Дії: Пугач' }));
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Прибрати з команди' }));
  expect((await screen.findByRole('dialog')).textContent).toMatch(words);
  expect(api.remove).not.toHaveBeenCalled();
});

it('draws nothing for a space of no team', async () => {
  api.crew.mockImplementation(async () => ({ role: 'none' }));
  api.read.mockImplementation(async () => ({ role: 'none' }));
  const container = open('tab-none');
  await waitFor(() => expect(api.crew).toHaveBeenCalledWith('tab-none'));
  await waitFor(() => expect(container.textContent).toBe(''));
});
