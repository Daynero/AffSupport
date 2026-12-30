// @vitest-environment jsdom
/** The shares where they stand: under the spaces of the team, in «Команда» of the settings. */
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Crew } from '../apps/web/src/api/team-inserts';
import type { CrewAmount, CrewShares } from '../apps/web/src/api/crew-shares';

const server = vi.hoisted(() => ({
  joined: ['b', 'c'],
  share: { gb: 30, buyers: 2, helpers: 1 },
  role: 'head' as 'head' | 'joined' | 'none',
  readShares: vi.fn(),
  readCrew: vi.fn(),
  give: vi.fn(),
  remove: vi.fn()
}));
vi.mock('../apps/web/src/api/team-inserts', async load => {
  const real = await load<typeof import('../apps/web/src/api/team-inserts')>();
  return {
    ...real,
    readCrew: server.readCrew,
    readInsertsReview: async () => null,
    readGivenInserts: async () => null,
    crewApi: { ...real.crewApi, remove: server.remove }
  };
});
vi.mock('../apps/web/src/api/crew-shares', async load => ({
  ...(await load<typeof import('../apps/web/src/api/crew-shares')>()),
  crewSharesApi: { read: server.readShares, give: server.give }
}));
// The files of a re-stitch have a test of their own (crew-restitch).
vi.mock('../apps/web/src/api/team-restitch-pools', async load => ({
  ...(await load<typeof import('../apps/web/src/api/team-restitch-pools')>()),
  readCrewRestitchSources: async () => null
}));
const { TeamInsertsTab } = await import('../apps/web/src/team/inserts/TeamInsertsTab');
const { CrewMembership } = await import('../apps/web/src/team/inserts/CrewView');

const names: Record<string, string> = { a: 'Goor', b: 'Обід', c: 'Вечеря' };
const crew = (): Crew => {
  if (server.role === 'none') return { role: 'none' };
  if (server.role === 'joined')
    return {
      role: 'joined',
      head: 'head@example.com',
      home: 'Goor',
      gives: 'off',
      clips: 0,
      spaces: 2,
      bySoty: false,
      since: '2026-12-30T10:00:00Z'
    };
  return {
    role: 'head',
    asks: [],
    spaces: ['a', ...server.joined].map(id => ({
      id,
      name: names[id]!,
      owner: `${id}@example.com`,
      own: id === 'a',
      people: [],
      usedBytes: id === 'b' ? 250_000_000 : 0,
      capacityBytes: (id === 'b' ? server.share.gb : 10) * 1024 ** 3,
      lapsed: false,
      gives: 'off',
      clips: null,
      total: null
    }))
  };
};
const shares = (): CrewShares => {
  if (server.role === 'none') return { role: 'none' };
  if (server.role === 'joined') return { role: 'joined', ...server.share };
  return {
    role: 'head',
    needs: { gb: 1, buyers: 1, helpers: 0 },
    shared: {
      until: '2027-01-28',
      pool: { gb: 120, buyers: 9, helpers: 3 },
      free: { gb: 40, buyers: 3, helpers: 1 },
      spaces: ['a', ...server.joined].map(id => ({
        id,
        name: names[id]!,
        owner: `${id}@example.com`,
        own: id === 'a',
        usedGb: 0,
        usedBuyers: 1,
        people: 1,
        ...(id === 'b' ? server.share : { gb: 10, buyers: 1, helpers: 0 })
      }))
    }
  };
};
const open = (teamId: string) =>
  render(<TeamInsertsTab teamId={teamId} client={{} as never} />).container;
const dividing = () => screen.findByRole('region', { name: 'Частки тарифу' });

beforeEach(() => {
  localStorage.setItem('language', 'uk');
  server.joined = ['b', 'c'];
  server.share = { gb: 30, buyers: 2, helpers: 1 };
  server.role = 'head';
  server.readCrew.mockReset().mockImplementation(async () => crew());
  server.readShares.mockReset().mockImplementation(async () => shares());
  server.give.mockReset().mockImplementation(async (_home, _id, share: CrewAmount) => {
    server.share = share;
    return shares();
  });
  server.remove.mockReset().mockImplementation(async (_home, id: string) => {
    server.joined = server.joined.filter(one => one !== id);
  });
});
afterEach(cleanup);

it('has the shares of a space gone with the space', async () => {
  open('tab-remove');
  expect(within(await dividing()).getByText('Вечеря')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Дії: Вечеря' }));
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Прибрати з команди' }));
  expect(
    await screen.findByText(/Командні картинки й відео для зашивки зникнуть одразу/u)
  ).toBeTruthy();
  fireEvent.click(await screen.findByRole('button', { name: 'Прибрати з команди' }));
  await waitFor(() => expect(server.remove).toHaveBeenCalledWith('tab-remove', 'c'));
  await waitFor(() => expect(screen.queryByText('Вечеря')).toBeNull());
  expect(within(await dividing()).getByText('Обід')).toBeTruthy();
  expect(server.readShares).toHaveBeenCalledTimes(2);
});

it('says on the way out of a team that its re-stitch files stop at once', async () => {
  render(
    <CrewMembership
      head="Обід"
      asked={false}
      gives="off"
      clips={0}
      spaces={0}
      busy={false}
      onJoin={() => undefined}
      onDecline={() => undefined}
      onGives={() => undefined}
      onLeave={() => undefined}
    />
  );
  fireEvent.click(screen.getByRole('button', { name: 'Вийти з команди' }));
  expect(
    await screen.findByText(/Командні картинки й відео для зашивки зникнуть одразу/u)
  ).toBeTruthy();
});

it('says at once how much room a space has after its share is changed', async () => {
  open('tab-give');
  const second = within(
    within(await dividing())
      .getByText('Обід')
      .closest('li')!
  );
  await waitFor(() => expect(server.readCrew).toHaveBeenCalledTimes(1));
  fireEvent.click(second.getByRole('button', { name: 'Обід: Більше баєрів' }));
  await waitFor(() => expect(server.give).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(server.readCrew).toHaveBeenCalledTimes(2));
  // The team is the same one, so the shares were not read again.
  expect(server.readShares).toHaveBeenCalledTimes(1);
});

it('says that the shares did not come, and reads them again by a press', async () => {
  server.readShares.mockRejectedValueOnce(new Error('offline'));
  open('tab-refused');
  const place = within(await dividing());
  fireEvent.click(await place.findByRole('button', { name: 'Повторити' }));
  expect(await place.findByText('Обід')).toBeTruthy();
  expect(place.queryByRole('button', { name: 'Повторити' })).toBeNull();
});

it('names what is free, and the used room in the words of the team above', async () => {
  open('tab-words');
  const place = within(await dividing());
  expect(await place.findByText('Вільно')).toBeTruthy();
  const second = place.getByText('Обід').closest('li')!;
  await waitFor(() => expect(second.textContent).toContain('250 МБ'));
});

it('shows whoever joined their share, and a space of no team nothing', async () => {
  server.role = 'joined';
  open('tab-joined');
  expect(await screen.findByText('30 ГБ · 2 баєри · 1 помічник')).toBeTruthy();
  cleanup();
  server.role = 'none';
  const container = open('tab-none');
  await waitFor(() => expect(server.readCrew).toHaveBeenCalledWith('tab-none'));
  expect(container.textContent).toBe('');
});
