import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { registerInterfaceLanguageRoutes } from '../apps/agent/src/interface-language/routes.js';
import {
  InterfaceLanguageService,
  systemLanguageFromEnvironment,
  type InterfaceLanguageServiceOptions
} from '../apps/agent/src/interface-language/service.js';
import { advertisedCapabilities } from '../apps/agent/src/server/capabilities.js';
import { INTERFACE_LANGUAGE_FILE_NAME } from '../packages/shared/src/interface-language.js';

/**
 * The menu speaks the language chosen on the web: the agent keeps it in a file, and the native
 * host reads the file. Who may tell it is held in agent-http.test.ts, on the whole server.
 */
const directories: string[] = [];
const apps: FastifyInstance[] = [];

afterEach(async () => {
  while (apps.length) await apps.pop()?.close();
  while (directories.length) await rm(directories.pop()!, { recursive: true, force: true });
});

async function supportDirectory() {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'interface-language-'));
  directories.push(directory);
  return directory;
}

const service = (directory: string, options: Partial<InterfaceLanguageServiceOptions> = {}) =>
  new InterfaceLanguageService({ directory, supported: true, system: 'uk', ...options });
const fileIn = (directory: string) => path.join(directory, INTERFACE_LANGUAGE_FILE_NAME);

describe('the choice', () => {
  it('is the system language until a page has told one, and survives a restart', async () => {
    const directory = await supportDirectory();
    const onChange = vi.fn();
    const subject = service(directory, {
      onChange,
      now: () => new Date('2026-12-26T10:00:00.000Z')
    });
    expect([subject.chosen, subject.current]).toEqual([null, 'uk']);

    await subject.choose('en');
    await subject.choose('en');
    expect(JSON.parse(await readFile(fileIn(directory), 'utf8'))).toEqual({
      version: 1,
      language: 'en',
      changedAt: '2026-12-26T10:00:00.000Z'
    });
    expect(onChange.mock.calls).toEqual([['en', null]]);
    expect(service(directory).current).toBe('en');
  });

  it('is the later one of two made in a row, and leaves no other file behind', async () => {
    const directory = await supportDirectory();
    const subject = service(directory);
    await Promise.all([subject.choose('en'), subject.choose('uk'), subject.choose('en')]);
    expect(subject.current).toBe('en');
    expect(JSON.parse(await readFile(fileIn(directory), 'utf8')).language).toBe('en');
    expect(await readdir(directory)).toEqual([INTERFACE_LANGUAGE_FILE_NAME]);
  });

  it.each(['{', '[]', '{"version":2,"language":"en"}', '{"version":1,"language":"de"}'])(
    'is nobody’s when the file holds %s',
    async text => {
      const directory = await supportDirectory();
      await writeFile(fileIn(directory), text);
      expect(service(directory).chosen).toBeNull();
    }
  );

  it('takes the system language from the host, and English from an unknown one', () => {
    expect(systemLanguageFromEnvironment({ AGENT_SYSTEM_LANGUAGE: 'uk' })).toBe('uk');
    expect(systemLanguageFromEnvironment({ AGENT_SYSTEM_LANGUAGE: 'pl' })).toBe('en');
    expect(systemLanguageFromEnvironment({})).toBe('en');
  });
});

describe('the routes', () => {
  async function app(subject: InterfaceLanguageService) {
    const instance = Fastify({ logger: false });
    apps.push(instance);
    registerInterfaceLanguageRoutes(instance, { service: subject });
    await instance.ready();
    return (language: unknown) =>
      instance.inject({ method: 'POST', url: '/api/interface-language', payload: { language } });
  }

  it('refuse a language there is no translation to', async () => {
    const directory = await supportDirectory();
    const answer = await (await app(service(directory)))('de');
    expect([answer.statusCode, answer.json()]).toEqual([
      400,
      { error: 'INTERFACE_LANGUAGE_INVALID' }
    ]);
    expect(await readdir(directory)).toEqual([]);
  });

  it('store nothing for a host that would not read it', async () => {
    const directory = await supportDirectory();
    const answer = await (await app(service(directory, { supported: false })))('en');
    expect(answer.statusCode).toBe(501);
    expect(await readdir(directory)).toEqual([]);
  });

  it('say when the choice could not be written, and keep the earlier one', async () => {
    // A file stands where the directory should be.
    const file = path.join(await supportDirectory(), 'occupied');
    await writeFile(file, '');
    const subject = service(file);
    const answer = await (await app(subject))('en');
    expect([answer.statusCode, answer.json()]).toEqual([
      500,
      { error: 'INTERFACE_LANGUAGE_PERSIST_FAILED' }
    ]);
    expect(subject.chosen).toBeNull();
  });
});

it('is advertised only under a host that reads the file', () => {
  const base = {
    nativeFilePicker: true,
    directoryIntake: true,
    revealInFileManager: true,
    indexedFileSearch: true,
    shellContextMenuIntegration: false,
    processPause: true
  };
  expect(advertisedCapabilities(base)).not.toContain('interface-language-v1');
  expect(advertisedCapabilities({ ...base, interfaceLanguage: true })).toContain(
    'interface-language-v1'
  );
});
