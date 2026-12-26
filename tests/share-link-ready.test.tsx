// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock('../apps/web/src/api/team', async importOriginal => ({
  ...(await importOriginal<typeof import('../apps/web/src/api/team')>()),
  invokeTeamFunction: invoke
}));

import { rememberSpaceBackend, spaceStorageApi } from '../apps/web/src/api/space-storage';
import { ToastProvider } from '../apps/web/src/components/toast';
import { translate } from '../apps/web/src/i18n';
import { useMaterialActionHost } from '../apps/web/src/team/materials/MaterialActionHost';
import {
  spaceStorageJournalParams,
  type SpaceStorageJournalEntry
} from '../supabase/functions/_shared/space-storage-journal';
import { issueShareLink, type ShareLinkDeps } from '../supabase/functions/space-storage/read';

/*
 * «Copy link» gives an address only once the file behind it is ready (20270314100000): a person
 * pastes it into an ad at once, and Facebook must never be the first to find «preparing».
 */

const TEAM = '05727000-0000-4000-8000-000000000011';
const FILE = '05727000-0000-4000-8000-000000000021';
const TOKEN = 'T'.repeat(43);
const URL_READY = `https://files-beta.soty.pp.ua/s/${TOKEN}`;

describe('the server', () => {
  const row = (state: string, verdict = 'copy') => [
    {
      team_id: TEAM,
      state,
      verdict: state === 'ready' ? verdict : null,
      r2_key: state === 'ready' ? `t/${TEAM}/d/${'a'.repeat(64)}/9001/clean` : null,
      file_name: 'Кліп.mp4',
      content_type: 'video/mp4',
      byte_size: state === 'ready' ? 10 : null
    }
  ];
  function ask(answers: unknown[]) {
    const journal: SpaceStorageJournalEntry[] = [];
    const pause = vi.fn(async (_ms: number) => undefined);
    let looks = 0;
    const deps = {
      actorId: '05727000-0000-4000-8000-000000000001',
      rpc: async (name: string) => {
        if (name === 'service_space_storage_context')
          return {
            member: true,
            storageBackend: 'r2',
            storagePilot: false,
            actorPilot: false,
            workspaceAllowed: true,
            archived: false,
            allowed: true,
            accessEpoch: '7',
            contentRevision: '0',
            rootMaterialId: null
          };
        expect(name).toBe('service_space_share_open');
        return answers[Math.min(looks++, answers.length - 1)];
      },
      userRpc: async () => TOKEN,
      config: { filesOrigin: 'https://files-beta.soty.pp.ua' },
      journal: async (entry: SpaceStorageJournalEntry) => journal.push(entry),
      operationId: '05727000-0000-4000-8000-0000000000ff',
      client: { kind: 'web', version: '1.8.0' },
      pause
    } as unknown as ShareLinkDeps;
    const result = issueShareLink({ teamId: TEAM, materialId: FILE }, deps);
    return { result, journal, pause };
  }

  it('gives the address at once when the file is ready', async () => {
    const { result, pause, journal } = ask([row('ready')]);
    expect(await result).toEqual({ url: URL_READY });
    expect(pause).not.toHaveBeenCalled();
    expect(journal).toMatchObject([{ outcome: 'ok', code: null }]);
  });

  it('waits for a file that is being prepared, and gives the address the moment it is ready', async () => {
    const { result, pause } = ask([row('preparing'), row('preparing'), row('ready')]);
    expect(await result).toEqual({ url: URL_READY });
    expect(pause).toHaveBeenCalledTimes(2);
  });

  it('never gives the address of a file that is not ready, and leaves a row about it', async () => {
    const { result, pause, journal } = ask([row('preparing')]);
    expect(await result).toEqual({ preparing: true });
    expect(pause.mock.calls.reduce((sum, [ms]) => sum + ms, 0)).toBe(8_000);
    // The journal takes closed codes only and drops the rest in silence.
    expect(spaceStorageJournalParams(journal[0])).toMatchObject({
      p_outcome: 'ok',
      p_code: 'PREPARING'
    });
  });

  it('gives no address of a file that everybody would be refused', async () => {
    for (const verdict of ['refused', 'foreign', 'unknown']) {
      const { result, journal } = ask([row('preparing'), row('ready', verdict)]);
      await expect(result).rejects.toMatchObject({ code: 'UNSUPPORTED_MEDIA', retryable: false });
      expect(spaceStorageJournalParams(journal[0])).toMatchObject({
        p_outcome: 'rejected',
        p_code: 'UNSUPPORTED_MEDIA'
      });
    }
  });

  it('does not judge a file just replaced by what it held before', async () => {
    const former = (verdict: string) =>
      row('ready', verdict).map(one => ({ ...one, former: true }));
    // It was refused, and what replaced it opens.
    const better = ask([former('foreign'), row('ready')]);
    expect(await better.result).toEqual({ url: URL_READY });
    // It opened, and what replaced it will answer 415 to everybody.
    const worse = ask([former('copy'), row('ready', 'foreign')]);
    await expect(worse.result).rejects.toMatchObject({ code: 'UNSUPPORTED_MEDIA' });
    expect(await ask([former('copy')]).result).toEqual({ preparing: true });
  });

  it('says so when the file fails again and again, or the link was closed meanwhile', async () => {
    await expect(ask([row('later')]).result).rejects.toMatchObject({ code: 'STORAGE_UNAVAILABLE' });
    await expect(ask([row('preparing'), []]).result).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});

/** Answers the way `invokeTeamFunction` does: the reply goes through the caller's own check. */
const answer = (value: unknown) => async (_name: string, _body: unknown, guard: unknown) => {
  if (!(guard as (value: unknown) => boolean)(value)) throw new Error('malformed');
  return value;
};

describe('the page', () => {
  beforeEach(() => {
    rememberSpaceBackend(TEAM, 'r2');
    vi.stubEnv('VITE_PUBLIC_FILE_LINKS', 'on');
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
    invoke.mockReset();
  });

  it('asks again until there is an address', async () => {
    invoke
      .mockImplementationOnce(answer({ preparing: true }))
      .mockImplementationOnce(answer({ preparing: true }))
      .mockImplementationOnce(answer({ url: URL_READY }));
    expect(await spaceStorageApi.shareLink(TEAM, FILE)).toEqual({ url: URL_READY });
    expect(invoke).toHaveBeenCalledTimes(3);
    expect(invoke.mock.calls[0]!.slice(0, 2)).toEqual([
      'space-storage/share-link',
      { teamId: TEAM, materialId: FILE }
    ]);
  });

  it('gives up after some minutes instead of asking for ever', async () => {
    invoke.mockImplementation(answer({ preparing: true }));
    await expect(spaceStorageApi.shareLink(TEAM, FILE)).rejects.toMatchObject({
      code: 'STORAGE_UNAVAILABLE'
    });
    expect(invoke).toHaveBeenCalledTimes(36);
  });

  function Copy() {
    const host = useMaterialActionHost({
      teamId: TEAM,
      storageKind: 'shared_drive',
      surface: 'catalog_manager',
      material: {
        id: FILE,
        teamId: TEAM,
        name: 'Кліп.mp4',
        kind: 'file',
        category: 'video',
        availability: 'ready'
      },
      permissions: {
        upload: true,
        process: true,
        download: true,
        view: true,
        edit: true,
        delete: true,
        manage_members: true,
        manage_metadata: true
      },
      browseClient: {} as never,
      onChanged: () => undefined
    });
    return <button onClick={host.handlers.copyLink}>copy</button>;
  }
  const text = (key: Parameters<typeof translate>[1]) => translate('en', key);
  function press() {
    vi.useFakeTimers();
    let settle!: { ok: (url: string) => void; fail: (cause?: Error) => void };
    vi.spyOn(spaceStorageApi, 'shareLink').mockReturnValue(
      new Promise((resolve, reject) => {
        settle = {
          ok: url => resolve({ url }),
          fail: (cause = new Error('later')) => reject(cause)
        };
      })
    );
    const writeText = vi.fn(async (_text: string) => undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    render(
      <ToastProvider>
        <Copy />
      </ToastProvider>
    );
    act(() => screen.getByText('copy').click());
    return { settle, writeText };
  }
  const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

  it('says «preparing» only when it takes time, and then that the link is copied', async () => {
    const { settle, writeText } = press();
    await pass(900);
    expect(screen.queryByText(text('materialShareLinkPreparing'))).toBeNull();
    await pass(200);
    expect(screen.getByText(text('materialShareLinkPreparing'))).toBeTruthy();
    // It stays for as long as it takes.
    await pass(60_000);
    expect(screen.getByText(text('materialShareLinkPreparing'))).toBeTruthy();
    expect(writeText).not.toHaveBeenCalled();
    settle.ok(URL_READY);
    await pass(10);
    expect(writeText).toHaveBeenCalledWith(URL_READY);
    expect(screen.queryByText(text('materialShareLinkPreparing'))).toBeNull();
    expect(screen.getByText(text('materialShareLinkCopied'))).toBeTruthy();
  });

  it('copies the address inside Soty in a build without public links, and asks the server for none', async () => {
    vi.stubEnv('VITE_PUBLIC_FILE_LINKS', '');
    const { writeText } = press();
    await pass(10);
    expect(spaceStorageApi.shareLink).not.toHaveBeenCalled();
    expect(writeText).toHaveBeenCalledTimes(1);
    const copied = writeText.mock.calls[0]![0];
    expect(copied.startsWith(window.location.origin)).toBe(true);
    expect(copied).toContain(FILE);
    expect(copied).not.toContain('/s/');
    expect(screen.getByText(text('materialSotyLinkCopied'))).toBeTruthy();
  });

  it('never leaves «preparing» standing when it fails, nor copies anything', async () => {
    const { settle, writeText } = press();
    await pass(1_100);
    settle.fail();
    await pass(10);
    expect(screen.queryByText(text('materialShareLinkPreparing'))).toBeNull();
    expect(screen.getByText(text('quickCatalogCopyAllFailed'))).toBeTruthy();
    expect(writeText).not.toHaveBeenCalled();
  });

  it('names the reason when only the server saw that the file can have no link', async () => {
    const { settle, writeText } = press();
    const { TeamApiError } = await import('../apps/web/src/api/team');
    settle.fail(new TeamApiError('UNSUPPORTED_MEDIA', false));
    await pass(10);
    expect(screen.getByText(text('materialReasonNoLinkForFormat'))).toBeTruthy();
    expect(writeText).not.toHaveBeenCalled();
  });
});
