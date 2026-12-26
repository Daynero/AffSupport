import { generateKeyPairSync } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  SPACE_FOLDER_CHANNEL,
  SPACE_FOLDER_ROUTES,
  parseSpaceFolderBoard,
  parseSpaceFolderCommand,
  type SpaceFolderBoard
} from '@video-compressor/shared';
import { ChannelHub } from '../apps/agent/src/server/sse.js';
import { registerSpaceFolderRoutes } from '../apps/agent/src/space-folder/routes.js';
import {
  SpaceFolderService,
  type SpaceFolderServiceOptions
} from '../apps/agent/src/space-folder/service.js';
import { MINIMAL_AGENT_TOKEN, startMinimalAgent } from './support/minimal-agent.js';
import { removeTemporaryDirectory } from './support/temp-dir.js';

/**
 * The agent's side of a space as a folder: it carries questions to the native host and the answers
 * back, and knows nothing itself. What the two say to each other lies in Examples/app.json, and
 * packaging/FolderProvider/Tests/AsideTests.swift holds the host to the same file.
 */
type Fields = Record<string, unknown>;
const examples = JSON.parse(
  readFileSync(new URL('../packaging/FolderProvider/Examples/app.json', import.meta.url), 'utf8')
) as { asks: Fields[]; replies: Fields[]; board: SpaceFolderBoard };
const { team, person } = examples.board.folders[0]!;
const STRANGER = 'eeeeeeee-0000-4000-8000-000000000001';

const undo: (() => unknown)[] = [];
beforeAll(async () => {
  await Fastify({ logger: false }).close();
}, 60_000);
afterEach(async () => {
  while (undo.length) await undo.pop()?.();
});

async function place(): Promise<string> {
  const folder = await mkdtemp(path.join(os.tmpdir(), 'space-folder-'));
  undo.push(() => removeTemporaryDirectory(folder));
  return path.join(folder, 'space-folder');
}

/** Plays the native host: takes each question away and answers it. */
function host(directory: string, answer: (ask: Fields) => unknown) {
  const asked: Fields[] = [];
  const modes: number[] = [];
  const look = async () => {
    const asks = path.join(directory, 'asks');
    const names = existsSync(asks) ? await readdir(asks) : [];
    for (const name of names.filter(entry => entry.endsWith('.json'))) {
      const file = path.join(asks, name);
      modes.push((await stat(file)).mode & 0o777);
      const { id, at, ...ask } = JSON.parse(await readFile(file, 'utf8')) as Fields;
      expect(name).toBe(`${String(id)}.json`);
      expect(Math.abs(Date.now() - Number(at))).toBeLessThan(5_000);
      await rm(file);
      asked.push(ask);
      const answers = path.join(directory, 'answers');
      await mkdir(answers, { recursive: true });
      await writeFile(path.join(answers, 'half'), JSON.stringify(answer(ask)));
      await rename(path.join(answers, 'half'), path.join(answers, name));
    }
  };
  let busy = false;
  const timer = setInterval(() => {
    if (busy) return;
    busy = true;
    void look().finally(() => (busy = false));
  }, 5);
  undo.push(() => clearInterval(timer));
  return { asked, modes };
}

function agent(directory: string, options: Partial<SpaceFolderServiceOptions> = {}) {
  const outcomes: string[] = [];
  const service = new SpaceFolderService({
    directory,
    supported: true,
    base: 'https://server.test/functions/v1/space-folder',
    site: 'https://soty.test/',
    person: () => person,
    onAsked: (action, outcome) => outcomes.push(`${action} ${outcome}`),
    confirmTimeoutMs: 2_000,
    pollIntervalMs: 5,
    throttleMs: 30,
    ...options
  });
  const app: FastifyInstance = Fastify({ logger: false });
  undo.push(() => app.close());
  const channelHub = new ChannelHub();
  const errors: unknown[] = [];
  registerSpaceFolderRoutes(app, { service, channelHub, onError: error => errors.push(error) });
  const post = async (url: string, payload: unknown) => {
    const answer = await app.inject({ method: 'POST', url, payload: payload as object });
    return [answer.statusCode, answer.json() as unknown];
  };
  return { service, app, channelHub, errors, outcomes, post };
}

describe('the exchange with the native host', () => {
  it('says to the host exactly what the examples say, whichever way it was asked', async () => {
    const directory = await place();
    const fake = host(directory, ask => (ask.action === 'prepare' ? examples.replies[1] : {}));
    const { post, service, outcomes } = agent(directory);
    for (const { action, ...ask } of examples.asks) {
      // These two the agent adds by itself.
      const rest = Object.fromEntries(
        Object.entries(ask).filter(([name]) => name !== 'base' && name !== 'site')
      );
      if (action === 'signed-in') await service.announce();
      else if (action === 'prepare')
        expect(await post(SPACE_FOLDER_ROUTES.prepare, rest)).toEqual([
          200,
          examples.replies[1]!.pass
        ]);
      else if (action === 'connect')
        expect(await post(SPACE_FOLDER_ROUTES.connect, rest)).toEqual([200, { ok: true }]);
      else
        expect(await post(SPACE_FOLDER_ROUTES.command, { action, ...rest })).toEqual([
          200,
          { ok: true }
        ]);
    }
    expect(fake.asked).toEqual(examples.asks);
    // The person's own eyes only. Windows has no such modes: every file there says 0666.
    if (process.platform !== 'win32') {
      expect(new Set(fake.modes)).toEqual(new Set([0o600]));
      expect((await stat(path.join(directory, 'asks'))).mode & 0o777).toBe(0o700);
    }
    // Nothing with a hash in it stays.
    expect(await readdir(path.join(directory, 'answers'))).toEqual([]);
    expect(outcomes).toEqual(examples.asks.map(({ action }) => `${String(action)} ok`));
  });

  it('gives every refusal of the host the status the page knows it by', async () => {
    const directory = await place();
    const turn = [...examples.replies.slice(2), { error: 'SOMETHING_NEW' }, null, { pass: {} }];
    host(directory, () => turn.shift());
    const { post } = agent(directory);
    const answers = [];
    while (turn.length > 0) answers.push(await post(SPACE_FOLDER_ROUTES.prepare, { team, person }));
    expect(answers).toEqual([
      [400, { error: 'SPACE_FOLDER_INVALID' }],
      [404, { error: 'SPACE_FOLDER_NOT_FOUND' }],
      [409, { error: 'SPACE_FOLDER_CONNECTED' }],
      [500, { error: 'SPACE_FOLDER_FAILED' }],
      [500, { error: 'SPACE_FOLDER_FAILED' }],
      [500, { error: 'SPACE_FOLDER_FAILED' }],
      [500, { error: 'SPACE_FOLDER_FAILED' }]
    ]);
  });

  it('takes the question back when the host does not answer', async () => {
    const directory = await place();
    const { post, outcomes } = agent(directory, { confirmTimeoutMs: 40 });
    const command = { team, person, action: 'turn-off', when: 'aside' };
    expect(await post(SPACE_FOLDER_ROUTES.command, command)).toEqual([
      503,
      { error: 'SPACE_FOLDER_NO_ANSWER' }
    ]);
    expect(await readdir(path.join(directory, 'asks'))).toEqual([]);
    expect(outcomes).toEqual(['turn-off SPACE_FOLDER_NO_ANSWER']);
  });

  it('asks the host nothing about somebody else, and nothing it cannot read', async () => {
    const directory = await place();
    let owner: string | null | undefined = STRANGER;
    const { post, service } = agent(directory, { person: () => owner, confirmTimeoutMs: 20 });
    const command = { team, person, action: 'free-up' };
    const refused = [404, { error: 'SPACE_FOLDER_NOT_FOUND' }];
    const connect = { team, person, space: 'Студія', expiresAt: '2027-03-24T10:00:00.000Z' };
    expect(await post(SPACE_FOLDER_ROUTES.prepare, { team, person })).toEqual(refused);
    expect(await post(SPACE_FOLDER_ROUTES.connect, connect)).toEqual(refused);
    expect(await post(SPACE_FOLDER_ROUTES.command, command)).toEqual(refused);
    owner = null;
    expect(await post(SPACE_FOLDER_ROUTES.command, command)).toEqual(refused);
    // A lost session is nobody, and nobody's folder leaves for it.
    await service.announce();
    expect(await post(SPACE_FOLDER_ROUTES.command, { person, action: 'signed-in' })).toEqual([
      400,
      { error: 'SPACE_FOLDER_INVALID' }
    ]);
    expect(existsSync(directory)).toBe(false);
    // A build that asks nobody to sign in has nobody to compare with.
    owner = undefined;
    expect((await post(SPACE_FOLDER_ROUTES.command, command))[0]).toBe(503);
    // A folder goes because the program is somebody else's now, and the word about it is read then.
    owner = STRANGER;
    const read = { team, person, action: 'close-gone' };
    expect((await post(SPACE_FOLDER_ROUTES.command, read))[0]).toBe(503);
  });

  it('is not there without a host that serves folders', async () => {
    const directory = await place();
    const { post, service, channelHub } = agent(directory, { supported: false });
    expect(await post(SPACE_FOLDER_ROUTES.prepare, { team, person })).toEqual([
      501,
      { error: 'SPACE_FOLDER_UNSUPPORTED' }
    ]);
    await service.announce();
    expect(channelHub.channels()).toEqual([]);
    expect(existsSync(directory)).toBe(false);
  });

  it('tells the journal that the exchange broke, and not what was in it', async () => {
    const directory = await place();
    await writeFile(directory, 'a file where the folder should be');
    const { post, errors } = agent(directory);
    const command = { team, person, action: 'show', file: 'own-1' };
    expect(await post(SPACE_FOLDER_ROUTES.command, command)).toEqual([
      500,
      { error: 'SPACE_FOLDER_FAILED' }
    ]);
    expect(errors.map(String)).toEqual([expect.stringMatching(/^Error: SPACE_FOLDER_EXCHANGE_E/u)]);
  });
});

describe('whose computer it is', () => {
  const signedIn = { person, action: 'signed-in' };
  const pause = (ms: number) => new Promise(done => setTimeout(done, ms));

  it('is told until the host answers, and then no more', async () => {
    const directory = await place();
    const { service, outcomes } = agent(directory, { confirmTimeoutMs: 100, welcomePauseMs: 5 });
    service.welcome(person);
    await vi.waitFor(() => expect(outcomes.length).toBeGreaterThan(1), 5_000);
    expect(new Set(outcomes)).toEqual(new Set(['signed-in SPACE_FOLDER_NO_ANSWER']));
    const fake = host(directory, () => ({}));
    await vi.waitFor(() => expect(outcomes.at(-1)).toBe('signed-in ok'), 5_000);
    const { length } = outcomes;
    await pause(300);
    expect(outcomes).toHaveLength(length);
    expect(fake.asked.at(-1)).toEqual(signedIn);
  });

  it('is told once more when the exchange breaks, and not when the host refuses', async () => {
    const directory = await place();
    await writeFile(directory, 'a file where the folder should be');
    const { service, outcomes } = agent(directory, { welcomePauseMs: 5 });
    service.welcome(person);
    await vi.waitFor(() => expect(outcomes.length).toBeGreaterThan(1), 5_000);
    await rm(directory);
    host(directory, () => ({ error: 'SPACE_FOLDER_INVALID' }));
    await vi.waitFor(() => expect(outcomes.at(-1)).toBe('signed-in SPACE_FOLDER_INVALID'), 5_000);
    const { length } = outcomes;
    await pause(300);
    expect(outcomes).toHaveLength(length);
  });

  it('is told of whoever has come in, and of nobody before', async () => {
    const directory = await place();
    const fake = host(directory, () => ({}));
    let owner: string | null = STRANGER;
    const { service } = agent(directory, { person: () => owner, welcomePauseMs: 5 });
    service.welcome(person);
    await pause(60);
    expect(fake.asked).toEqual([]);
    owner = person;
    await vi.waitFor(() => expect(fake.asked).toEqual([signedIn]), 5_000);
    // Whoever leaves before the host has heard of them is not told of any more.
    service.welcome(person);
    service.welcome(null);
    await pause(60);
    expect(fake.asked).toHaveLength(1);
  });

  it('waits longer each time, and not for ever for somebody who does not come in', async () => {
    const directory = await place();
    const looked: number[] = [];
    vi.useFakeTimers();
    undo.push(() => vi.useRealTimers());
    const { service } = agent(directory, {
      person: () => {
        looked.push(Date.now());
        return STRANGER;
      }
    });
    const start = Date.now();
    service.welcome(person);
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(looked.map(at => (at - start) / 1_000)).toEqual([1, 3, 7, 15, 31, 63, 123]);
  });
});

describe('a program that has not heard from Soty for long', () => {
  it('still lets a person leave, and answers for the files they have deleted', async () => {
    const directory = await place();
    const fake = host(directory, () => ({}));
    const { service } = agent(directory);
    const { publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const server = await startMinimalAgent({
      entitlementPublicKey: publicKey.export({ format: 'der', type: 'spki' }).toString('base64'),
      spaceFolder: service
    });
    undo.push(() => server.stop());
    const post = async (url: string, payload: object, headers: Record<string, string> = {}) => {
      const answer = await server.app.inject({
        method: 'POST',
        url,
        payload,
        headers: { host: '127.0.0.1', 'x-session-token': MINIMAL_AGENT_TOKEN, ...headers }
      });
      return [answer.statusCode, (answer.json() as { error?: unknown }).error];
    };
    const free = ['sign-out', 'turn-off', 'answer'];
    const commands = examples.asks.filter(
      ({ action }) => !['prepare', 'connect', 'signed-in'].includes(String(action))
    );
    for (const command of commands) {
      const isFree = free.includes(String(command.action));
      expect([command.action, await post(SPACE_FOLDER_ROUTES.command, command)]).toEqual([
        command.action,
        isFree ? [200, undefined] : [403, 'ENTITLEMENT_REQUIRED']
      ]);
    }
    expect(new Set(fake.asked.map(({ action }) => action))).toEqual(new Set(free));
    const heard = fake.asked.length;
    const [route, leave] = [SPACE_FOLDER_ROUTES.command, { person, action: 'sign-out' }];
    // Only these three, and with everything else that is asked of a page.
    expect((await post(SPACE_FOLDER_ROUTES.prepare, { team, person }))[0]).toBe(403);
    expect((await post(SPACE_FOLDER_ROUTES.prepare, leave))[0]).toBe(403);
    expect((await post(route, { action: 'sign-out' }))[0]).toBe(403);
    expect((await post(route, leave, { origin: 'https://evil.example' }))[0]).toBe(403);
    expect((await post(route, leave, { 'x-session-token': 'wrong' }))[0]).toBe(401);
    expect(await post(route, { ...leave, person: STRANGER })).toEqual([
      404,
      'SPACE_FOLDER_NOT_FOUND'
    ]);
    expect(fake.asked).toHaveLength(heard);
  });
});

describe('the state', () => {
  it('is what the host wrote, and unknown when it wrote nothing that can be read', async () => {
    const directory = await place();
    const { service } = agent(directory);
    expect(service.board()).toBeNull();
    await mkdir(directory);
    await writeFile(path.join(directory, 'board.json'), JSON.stringify(examples.board));
    expect(service.board()).toEqual(examples.board);
    expect(parseSpaceFolderBoard(examples.board)).toEqual(examples.board);
    await writeFile(path.join(directory, 'board.json'), '{"version":1');
    expect(service.board()).toBeNull();
  });

  it('comes to the page that listens, once for many changes, and to nobody after it has left', async () => {
    const directory = await place();
    const { channelHub } = agent(directory);
    const heard: unknown[] = [];
    const socket = {
      write: (text: string) => {
        for (const line of text.split('\n').filter(entry => entry.startsWith('data: ')))
          heard.push((JSON.parse(line.slice(6)) as { event: unknown }).event);
        return true;
      },
      once: () => undefined,
      end: () => undefined
    };
    const leave = channelHub.subscribe(socket as never, [SPACE_FOLDER_CHANNEL]);
    undo.push(leave);
    expect(heard).toEqual([null]);
    const publish = async (listed: number) => {
      const folders = [{ ...examples.board.folders[0]!, listed }];
      const half = path.join(directory, 'half');
      await writeFile(half, JSON.stringify({ ...examples.board, folders }));
      await rename(half, path.join(directory, 'board.json'));
    };
    const listed = () =>
      heard.slice(1).map(board => (board as SpaceFolderBoard).folders[0]!.listed);
    for (const number of [1, 2, 3, 4, 5]) await publish(number);
    await vi.waitFor(() => expect(listed().at(-1)).toBe(5), 5_000);
    expect(listed().length).toBeLessThan(5);
    const before = heard.length;
    leave();
    await publish(6);
    await new Promise(done => setTimeout(done, 200));
    expect(heard).toHaveLength(before);
  });
});

describe('the words of the examples', () => {
  it('are the commands the page may send', () => {
    const own = ['prepare', 'connect', 'signed-in'];
    for (const ask of examples.asks.filter(({ action }) => !own.includes(String(action))))
      expect(parseSpaceFolderCommand(ask)).toEqual(ask);
  });
});
