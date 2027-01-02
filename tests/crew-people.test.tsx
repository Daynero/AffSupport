// @vitest-environment jsdom
/** The head's list of people: GB move under the hand, and what is missing is one press away. */
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseCrewPeople, type CrewPeopleClient } from '../apps/web/src/api/crew-people';
import { TeamApiError } from '../apps/web/src/api/team';
import { crewApi } from '../apps/web/src/api/team-inserts';
import { AuthContextOverride } from '../apps/web/src/auth/AuthContext';
import { ToastProvider } from '../apps/web/src/components/toast';
import { Modal } from '../apps/web/src/components/ui/index';
import { SpaceCrew } from '../apps/web/src/team/crew/SpaceCrew';
import { missingGb, stepDown, stepUp } from '../apps/web/src/team/crew/useCrewPeople';
import { adminAuthStub } from './support/auth-stub';
import { crewOf, crewPlace, crewServer } from './support/crew-people';

const HOME = '10000000-0000-4000-8000-0000000000a1';
const ASK = '10000000-0000-4000-8000-0000000000a9';
const places = () => [
  crewPlace(HOME, { state: 'head', space: 'Goor', person: 'Lead', usedGb: 10 }),
  crewPlace('b', { space: 'Lunch', person: 'Ann', usedGb: 29 }),
  crewPlace('c', { space: 'Dinner', person: 'Bob', usedGb: 3 })
];
const show = (server: ReturnType<typeof crewServer>, client: CrewPeopleClient = server.client) =>
  render(
    <AuthContextOverride value={adminAuthStub({ user: { email: 'lead@example.com' } as never })}>
      <ToastProvider>
        <SpaceCrew teamId={HOME} crew={crewOf(server.lead().places)} client={client} />
      </ToastProvider>
    </AuthContextOverride>
  );
const row = async (name: string) => within(await screen.findByRole('listitem', { name }));
const list = () => within(screen.getByRole('list', { name: 'People' }));
const order = () =>
  list()
    .queryAllByRole('listitem')
    .map(item => item.getAttribute('aria-label'));
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));

const writeText = vi.fn();
beforeEach(() => {
  localStorage.setItem('language', 'en');
  writeText.mockReset().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('an answer about the people of a team', () => {
  it('is read whole or not at all', () => {
    const answer = {
      ...crewServer(places()).lead(),
      places: [{ id: 'x', state: 'waits', email: 'a@example.com', gb: 30 }]
    };
    expect(parseCrewPeople(answer)).toMatchObject({
      stays: true,
      pool: { gb: 120, people: 4 },
      places: [{ id: 'x', state: 'waits', email: 'a@example.com', gb: 30, usedGb: null, people: 0 }]
    });
    expect(parseCrewPeople({ ...answer, free: null })).toBeNull();
    expect(parseCrewPeople({ ...answer, places: [{ id: 'x', state: 'gone' }] })).toBeNull();
    expect(parseCrewPeople({ ...answer, held: false, pool: null })).toMatchObject({
      held: false,
      pool: null,
      free: null
    });
    expect(parseCrewPeople({ role: 'joined', person: 'Lead', held: true, gb: 30 })).toEqual({
      role: 'joined',
      person: 'Lead',
      held: true,
      gb: 30,
      usedGb: 0,
      back: { kind: 'room', bytes: 0, days: null }
    });
    // Which of the three it is, the server says: a closed space has room too.
    const back = (value: unknown) =>
      parseCrewPeople({ role: 'joined', person: 'Lead', held: true, gb: 30, back: value });
    expect(back({ kind: 'closes', bytes: 25e9, days: null })).toMatchObject({
      back: { kind: 'closes' }
    });
    expect(
      [true, false, 'yes', undefined].map(exit => {
        const mine = back({ kind: 'closes', bytes: 0, days: null, exit });
        return mine?.role === 'joined' && mine.back.exit;
      })
    ).toEqual([true, undefined, undefined, undefined]);
    expect(back({ bytes: 0, days: 12 })).toMatchObject({ back: { kind: 'plan', days: 12 } });
    expect(parseCrewPeople({ role: 'none' })).toEqual({ role: 'none' });
    expect(parseCrewPeople(null)).toBeNull();
  });

  it('counts what is missing by the ten a plan is sold by', () => {
    expect([missingGb(30, 30), missingGb(25, 30), missingGb(-40, 30)]).toEqual([0, 10, 30]);
    expect([missingGb(0, 5), missingGb(3, 15)]).toEqual([10, 20]);
  });

  it('steps by five, and from between two steps to the nearest one', () => {
    expect([30, 122, 124, 0].map(stepUp)).toEqual([35, 125, 125, 5]);
    expect([30, 122, 121, 5].map(stepDown)).toEqual([25, 120, 120, 0]);
  });
});

describe('the people of a team', () => {
  it('stand with the head first and then the fullest, who is marked', async () => {
    show(crewServer(places()));
    await row('Lead');
    expect(order()).toEqual(['Lead', 'Ann', 'Bob']);
    expect((await row('Ann')).getByText('Almost full')).toBeTruthy();
    expect((await row('Bob')).queryByText('Almost full')).toBeNull();
    expect(screen.queryByRole('searchbox')).toBeNull();
  });

  it('get GB at once, one press after another, and keep their place in the list', async () => {
    const server = crewServer(places());
    show(server);
    await row('Bob');
    press('More storage: Bob');
    press('More storage: Bob');
    expect((await row('Bob')).getByRole('button', { name: /3 of 40\sGB/u })).toBeTruthy();
    await waitFor(() => expect(server.calls).toHaveLength(2));
    expect(server.calls).toEqual([
      ['set', HOME, 'c', { gb: 35 }],
      ['set', HOME, 'c', { gb: 40 }]
    ]);
    expect(order()).toEqual(['Lead', 'Ann', 'Bob']);
  });

  it('lose none of the presses made while the first is still on its way', async () => {
    const server = crewServer(places());
    let answer = () => {};
    const held = new Promise<void>(done => (answer = done));
    const set: CrewPeopleClient['set'] = (...sent) => held.then(() => server.client.set(...sent));
    show(server, { ...server.client, set });
    await row('Bob');
    for (let n = 0; n < 4; n += 1) press('More storage: Bob');
    press('Less storage: Bob');
    expect((await row('Bob')).getByRole('button', { name: /3 of 45\sGB/u })).toBeTruthy();
    expect(server.calls).toEqual([]);
    answer();
    await waitFor(() =>
      expect(server.calls.map(call => call[3])).toEqual([35, 40, 45, 50, 45].map(gb => ({ gb })))
    );
    expect((await row('Bob')).getByRole('button', { name: /3 of 45\sGB/u })).toBeTruthy();
  });

  it('go from between two steps to the nearest one, and down no further than is taken', async () => {
    const server = crewServer([
      places()[0]!,
      crewPlace('b', { person: 'Ann', gb: 32, usedGb: 28 }),
      crewPlace('c', { person: 'Bob', gb: 32, usedGb: 3 })
    ]);
    show(server);
    await row('Bob');
    press('More storage: Bob');
    for (let n = 0; n < 2; n += 1) press('Less storage: Ann');
    await waitFor(() =>
      expect(server.calls.map(call => [call[2], call[3]])).toEqual([
        ['c', { gb: 35 }],
        ['b', { gb: 30 }],
        ['b', { gb: 28 }]
      ])
    );
    expect((await row('Ann')).getByRole('button', { name: 'Less storage: Ann' })).toHaveProperty(
      'disabled',
      true
    );
  });

  it('take an exact number, and never less than is taken already', async () => {
    const server = crewServer(places());
    show(server);
    const user = userEvent.setup();
    await user.click((await row('Ann')).getByRole('button', { name: /29 of 30\sGB/u }));
    await user.clear(screen.getByRole('textbox', { name: 'Storage: Ann' }));
    await user.type(screen.getByRole('textbox', { name: 'Storage: Ann' }), '4{Enter}');
    await waitFor(() => expect(server.calls).toEqual([['set', HOME, 'b', { gb: 29 }]]));
    expect((await row('Ann')).getByRole('button', { name: 'Less storage: Ann' })).toHaveProperty(
      'disabled',
      true
    );
    await user.click((await row('Ann')).getByRole('button', { name: /29 of 29\sGB/u }));
    await user.type(screen.getByRole('textbox', { name: 'Storage: Ann' }), '99{Escape}');
    expect(server.calls).toHaveLength(1);
  });

  it('are offered what the plan lacks, and one press adds it and gives it', async () => {
    const server = crewServer(places(), { pool: { gb: 92, people: 4 } });
    show(server);
    await row('Bob');
    press('More storage: Bob');
    expect((await row('Bob')).getByText(/2\sGB free/u)).toBeTruthy();
    expect(server.calls).toEqual([]);
    fireEvent.click((await row('Bob')).getByRole('button', { name: /10\sGB/u }));
    await waitFor(() =>
      expect(server.calls).toEqual([['buy', HOME, { gb: 102, people: 4 }, { place: 'c', gb: 35 }]])
    );
    await waitFor(() =>
      expect(screen.getByRole('button', { name: /^Storage: Bob: 3 of 35/u })).toBeTruthy()
    );
  });

  it('take any whole number, and are offered no more than a plan can have', async () => {
    const server = crewServer(places());
    show(server);
    const user = userEvent.setup();
    const ask = async (gb: string) => {
      await user.click((await row('Bob')).getByRole('button', { name: /^Storage: Bob/u }));
      await user.clear(screen.getByRole('textbox', { name: 'Storage: Bob' }));
      await user.type(screen.getByRole('textbox', { name: 'Storage: Bob' }), `${gb}{Enter}`);
    };
    await ask('23');
    await waitFor(() => expect(server.calls).toEqual([['set', HOME, 'c', { gb: 23 }]]));
    // 23 of their own, 37 free, and the 10 000 a plan can have beside what its four people bring.
    for (const gb of ['999999', '12345678']) {
      await ask(gb);
      const bob = await row('Bob');
      expect(bob.getByText(/^The most you can give is 10,060\sGB\.$/u)).toBeTruthy();
      expect(bob.queryByRole('button', { name: /^Buy/u })).toBeNull();
    }
    await ask('10060');
    expect((await row('Bob')).getByRole('button', { name: /^Buy 10,000\sGB$/u })).toBeTruthy();
    expect((await row('Bob')).getByText(/37\sGB free\. No extra charge\./u)).toBeTruthy();
    (await row('Bob')).getByRole('button', { name: /^Buy/u }).focus();
    await user.keyboard('{Escape}');
    await ask('23');
    expect(server.calls).toHaveLength(1);
  });

  it('are offered nothing for nothing where the plan is a bought one', async () => {
    const server = crewServer(places(), { pool: { gb: 90, people: 3 }, stays: false });
    show(server);
    await row('Bob');
    press('More storage: Bob');
    const bob = await row('Bob');
    expect(bob.getByText(/0\sGB free/u)).toBeTruthy();
    expect(bob.queryByRole('button', { name: /^(Add|Buy) \d/u })).toBeNull();
    expect(server.calls).toEqual([]);
  });

  it('go back to what the server has when it refuses, and it says why', async () => {
    const server = crewServer(places());
    const set = () => Promise.reject(new TeamApiError('CREW_NO_ROOM', false));
    show(server, { ...server.client, set });
    await row('Bob');
    press('More storage: Bob');
    expect((await screen.findByRole('alert')).textContent).toBe('The team has no such free GB.');
    expect((await row('Bob')).getByRole('button', { name: /3 of 30\sGB/u })).toBeTruthy();
  });

  it('are searched by name, space and address once there are many', async () => {
    const many = Array.from({ length: 11 }, (_, n) =>
      crewPlace(`m${n}`, { person: `Person ${n}`, space: `Room ${n}` })
    );
    many.push(crewPlace(ASK, { state: 'waits', email: 'late@example.com', person: '', space: '' }));
    show(crewServer([...places(), ...many], { pool: { gb: 900, people: 30 } }));
    const find = await screen.findByRole('searchbox');
    fireEvent.change(find, { target: { value: 'room 7' } });
    expect(order()).toEqual(['Person 7']);
    fireEvent.change(find, { target: { value: 'LATE@' } });
    expect(order()).toEqual(['late@example.com']);
    fireEvent.change(find, { target: { value: 'nobody' } });
    expect(order()).toEqual([]);
    expect(screen.getByText('Nobody found')).toBeTruthy();
  });
});

describe('a person added to the team', () => {
  const form = async () => {
    fireEvent.click(await screen.findByRole('button', { name: 'Add a person' }));
    return screen.getByRole('textbox', { name: 'Email (Google account)' });
  };

  it('is an address and GB, and the link is in the clipboard', async () => {
    const server = crewServer(places());
    show(server);
    // A set-up user brings a clipboard of its own.
    const user = userEvent;
    const email = await form();
    await user.type(email, 'bob@mail{Enter}');
    expect(await screen.findByText(/^Check the email/u)).toBeTruthy();
    await user.clear(email);
    await user.type(email, 'Lead@example.com{Enter}');
    expect(await screen.findByText(/^This is your own email\./u)).toBeTruthy();
    expect(server.calls).toEqual([]);
    await user.clear(email);
    await user.type(email, 'new@example.com');
    await user.click(screen.getByRole('button', { name: 'Copy the link' }));
    await waitFor(() => expect(server.calls).toEqual([['add', HOME, 'new@example.com', 30]]));
    await waitFor(() => expect(writeText).toHaveBeenCalledOnce());
    expect(writeText.mock.calls[0]![0]).toMatch(/\/join\?place=30000000-/u);
    const waits = await row('new@example.com');
    expect(waits.getByText('Waiting')).toBeTruthy();
    expect(screen.queryByRole('textbox', { name: 'Email (Google account)' })).toBeNull();
  });

  it('gets GB by the same five', async () => {
    const server = crewServer(places());
    show(server);
    await userEvent.type(await form(), 'new@example.com');
    await userEvent.click(screen.getByRole('button', { name: 'Less storage: Add a person' }));
    await userEvent.click(screen.getByRole('button', { name: 'Copy the link' }));
    await waitFor(() => expect(server.calls).toEqual([['add', HOME, 'new@example.com', 25]]));
  });

  it('gets the GB typed for them, between two steps too, and no more than a plan can have', async () => {
    const server = crewServer(places());
    show(server);
    const email = await form();
    await userEvent.type(email, 'new@example.com');
    const size = () =>
      within(screen.getByRole('form', { name: 'Add a person' })).getAllByRole('textbox')[1]!;
    await userEvent.clear(size());
    await userEvent.type(size(), '999999');
    await userEvent.click(email);
    expect(screen.getByText(/^The most you can give is 10,030\sGB\.$/u)).toBeTruthy();
    await userEvent.type(email, '{Enter}');
    expect(server.calls).toEqual([]);
    await userEvent.clear(size());
    await userEvent.type(size(), '17');
    await userEvent.click(email);
    expect(size()).toHaveProperty('value', '17');
    await userEvent.click(screen.getByRole('button', { name: 'Copy the link' }));
    await waitFor(() => expect(server.calls).toEqual([['add', HOME, 'new@example.com', 17]]));
  });

  it('who is invited already gets the same link again, and nothing is bought', async () => {
    const late = crewPlace(ASK, { state: 'waits', email: 'late@example.com', person: '' });
    const server = crewServer([...places(), late], { pool: { gb: 120, people: 4 } });
    show(server);
    const email = await form();
    await userEvent.type(email, 'lat');
    expect(screen.getByText(/^The team has no free seats\./u)).toBeTruthy();
    await userEvent.clear(email);
    await userEvent.type(email, ' LATE@example.com ');
    expect(screen.getByText('This person is already invited.')).toBeTruthy();
    const add = within(screen.getByRole('form', { name: 'Add a person' }));
    await userEvent.click(add.getByRole('button', { name: 'Copy the link' }));
    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith(expect.stringContaining(`/join?place=${ASK}`))
    );
    expect(server.calls).toEqual([]);
    await waitFor(() => expect(screen.queryByRole('form')).toBeNull());
  });

  it('shows the link itself when the browser does not let it be copied', async () => {
    writeText.mockRejectedValue(new Error('denied'));
    show(crewServer(places()));
    await userEvent.type(await form(), 'new@example.com{Enter}');
    const link = await screen.findByDisplayValue(/\/join\?place=30000000-/u);
    expect(link).toHaveProperty('readOnly', true);
  });

  it('needs a seat: the same press buys it with its GB, adds the person and copies the link', async () => {
    const server = crewServer(places(), { pool: { gb: 90, people: 3 } });
    show(server);
    await userEvent.type(await form(), 'new@example.com');
    expect(
      screen.getByText(
        /^The team has no free seats\. A seat and 30\sGB will be added\. No extra charge\.$/u
      )
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Copy the link' })).toBeNull();
    press('Buy a seat and copy the link');
    await waitFor(() => expect(writeText).toHaveBeenCalledOnce());
    expect(server.calls).toEqual([
      ['buy', HOME, { gb: 120, people: 4 }],
      ['add', HOME, 'new@example.com', 30]
    ]);
    await row('new@example.com');
    expect(screen.queryByRole('textbox', { name: 'Email (Google account)' })).toBeNull();
  });

  it('needs GB: the same press buys them too, and a purchase that failed adds nobody', async () => {
    const server = crewServer(places(), { pool: { gb: 95, people: 4 } });
    const buy = vi.fn().mockRejectedValueOnce(new TeamApiError('WRONG_STATE', false));
    buy.mockImplementation(server.client.buy);
    show(server, { ...server.client, buy });
    await userEvent.type(await form(), 'new@example.com');
    const name = `Buy 30\u00a0GB and copy the link`;
    press(name);
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(server.calls).toEqual([]);
    expect(writeText).not.toHaveBeenCalled();
    expect(screen.getByDisplayValue('new@example.com')).toBeTruthy();
    press(name);
    await waitFor(() => expect(writeText).toHaveBeenCalledOnce());
    expect(server.calls).toEqual([
      ['buy', HOME, { gb: 125, people: 4 }],
      ['add', HOME, 'new@example.com', 30]
    ]);
  });

  it('leads to the plans where a seat has a price, and waits for it', async () => {
    const server = crewServer(places(), { pool: { gb: 90, people: 3 }, stays: false });
    show(server);
    await userEvent.type(await form(), 'new@example.com{Enter}');
    expect(screen.getByText('The team has no free seats.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Copy the link' })).toHaveProperty('disabled', true);
    expect(server.calls).toEqual([]);
  });

  it('says what the server refused and keeps the form', async () => {
    const server = crewServer(places());
    const add = () => Promise.reject(new TeamApiError('CREW_ASKED', false));
    show(server, { ...server.client, add });
    await userEvent.type(await form(), 'new@example.com{Enter}');
    expect((await screen.findByRole('alert')).textContent).toBe('This person is already invited.');
    expect(screen.getByRole('textbox', { name: 'Email (Google account)' })).toBeTruthy();
    expect(writeText).not.toHaveBeenCalled();
  });
});

describe('Escape', () => {
  it('closes the form of a new person, and the window around it only on the next one', async () => {
    const onClose = vi.fn();
    const server = crewServer(places());
    render(
      <ToastProvider>
        <Modal title="Settings" onClose={onClose}>
          <SpaceCrew teamId={HOME} crew={crewOf(server.lead().places)} client={server.client} />
        </Modal>
      </ToastProvider>
    );
    await row('Ann');
    press('Add a person');
    await userEvent.type(
      await screen.findByRole('textbox', { name: 'Email (Google account)' }),
      'a{Escape}'
    );
    expect(screen.queryByRole('form', { name: 'Add a person' })).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    await userEvent.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe('the menu of a person', () => {
  const choose = async (name: string, item: string | RegExp) => {
    fireEvent.click((await row(name)).getByRole('button', { name: `Actions: ${name}` }));
    fireEvent.click(await screen.findByRole('menuitem', { name: item }));
  };
  const waiting = () =>
    crewServer([
      ...places(),
      crewPlace(ASK, { state: 'waits', email: 'late@example.com', person: '', space: '' })
    ]);

  it('gives the link of who has not come again, another address, and takes it back', async () => {
    const server = waiting();
    show(server);
    const late = await row('late@example.com');
    fireEvent.click(late.getByRole('button', { name: 'Copy the link' }));
    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith(expect.stringContaining(`/join?place=${ASK}`))
    );
    await choose('late@example.com', 'Change the email');
    const field = await screen.findByRole('textbox', { name: 'Email (Google account)' });
    await userEvent.clear(field);
    await userEvent.type(field, 'other@example.com{Enter}');
    await waitFor(() =>
      expect(server.calls).toEqual([['set', HOME, ASK, { email: 'other@example.com' }]])
    );
    await row('other@example.com');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const takeBack = vi.spyOn(crewApi, 'takeBack').mockResolvedValue(undefined as never);
    await choose('other@example.com', 'Cancel the invitation');
    await waitFor(() => expect(takeBack).toHaveBeenCalledWith(ASK));
  });

  it('lets no more people into the space of the head than the plan has', async () => {
    const server = crewServer([
      crewPlace(HOME, { state: 'head', person: 'Lead', members: 3, mostMembers: 5 })
    ]);
    show(server);
    await choose('Lead', /^Members of the space: up to 3/u);
    const number = within(await screen.findByRole('dialog')).getByRole('textbox');
    await userEvent.clear(number);
    await userEvent.type(number, '9');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(server.calls.at(-1)).toEqual(['set', HOME, HOME, { members: 5 }]));
  });

  it('sets how many may work in the space, no fewer than do', async () => {
    const server = crewServer([
      places()[0]!,
      crewPlace('b', { person: 'Ann', members: 3, people: 2 })
    ]);
    show(server);
    await choose('Ann', /^Members of the space: up to 3/u);
    const number = within(await screen.findByRole('dialog')).getByRole('textbox');
    await userEvent.clear(number);
    await userEvent.type(number, '1');
    // A press, not a bare click: the number is taken when the field is left.
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(server.calls.at(-1)).toEqual(['set', HOME, 'b', { members: 2 }]));
  });

  it('takes the limit typed in by Enter too', async () => {
    const server = crewServer([places()[0]!, crewPlace('b', { person: 'Ann', members: 3 })]);
    show(server);
    await choose('Ann', /^Members of the space: up to 3/u);
    const number = within(await screen.findByRole('dialog')).getByRole('textbox');
    await userEvent.clear(number);
    await userEvent.type(number, '7{Enter}');
    await waitFor(() => expect(server.calls.at(-1)).toEqual(['set', HOME, 'b', { members: 7 }]));
  });

  it('keeps the window and the address typed in it when the server says no', async () => {
    const server = waiting();
    const set = vi.fn().mockRejectedValue(new TeamApiError('CREW_ASKED', false));
    show(server, { ...server.client, set });
    await choose('late@example.com', 'Change the email');
    const field = await screen.findByRole('textbox', { name: 'Email (Google account)' });
    await userEvent.clear(field);
    await userEvent.type(field, 'other@example.com{Enter}');
    const dialog = within(await screen.findByRole('dialog'));
    expect(await dialog.findByRole('alert')).toBeTruthy();
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect((field as HTMLInputElement).value).toBe('other@example.com');
    set.mockImplementation(server.client.set);
    await userEvent.click(dialog.getByRole('button', { name: 'Save' }));
    await row('other@example.com');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('offers nothing that a plan which shares no storage would refuse, and says why', async () => {
    const server = crewServer(
      [
        { ...places()[0]!, gb: null },
        { ...places()[1]!, gb: null },
        crewPlace(ASK, { state: 'waits', email: 'late@example.com', person: '', space: '' })
      ],
      { held: false }
    );
    show(server);
    const late = await row('late@example.com');
    expect(late.getByText(/^30\sGB$/u)).toBeTruthy();
    expect(late.queryByRole('button', { name: /storage/iu })).toBeNull();
    expect(screen.getByText(/^This plan does not share storage now/u)).toBeTruthy();
    fireEvent.click(late.getByRole('button', { name: 'Actions: late@example.com' }));
    expect(await screen.findByRole('menuitem', { name: 'Cancel the invitation' })).toBeTruthy();
    expect(screen.queryByRole('menuitem', { name: 'Change the email' })).toBeNull();
  });

  it('takes nobody off who is the head, and says no limit there is not', async () => {
    show(crewServer([{ ...places()[0]!, members: null }, places()[1]!]));
    const head = await row('Lead');
    expect(head.queryByRole('button', { name: 'Actions: Lead' })).toBeNull();
  });
});
