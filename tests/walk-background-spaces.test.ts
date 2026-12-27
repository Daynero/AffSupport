// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  REACH_FEW_SPACES,
  REACH_FIRST_PAUSE_MS,
  REACH_SPARE_PLACES,
  reachBackgroundSpaces,
  type ReachPauses,
  type ReachScope
} from '../apps/web/src/team/catalog-updater/walkBackgroundSpaces';

const calls = vi.hoisted(() => ({
  status: vi.fn(),
  ensure: vi.fn(),
  heal: vi.fn(),
  healWait: vi.fn(() => 0),
  entitle: vi.fn(async () => {}),
  signedIn: true
}));
vi.mock('../apps/web/src/api/recovery', () => ({
  backgroundRecoveryStatus: (team: string) => calls.status(team),
  ensureBackgroundRecovery: (...args: unknown[]) => calls.ensure(...args)
}));
vi.mock('../apps/web/src/api/client', () => ({
  request: async () => ({ entitlement: { enforced: true, entitled: calls.signedIn } })
}));
vi.mock('../apps/web/src/api/entitlement', () => ({ ensureAgentEntitlement: calls.entitle }));
vi.mock('../apps/web/src/team/catalog-updater/backgroundSelfHeal', () => ({
  healRefusedBackground: (...args: unknown[]) => calls.heal(...args),
  selfHealWait: () => calls.healWait()
}));

const ready = {
  enabled: true,
  installationId: 'computer',
  automaticSetup: 'ready',
  state: 'idle',
  reason: null
};
const expired = { ...ready, automaticSetup: 'eligible', state: 'blocked' };
const never = { ...ready, automaticSetup: 'eligible', enabled: false };
const refused = {
  ...ready,
  automaticSetup: 'blocked',
  state: 'blocked',
  reason: 'needs_agent_setup'
};
let answers: Record<string, unknown>;
let controller: AbortController;
let pauses: ReachPauses;
const walk = (spaceIds: string[], scope: Partial<ReachScope> = {}) =>
  reachBackgroundSpaces(
    {
      actorId: 'person',
      spaceIds,
      openSpaceId: () => null,
      isCurrent: () => !controller.signal.aborted,
      signal: controller.signal,
      manySpaces: true,
      ...scope
    },
    pauses
  );
const setUp = () => calls.ensure.mock.calls.map(call => call[0]);

beforeEach(() => {
  answers = {};
  pauses = new Map();
  controller = new AbortController();
  calls.status.mockImplementation(async (team: string) => {
    const answer = answers[team] ?? ready;
    if (answer instanceof Error) throw answer;
    return answer;
  });
  calls.ensure.mockResolvedValue(ready);
  calls.healWait.mockReturnValue(0);
  calls.signedIn = true;
});
afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

it('renews what expired and sets up what was lost, in every space but the open one', async () => {
  answers = { a: expired, b: ready, c: never, open: never };
  await walk(['a', 'open', 'b', 'c'], { openSpaceId: () => 'open' });
  expect(setUp()).toEqual(['a', 'c']);
  expect(calls.ensure).toHaveBeenCalledWith(
    'a',
    expect.objectContaining({ actorId: 'person', quiet: true })
  );
  expect(calls.heal).not.toHaveBeenCalled();
});

it('goes one space at a time', async () => {
  answers = { a: never, b: never };
  let finish = () => {};
  calls.ensure.mockImplementationOnce(() => new Promise<void>(resolve => (finish = resolve)));
  const walking = walk(['a', 'b']);
  await vi.waitFor(() => expect(setUp()).toEqual(['a']));
  finish();
  await walking;
  expect(setUp()).toEqual(['a', 'b']);
});

it('stops with the person who signed out, and sets nothing up after them', async () => {
  answers = { a: never, b: never };
  calls.ensure.mockImplementationOnce(async () => {
    controller.abort();
    throw new Error('ENTITLEMENT_SIGNIN_REQUIRED');
  });
  await walk(['a', 'b']);
  expect(setUp()).toEqual(['a']);
  expect(pauses.size).toBe(0);
});

it('leaves a refused space alone for a while and goes on with the others', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  answers = { a: never, b: never };
  calls.ensure.mockImplementation(async (team: string) => {
    if (team === 'a') throw new Error('PERMISSION_DENIED');
    return ready;
  });
  await walk(['a', 'b']);
  await walk(['a', 'b']);
  expect(setUp()).toEqual(['a', 'b', 'b']);
  vi.setSystemTime(Date.now() + REACH_FIRST_PAUSE_MS);
  // The rights came back meanwhile: the space works again without anyone opening it.
  calls.ensure.mockResolvedValue(ready);
  await walk(['a']);
  expect(setUp()).toEqual(['a', 'b', 'b', 'a']);
  expect(pauses.has('a')).toBe(false);
});

it('passes one space that does not answer, and ends the walk when nothing does', async () => {
  answers = {
    a: new Error('TIMEOUT'),
    b: never,
    c: new Error('TIMEOUT'),
    d: new Error('TIMEOUT'),
    e: never
  };
  await walk(['a', 'b', 'c', 'd', 'e']);
  expect(setUp()).toEqual(['b']);
});

it('leaves an older Soty two places for the spaces the person opens next', async () => {
  const spaces = Array.from({ length: REACH_FEW_SPACES }, (_, n) => `space-${n}`);
  answers = Object.fromEntries(spaces.map(id => [id, never]));
  answers['space-5'] = expired;
  calls.ensure.mockImplementation(async (team: string) => {
    answers[team] = ready;
    return ready;
  });
  await walk(spaces, { manySpaces: false });
  // What already has a place is renewed whatever happens.
  expect(setUp()).toEqual(['space-0', 'space-1', 'space-2', 'space-5']);
  answers.seventh = never;
  answers['space-3'] = { ...never, automaticSetup: 'pending' };
  await walk(['seventh', ...spaces], { manySpaces: false });
  // The seventh waits; a setup that was begun is finished in the place it already has.
  expect(setUp().slice(REACH_FEW_SPACES - REACH_SPARE_PLACES)).toEqual(['space-3']);
});

it('takes silent spaces for held places, and stops asking after two', async () => {
  const quiet = ['c', 'd', 'e', 'f'];
  answers = { a: never };
  for (const id of quiet) answers[id] = new Error('TIMEOUT');
  await walk(['a', ...quiet], { manySpaces: false });
  expect(setUp()).toEqual([]);
  expect(calls.status).not.toHaveBeenCalledWith('e');
});

it('sets up what it can after a new sign-in, however many spaces there are', async () => {
  const spaces = Array.from({ length: 9 }, (_, n) => `space-${n}`);
  answers = Object.fromEntries(spaces.map(id => [id, never]));
  await walk(spaces, { manySpaces: false });
  expect(setUp()).toEqual(['space-0', 'space-1', 'space-2', 'space-3']);
});

it('gives a repaired space its own place back in a crowded Soty', async () => {
  const spaces = Array.from({ length: REACH_FEW_SPACES }, (_, n) => `space-${n}`);
  answers = { 'space-0': refused };
  calls.heal.mockImplementationOnce(async (team: string) => {
    answers[team] = never;
  });
  await walk(spaces, { manySpaces: false });
  expect(setUp()).toEqual(['space-0']);
});

it('repairs the refused credential of an older Soty and sets the space up in the same walk', async () => {
  answers = { a: refused };
  calls.heal.mockImplementation(async (team: string) => {
    answers[team] = never;
  });
  await walk(['a']);
  expect(calls.heal).toHaveBeenCalledWith('a', true);
  // Somebody is signed in there, perhaps another person at work: never signed in over.
  expect(calls.entitle).not.toHaveBeenCalled();
  expect(setUp()).toEqual(['a']);
});

it('withdraws nothing when Soty only did not know yet who is signed in', async () => {
  answers = { a: refused };
  calls.signedIn = false;
  calls.entitle.mockImplementationOnce(async () => {
    answers.a = ready;
  });
  await walk(['a']);
  expect(calls.heal).not.toHaveBeenCalled();
  expect(calls.ensure).not.toHaveBeenCalled();
});

it('leaves alone a Soty that is too old, and one whose repair is still resting', async () => {
  answers = { a: { ...refused, errorCode: 'AGENT_UPDATE_REQUIRED' } };
  await walk(['a']);
  calls.healWait.mockReturnValue(1);
  answers = { a: refused };
  await walk(['a']);
  expect(calls.heal).not.toHaveBeenCalled();
  expect(calls.ensure).not.toHaveBeenCalled();
});
