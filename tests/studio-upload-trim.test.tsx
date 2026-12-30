// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AGENT_TOOL_CONTRACTS,
  DEFAULT_ROLE_PERMISSIONS,
  type InsertPlacement
} from '@video-compressor/shared';
import { AgentContextOverride } from '../apps/web/src/AgentContext';
import { ToastProvider } from '../apps/web/src/components/toast';
import { primeCellsVisible } from '../apps/web/src/credits/access';
import InsertsPage from '../apps/web/src/inserts/InsertsPage';
import { INITIAL_SETUP, type InsertsSetup } from '../apps/web/src/inserts/job';
import { blankDoc } from '../apps/web/src/inserts/plan';
import { blankData, composeKey, type InsertsProjectData } from '../apps/web/src/inserts/project';
import ReinsertPage from '../apps/web/src/inserts/ReinsertPage';
import type { ClipFacts, SpaceMedia } from '../apps/web/src/studio/montage/types';
import { projectStore } from '../apps/web/src/studio/project/store';
import { MemoryStudioDatabase, replaceStudioDatabase } from '../apps/web/src/studio/store/db';
import { privateCacheActor } from '../apps/web/src/team/private-cache-scope';
import { fakeAgentValue } from './support/fake-agent';

/*
 * A video from the computer is asked about in the Studio as in the folder (owner, 2026-12-30):
 * as it is, or with the stitching cut off. Every way a file comes into a montage is here, in the
 * whole editor; the question itself has its own tests (team-explorer-upload-video-question).
 */

const mocks = vi.hoisted(() => ({
  trim: vi.fn(),
  send: vi.fn(),
  folder: vi.fn()
}));

vi.mock('../apps/web/src/api/client', async original => ({
  ...(await original<typeof import('../apps/web/src/api/client')>()),
  trimVideoForUpload: (...args: unknown[]) => mocks.trim(...args)
}));
vi.mock('../apps/web/src/studio/media/sendVideo', () => ({
  picturesOf: async () => ({ tile: null, sprite: null }),
  sendVideo: (_team: string, file: File) => mocks.send(file)
}));
vi.mock('../apps/web/src/studio/media/browserFacts', async original => ({
  ...(await original<typeof import('../apps/web/src/studio/media/browserFacts')>()),
  browserVideoFacts: async () => ({ durationMs: 20_000, width: 1080, height: 1920 })
}));
vi.mock('../apps/web/src/team/TeamContext', async original => ({
  ...(await original<typeof import('../apps/web/src/team/TeamContext')>()),
  useTeam: () => ({
    teams: [],
    revision: 0,
    notifyStateChanged: vi.fn(),
    permissions: DEFAULT_ROLE_PERMISSIONS.admin
  })
}));
vi.mock('../apps/web/src/api/team', async original => ({
  ...(await original<typeof import('../apps/web/src/api/team')>()),
  invokeTeamFunction: vi.fn(async () => {
    throw new Error('no function is asked in this test');
  })
}));
vi.mock('../apps/web/src/api/clip-looks', async original => ({
  ...(await original<typeof import('../apps/web/src/api/clip-looks')>()),
  readClipSights: async () => null
}));
vi.mock('../apps/web/src/credits/store', () => ({
  useCredits: () => ({ status: { available: 100 } }),
  refreshCredits: vi.fn(async () => undefined)
}));
// The window a video is chosen in, as a drop finds it.
vi.mock('../apps/web/src/inserts/Pickers', () => ({
  Pickers: () => (
    <div aria-modal="true">
      <div className="team-task-picker-dialog" />
    </div>
  )
}));
vi.mock('../apps/web/src/studio/diagnostics', () => ({ studioAttempt: () => vi.fn() }));
vi.mock('../apps/web/src/inserts/library', async original => ({
  ...(await original<typeof import('../apps/web/src/inserts/library')>()),
  loadLibraryFolder: (...args: unknown[]) => mocks.folder(...args),
  scanLibraryTree: vi.fn(async () => ({
    groups: [{ id: 'money', path: ['Money'], clips: 3 }],
    capped: false
  }))
}));
vi.mock('../apps/web/src/api/space-storage', async original => ({
  ...(await original<typeof import('../apps/web/src/api/space-storage')>()),
  spaceMaterialUrl: async () => ({ url: 'https://files/x', expiresAt: '', facts: {} })
}));
vi.mock('../apps/web/src/inserts/transcript', () => ({
  voiceTranscript: async () => null,
  voiceAnalysis: async () => {
    throw new Error('nothing is listened to in this test');
  },
  saveVoiceTranscript: vi.fn(async () => undefined)
}));

const SPACE = 'space';
const PROJECT = 'project-1';
const SCOPE = JSON.stringify([privateCacheActor(), SPACE]);

const fact = (key: string, durationMs = 20_000): ClipFacts => ({
  key,
  contentId: key,
  name: `${key}.mp4`,
  folder: 'Money',
  durationMs,
  width: 1080,
  height: 1920
});
const CLIPS = [fact('a0'), fact('a1'), fact('a2')];
const placement = (slotIndex: number, startMs: number, endMs: number): InsertPlacement => ({
  slotIndex,
  startMs,
  endMs,
  folder: 'Money',
  kind: 'theme',
  clipKey: `a${slotIndex}`,
  clipOffsetMs: 0,
  loop: false,
  reused: false,
  zoom: 'combo'
});
const RECIPE: InsertsSetup = {
  ...INITIAL_SETUP,
  voice: { id: 'voice', name: 'voice.mp4' },
  folders: [
    {
      id: 'money',
      name: 'Money',
      capped: false,
      groups: [{ id: 'money', path: ['Money'], clips: 3, description: '', off: false }]
    }
  ]
};
/** A montage that was made, forty seconds long, with inserts at 0–8 s and 20–24 s. */
function made(): InsertsProjectData {
  const doc = {
    ...blankDoc(),
    placements: [placement(0, 0, 8_000), placement(1, 20_000, 24_000)]
  };
  return {
    ...blankData(RECIPE),
    composed: composeKey(RECIPE),
    answer: { themes: [], wish: [], without: [] },
    voice: {
      id: 'voice',
      contentId: null,
      fromTranscript: false,
      analysis: {
        durationMs: 40_000,
        width: 1080,
        height: 1920,
        frameRate: 30,
        hasAudio: true,
        language: 'en',
        words: [{ text: 'word', startMs: 0, endMs: 800 }]
      }
    },
    facts: [fact('voice', 40_000), ...CLIPS],
    docs: [doc]
  };
}

function fakeMedia(): SpaceMedia {
  const known = new Map<string, ClipFacts>();
  return {
    facts: key => known.get(key) ?? null,
    url: () => null,
    tile: () => null,
    sprite: () => null,
    peaks: async () => null,
    hold: () => undefined,
    renew: async () => undefined,
    subscribe: () => () => undefined,
    remember: list => list.forEach(entry => known.set(entry.key, entry)),
    refresh: async () => undefined,
    dispose: () => undefined
  };
}

let restore = () => {};
beforeEach(() => {
  restore = replaceStudioDatabase(new MemoryStudioDatabase());
  localStorage.setItem('language', 'en');
  primeCellsVisible(true);
  mocks.folder.mockResolvedValue({ clips: CLIPS, truncated: false, unreadable: 0 });
  mocks.trim.mockImplementation(
    async (file: File) => new File(['cut'], file.name, { type: 'video/mp4' })
  );
  mocks.send.mockImplementation(async (file: File) => ({
    materialId: `space-${file.name}`,
    contentId: `content-${file.name}`
  }));
  let blobs = 0;
  URL.createObjectURL = () => `blob:${(blobs += 1)}`;
  URL.revokeObjectURL = () => undefined;
  vi.stubGlobal('PointerEvent', MouseEvent);
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1_000);
  // jsdom lays nothing out: every element is where a pointer at (x, 50) is over it.
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(
    DOMRect.fromRect?.({ x: 0, y: 0, width: 1_000, height: 100 }) ??
      ({ left: 0, top: 0, right: 1_000, bottom: 100, width: 1_000, height: 100 } as DOMRect)
  );
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined);
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
});
afterEach(() => {
  cleanup();
  restore();
  localStorage.clear();
  mocks.trim.mockReset();
  mocks.send.mockReset();
  mocks.folder.mockReset();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function open(
  data: InsertsProjectData,
  { tool = 'inserts', soty = true }: { tool?: 'inserts' | 'reinsert'; soty?: boolean } = {}
) {
  const store = projectStore(SCOPE);
  await store.save({
    id: PROJECT,
    tool,
    name: 'voice',
    cover: null,
    variations: data.docs.length,
    durationMs: null,
    ready: [],
    createdAt: 1,
    revision: 0,
    data
  });
  const Page = tool === 'inserts' ? InsertsPage : ReinsertPage;
  const view = render(
    <AgentContextOverride
      value={fakeAgentValue(
        soty
          ? { toolContracts: AGENT_TOOL_CONTRACTS }
          : { connection: 'not_installed_or_not_running', connectedOnce: false }
      )}
    >
      <ToastProvider>
        <Page
          teamId={SPACE}
          projectId={PROJECT}
          shown
          store={store}
          media={fakeMedia()}
          open={vi.fn()}
          close={vi.fn()}
          gone={vi.fn()}
        />
      </ToastProvider>
    </AgentContextOverride>
  );
  await waitFor(() => expect(document.querySelector('.montage-panel-tabs')).toBeTruthy());
  if (data.docs.length) await waitFor(() => expect(blocks()).toHaveLength(2));
  return view;
}

const blocks = () =>
  document.body.querySelectorAll<HTMLElement>('.montage-clip[data-clip]:not([data-clip="main"])');
const at = (selector: string) => document.querySelector<HTMLElement>(selector)!;
const video = (name = 'hook.mp4') =>
  new File(['a video as it was'], name, { type: 'video/mp4', lastModified: 1 });

function drag(type: 'dragover' | 'drop', target: Element, files: File[], x: number) {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.assign(event, {
    dataTransfer: { types: ['Files'], files, dropEffect: 'none' },
    clientX: x,
    clientY: 50,
    altKey: false,
    relatedTarget: null
  });
  act(() => void target.dispatchEvent(event));
}
/** Files let go over an element, `x` pixels along a thousand that the montage is wide. */
function letGo(selector: string, files: File[], x = 500) {
  drag('dragover', at(selector), files, x);
  drag('dragover', at(selector), files, x);
  drag('drop', at(selector), files, x);
}
async function pickWithButton(files: File[]) {
  const name = 'From computer';
  const button = await screen.findByRole('button', { name });
  const input = button.parentElement!.querySelector<HTMLInputElement>('input[type="file"]')!;
  await userEvent.upload(input, files, { applyAccept: false });
}
const question = (videos = 1) =>
  screen.findByRole('group', { name: new RegExp(`Videos in this upload: ${videos}\\b`, 'u') });
const asked = () => screen.queryAllByRole('group', { name: /Videos in this upload/u });
const press = (name: string) => userEvent.click(screen.getByRole('button', { name }));
const sent = () => mocks.send.mock.calls.map(([file]) => file as File);
const held = () => document.querySelectorAll<HTMLElement>('.montage-held');

const ways: {
  way: string;
  empty: boolean;
  bring(files: File[]): void | Promise<void>;
}[] = [
  { way: 'the timeline', empty: false, bring: files => letGo('.montage-strip', files) },
  { way: 'the panel', empty: false, bring: files => letGo('.montage-panel', files) },
  { way: 'the picture', empty: false, bring: files => letGo('.montage-stage', files) },
  {
    way: 'the button of the clips’ tab',
    empty: false,
    bring: async files => {
      await userEvent.click(screen.getByRole('tab', { name: 'Clips' }));
      await pickWithButton(files);
    }
  },
  { way: 'the empty screen', empty: true, bring: files => letGo('.montage-stage', files) },
  {
    way: 'the window a video is chosen in',
    empty: true,
    bring: files => letGo('.team-task-picker-dialog', files)
  },
  { way: 'the button of the empty screen', empty: true, bring: pickWithButton }
];
const start = (empty: boolean) => (empty ? blankData(INITIAL_SETUP) : made());

describe.each(['inserts', 'reinsert'] as const)('a video from the computer, in %s', tool => {
  it.each(ways)('$way: is asked about, and only the cut one goes in', async ({ empty, bring }) => {
    await open(start(empty), { tool });
    await bring([video()]);
    await question();
    expect(mocks.trim).not.toHaveBeenCalled();
    expect(mocks.send).not.toHaveBeenCalled();
    await press('Trim the stitching');
    await waitFor(() => expect(sent()).toHaveLength(1));
    expect(mocks.trim).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ name: 'hook.mp4' }),
      expect.objectContaining({ operation: 'unstitch' }),
      expect.any(AbortSignal)
    );
    expect(sent()[0]!.size).toBe('cut'.length);
    expect(asked()).toHaveLength(0);
  });
});

describe('the question in a montage', () => {
  it.each(ways)('$way: Esc adds nothing', async ({ empty, bring }) => {
    await open(start(empty));
    const before = [...blocks()].map(block => block.outerHTML);
    await bring([video()]);
    await question();
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(asked()).toHaveLength(0));
    expect(mocks.trim).not.toHaveBeenCalled();
    expect(mocks.send).not.toHaveBeenCalled();
    expect(held()).toHaveLength(0);
    expect(blocks()).toHaveLength(before.length);
  });

  it('is one for all the videos let go together', async () => {
    await open(made());
    letGo('.montage-strip', [video('one.mp4'), video('two.mp4')]);
    await question(2);
    expect(asked()).toHaveLength(1);
    await press('Original');
    await waitFor(() => expect(sent().map(file => file.name)).toEqual(['one.mp4', 'two.mp4']));
    expect(mocks.trim).not.toHaveBeenCalled();
    expect(asked()).toHaveLength(0);
  });

  it('is not asked about a picture or a sound', async () => {
    await open(made());
    letGo('.montage-strip', [
      new File(['x'], 'cover.png', { type: 'image/png' }),
      new File(['x'], 'song.mp3', { type: 'audio/mpeg' })
    ]);
    await waitFor(() => expect(held()).toHaveLength(0));
    expect(asked()).toHaveLength(0);
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it('is not asked about a video of the space', async () => {
    await open(made());
    await userEvent.click(screen.getByRole('tab', { name: 'Clips' }));
    await waitFor(() => expect(document.querySelector('.montage-tile')).toBeTruthy());
    await userEvent.click(at('.montage-tile'));
    expect(asked()).toHaveLength(0);
    expect(mocks.trim).not.toHaveBeenCalled();
  });

  it('says what turns the cut on without Soty, and takes the original', async () => {
    await open(made(), { soty: false });
    letGo('.montage-strip', [video()]);
    await question();
    const trim = screen.getByRole<HTMLButtonElement>('button', { name: 'Trim the stitching' });
    expect(trim.disabled).toBe(true);
    expect(document.getElementById(trim.getAttribute('aria-describedby')!)?.textContent).toBe(
      'Open Soty'
    );
    await press('Original');
    await waitFor(() => expect(sent()).toHaveLength(1));
    expect(sent()[0]!.size).toBe('a video as it was'.length);
  });
});

describe('the place a video was let go at', () => {
  const startOf = (node: HTMLElement) => Number(node.style.getPropertyValue('--montage-start'));
  const lengthOf = (node: HTMLElement) => Number(node.style.getPropertyValue('--montage-length'));

  it('is held while it is asked about and cut, and the video stands there after', async () => {
    let finish: (file: File) => void = () => {};
    mocks.trim.mockImplementation(() => new Promise<File>(done => (finish = done)));
    await open(made());
    letGo('.montage-strip', [video()], 350);
    await question();
    expect(held()).toHaveLength(1);
    // In the free room between the inserts, where a clip let go there would stand.
    const place = startOf(held()[0]!);
    const length = lengthOf(held()[0]!);
    expect(place).toBeGreaterThanOrEqual(8_000);
    expect(place + length).toBeLessThanOrEqual(20_000);
    await press('Trim the stitching');
    await waitFor(() => expect(mocks.trim).toHaveBeenCalled());
    expect(startOf(held()[0]!)).toBe(place);
    // How it goes is said over the picture, and nothing is in the montage yet.
    expect(at('.montage-upload').textContent).toContain('Trimming the stitching');
    expect(blocks()).toHaveLength(2);
    await act(async () => finish(new File(['cut'], 'hook.mp4', { type: 'video/mp4' })));
    await waitFor(() => expect(blocks()).toHaveLength(3));
    expect(held()).toHaveLength(0);
    const laid = [...blocks()].find(block => startOf(block) === place);
    expect(laid && lengthOf(laid)).toBe(length);
  });

  it('keeps an error with «Repeat» when the cut failed: the original never goes in', async () => {
    mocks.trim.mockRejectedValueOnce(new Error('PROCESS_FAILED'));
    await open(made());
    letGo('.montage-strip', [video('bad.mp4'), video('good.mp4')], 350);
    const place = startOf(held()[0]!);
    await question(2);
    await press('Trim the stitching');
    // The other video goes in; this one waits in its place.
    await waitFor(() => expect(sent().map(file => file.name)).toEqual(['good.mp4']));
    await waitFor(() => expect(document.querySelector('.montage-held.is-failed')).toBeTruthy());
    const failed = at('.montage-held.is-failed');
    expect(startOf(failed)).toBe(place);
    expect(failed.getAttribute('aria-label')).toContain('bad.mp4');
    await userEvent.click(failed.querySelector<HTMLElement>('button[aria-label="Repeat"]')!);
    // It was answered: it is cut once more, not asked about.
    await waitFor(() => expect(sent().map(file => file.name)).toEqual(['good.mp4', 'bad.mp4']));
    expect(asked()).toHaveLength(0);
    expect(sent().every(file => file.size === 'cut'.length)).toBe(true);
    expect(held()).toHaveLength(0);
  });

  it('is let go of with «Remove»', async () => {
    mocks.trim.mockRejectedValueOnce(new Error('PROCESS_FAILED'));
    await open(made());
    letGo('.montage-strip', [video()], 350);
    await question();
    await press('Trim the stitching');
    await waitFor(() => expect(document.querySelector('.montage-held.is-failed')).toBeTruthy());
    await userEvent.click(
      at('.montage-held.is-failed').querySelector<HTMLElement>('button:last-of-type')!
    );
    expect(held()).toHaveLength(0);
    expect(blocks()).toHaveLength(2);
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it('a montage closed in the middle of a cut stops it and sends nothing', async () => {
    let signal: AbortSignal | undefined;
    mocks.trim.mockImplementation(
      (_file: File, _how: unknown, stop: AbortSignal) =>
        new Promise((_done, fail) => {
          signal = stop;
          stop.addEventListener('abort', () => fail(stop.reason));
        })
    );
    const view = await open(made());
    letGo('.montage-strip', [video()], 350);
    await question();
    await press('Trim the stitching');
    await waitFor(() => expect(signal).toBeTruthy());
    view.unmount();
    await waitFor(() => expect(signal!.aborted).toBe(true));
    const [kept] = await projectStore(SCOPE).list();
    expect(mocks.send).not.toHaveBeenCalled();
    expect(JSON.stringify(kept)).not.toContain('local:');
  });
});

describe('a main video that could not be cut', () => {
  it('is not brought as it was, and «Repeat» cuts it again', async () => {
    mocks.trim.mockRejectedValueOnce(new Error('PROCESS_FAILED'));
    await open(blankData(INITIAL_SETUP));
    await pickWithButton([video()]);
    await question();
    await press('Trim the stitching');
    const retry = await screen.findByRole('button', { name: 'Repeat' });
    expect(mocks.send).not.toHaveBeenCalled();
    await userEvent.click(retry);
    await waitFor(() => expect(sent()).toHaveLength(1));
    expect(sent()[0]!.size).toBe('cut'.length);
  });
});
