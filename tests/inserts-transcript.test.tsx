// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, render, renderHook, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TeamApiError, teamApi } from '../apps/web/src/api/team';
import { spaceStorageApi } from '../apps/web/src/api/space-storage';
import {
  saveVoiceTranscript,
  timedWords,
  TranscriptChoice,
  voiceAnalysis,
  voiceTranscript
} from '../apps/web/src/inserts/transcript';
import type { VoiceoverAnalysis } from '../apps/web/src/inserts/api';
import { INITIAL_SETUP, type InsertsSetup } from '../apps/web/src/inserts/job';
import { blankDoc } from '../apps/web/src/inserts/plan';
import { usePlan } from '../apps/web/src/inserts/usePlan';
import { useReading, type ReadingHandle } from '../apps/web/src/inserts/useReading';
import { useMontage } from '../apps/web/src/studio/montage/useMontage';
import type { ClipFacts, SpaceMedia } from '../apps/web/src/studio/montage/types';

/*
 * The voiceover's transcript in the space, both ways (owner, 2026-12-13). A transcript the space
 * already holds is offered instead of listening — when it has the times of its words, which only
 * a timed one (.srt, .vtt) does; the space's own Transcribe makes a plain .txt. A transcription
 * made by the studio goes into the space as that Transcribe would put it, and a failure there
 * never stops the inserts.
 */

const SPACE = '20000000-0000-4000-8000-000000000001';
const VOICE = '30000000-0000-4000-8000-000000000001';
const FOLDER = '40000000-0000-4000-8000-000000000001';
const VOICE_FOLDER = '40000000-0000-4000-8000-000000000002';

const mocks = vi.hoisted(() => ({
  analyze: vi.fn(),
  facts: vi.fn(),
  folder: vi.fn(),
  scan: vi.fn(),
  agentRun: vi.fn(),
  materialUrl: vi.fn(),
  plan: vi.fn()
}));

vi.mock('../apps/web/src/credits/store', () => ({
  useCredits: () => ({ status: { available: 100 } }),
  refreshCredits: vi.fn(async () => undefined)
}));
vi.mock('../apps/web/src/inserts/api', async original => ({
  ...(await original<typeof import('../apps/web/src/inserts/api')>()),
  analyzeVoiceover: mocks.analyze,
  planInserts: mocks.plan
}));
vi.mock('../apps/web/src/inserts/library', async original => ({
  ...(await original<typeof import('../apps/web/src/inserts/library')>()),
  browserVideoFacts: mocks.facts,
  loadLibraryFolder: mocks.folder,
  scanLibraryTree: mocks.scan
}));
vi.mock('../apps/web/src/api/client', async original => ({
  ...(await original<typeof import('../apps/web/src/api/client')>()),
  startTeamAgentProcess: mocks.agentRun
}));
vi.mock('../apps/web/src/api/space-storage', async original => ({
  ...(await original<typeof import('../apps/web/src/api/space-storage')>()),
  spaceMaterialUrl: mocks.materialUrl
}));

const SRT = `1
00:00:00,000 --> 00:00:01,000
Hello world

2
00:00:01,500 --> 00:00:03,500
<i>one</i> two three
`;

const LISTENED: VoiceoverAnalysis = {
  durationMs: 4000,
  width: 1080,
  height: 1920,
  frameRate: 30,
  hasAudio: true,
  language: 'en',
  words: [
    { text: 'Hello', startMs: 0, endMs: 400 },
    { text: 'world', startMs: 400, endMs: 900 }
  ]
};

const companion = (name: string, hasText = true) => ({
  id: 'transcript-1',
  name,
  ingestState: 'full',
  hasText
});

beforeEach(() => {
  localStorage.setItem('language', 'en');
  mocks.analyze.mockResolvedValue(LISTENED);
  mocks.facts.mockResolvedValue({ durationMs: 4000.4, width: 1080, height: 1920 });
  mocks.scan.mockResolvedValue({
    groups: [{ id: FOLDER, path: ['Clips'], clips: 1 }],
    capped: false
  });
  mocks.folder.mockResolvedValue({
    clips: [{ clip: { key: 'a.mp4', folder: 'Clips', durationMs: 5000 }, name: 'a.mp4', url: 'u' }],
    truncated: false,
    unreadable: 0
  });
  mocks.agentRun.mockResolvedValue({ state: 'succeeded', materialId: 'saved-1' });
  mocks.materialUrl.mockImplementation(async ({ materialId }: { materialId: string }) => ({
    url: `https://files.test/${materialId}`,
    expiresAt: '',
    facts: { contentId: 'content-1' }
  }));
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(SRT))
  );
  vi.spyOn(spaceStorageApi, 'readMaterials').mockResolvedValue([
    { parentMaterialId: VOICE_FOLDER } as never
  ]);
  vi.spyOn(teamApi, 'startProcess').mockResolvedValue({
    operationId: 'op-1',
    sourceGrant: 'source',
    finalizeGrant: 'finalize'
  } as never);
  vi.spyOn(teamApi, 'renameMaterial').mockResolvedValue({} as never);
  vi.spyOn(teamApi, 'requestDownload').mockResolvedValue({
    kind: 'agent',
    transferUrl: 'https://transfer.test',
    grant: 'grant'
  } as never);
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  mocks.analyze.mockReset();
  mocks.agentRun.mockReset();
  mocks.plan.mockReset();
});

describe('a timed transcript', () => {
  it('gives every word of a cue a share of its time, by length', () => {
    expect(timedWords(SRT)).toEqual([
      { text: 'Hello', startMs: 0, endMs: 500 },
      { text: 'world', startMs: 500, endMs: 1000 },
      { text: 'one', startMs: 1500, endMs: 2045 },
      { text: 'two', startMs: 2045, endMs: 2591 },
      { text: 'three', startMs: 2591, endMs: 3500 }
    ]);
  });

  it('reads WebVTT too, and gives nothing for plain text', () => {
    expect(timedWords('WEBVTT\n\n00:01.000 --> 00:02.000 align:start\nHi there\n')).toEqual([
      { text: 'Hi', startMs: 1000, endMs: 1286 },
      { text: 'there', startMs: 1286, endMs: 2000 }
    ]);
    expect(timedWords('Hello world\nOne two three')).toEqual([]);
  });

  it('is only the space transcript that has times: .srt or .vtt, with its text read in', async () => {
    const found = vi.spyOn(teamApi, 'getTranscriptCompanion');
    found.mockResolvedValueOnce(companion('voice.srt'));
    expect(await voiceTranscript(SPACE, VOICE)).toEqual({ id: 'transcript-1', timed: true });
    found.mockResolvedValueOnce(companion('voice.VTT'));
    expect((await voiceTranscript(SPACE, VOICE))?.timed).toBe(true);
    found.mockResolvedValueOnce(companion('voice.txt'));
    expect((await voiceTranscript(SPACE, VOICE))?.timed).toBe(false);
    found.mockResolvedValueOnce(companion('voice.srt', false));
    expect((await voiceTranscript(SPACE, VOICE))?.timed).toBe(false);
    found.mockResolvedValueOnce(null);
    expect(await voiceTranscript(SPACE, VOICE)).toBeNull();
  });
});

describe('reading the voiceover', () => {
  const read = (transcript: Parameters<typeof voiceAnalysis>[0]['transcript'], fresh = false) => {
    const listen = vi.fn(async () => LISTENED);
    return {
      listen,
      done: voiceAnalysis({
        teamId: SPACE,
        voiceUrl: 'https://files.test/voice',
        transcript,
        fresh,
        listen,
        signal: new AbortController().signal
      })
    };
  };

  it('takes a timed transcript instead of listening, and saves nothing', async () => {
    const { listen, done } = read({ id: 'transcript-1', timed: true });
    const { analysis, save } = await done;
    expect(listen).not.toHaveBeenCalled();
    expect(save).toBe(false);
    expect(fetch).toHaveBeenCalledWith('https://files.test/transcript-1', expect.anything());
    expect(analysis).toMatchObject({ durationMs: 4000, width: 1080, height: 1920 });
    expect(analysis.words.map(word => word.text)).toEqual([
      'Hello',
      'world',
      'one',
      'two',
      'three'
    ]);
  });

  it('listens when asked to again, and that transcription replaces the space’s', async () => {
    const { listen, done } = read({ id: 'transcript-1', timed: true }, true);
    expect(await done).toEqual({ analysis: LISTENED, save: true });
    expect(listen).toHaveBeenCalledTimes(1);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('listens for a video with no transcript, and saves what it heard', async () => {
    const { listen, done } = read(null);
    expect((await done).save).toBe(true);
    expect(listen).toHaveBeenCalledTimes(1);
  });

  it('listens past a plain transcript, and leaves it as it is', async () => {
    expect((await read({ id: 'transcript-1', timed: false }).done).save).toBe(false);
    // Not known yet: nothing is replaced on a guess.
    expect((await read(undefined).done).save).toBe(false);
  });
});

describe('saving a transcription to the space', () => {
  it('runs the space’s own Transcribe of the video, beside it, named after it', async () => {
    await saveVoiceTranscript(SPACE, { id: VOICE, name: 'voice.final.mp4' }, 7);
    expect(teamApi.startProcess).toHaveBeenCalledWith(
      expect.objectContaining({
        teamId: SPACE,
        materialId: VOICE,
        toolId: 'transcription',
        optionsSummary: {},
        destinationFolderId: VOICE_FOLDER,
        outputName: 'voice.final.txt',
        conflictMode: 'keep_both',
        toolContractVersion: 7
      })
    );
    expect(mocks.agentRun).toHaveBeenCalledWith({
      operationId: 'op-1',
      toolId: 'transcription',
      options: {},
      sourceGrant: 'source',
      finalizeGrant: 'finalize'
    });
    expect(teamApi.renameMaterial).toHaveBeenCalledWith(
      expect.objectContaining({ materialId: 'saved-1', newName: 'voice.final.txt' })
    );
  });

  it('puts the transcript in the space root for a video that stands there, asking the space for it', async () => {
    vi.spyOn(spaceStorageApi, 'readMaterials').mockResolvedValue([
      { parentMaterialId: null } as never
    ]);
    const root = vi.spyOn(teamApi, 'spaceRoot').mockResolvedValue('root-folder');
    await saveVoiceTranscript(SPACE, { id: VOICE, name: 'voice.mp4' }, 7);
    expect(root).toHaveBeenCalledWith(SPACE);
    expect(teamApi.startProcess).toHaveBeenCalledWith(
      expect.objectContaining({ destinationFolderId: 'root-folder' })
    );
  });

  it('does not start a run when the space has no root to put it in', async () => {
    vi.spyOn(spaceStorageApi, 'readMaterials').mockResolvedValue([
      { parentMaterialId: null } as never
    ]);
    vi.spyOn(teamApi, 'spaceRoot').mockResolvedValue(null);
    await expect(saveVoiceTranscript(SPACE, { id: VOICE, name: 'v.mp4' }, 7)).rejects.toThrow(
      'INVALID_INPUT'
    );
    expect(teamApi.startProcess).not.toHaveBeenCalled();
  });

  it('fails when the run does not succeed', async () => {
    mocks.agentRun.mockResolvedValueOnce({ state: 'failed' });
    await expect(saveVoiceTranscript(SPACE, { id: VOICE, name: 'v.mp4' }, 7)).rejects.toThrow(
      'PROCESS_FAILED'
    );
  });
});

describe('the choice on the page', () => {
  it('is shown only for a transcript that can stand in for listening', async () => {
    const onChange = vi.fn();
    const { rerender } = render(
      <TranscriptChoice transcript={null} fresh={false} onChange={onChange} />
    );
    expect(screen.queryByRole('radiogroup')).toBeNull();
    expect(screen.queryByText('Use the existing transcript')).toBeNull();
    rerender(
      <TranscriptChoice
        transcript={{ id: 'transcript-1', timed: false }}
        fresh={false}
        onChange={onChange}
      />
    );
    expect(screen.queryByText('Use the existing transcript')).toBeNull();
    rerender(
      <TranscriptChoice
        transcript={{ id: 'transcript-1', timed: true }}
        fresh={false}
        onChange={onChange}
      />
    );
    expect(screen.getByText('Use the existing transcript')).toBeTruthy();
    await userEvent.setup().click(screen.getByText('Transcribe again'));
    expect(onChange).toHaveBeenCalledWith(true);
  });
});

// ---------------------------------------------------------------- reading and saving, as the editor does

const setupOf = (over: Partial<InsertsSetup> = {}): InsertsSetup => ({
  ...INITIAL_SETUP,
  voice: { id: VOICE, name: 'voice.mp4' },
  folders: [
    {
      id: FOLDER,
      name: 'Clips',
      capped: false,
      groups: [{ id: FOLDER, path: ['Clips'], clips: 1, description: '', off: false }]
    }
  ],
  ...over
});
const media = (): SpaceMedia =>
  ({
    remember: vi.fn(),
    facts: () => null,
    subscribe: () => () => undefined,
    refresh: async () => undefined
  }) as unknown as SpaceMedia;

describe('the reading of the voiceover', () => {
  const read = (setup: InsertsSetup) =>
    renderHook(() =>
      useReading({
        teamId: SPACE,
        setup,
        stored: null,
        media: media(),
        agent: { ready: true, transcription: 7 }
      })
    );

  it('reads a timed voiceover from its transcript, without listening or saving', async () => {
    vi.spyOn(teamApi, 'getTranscriptCompanion').mockResolvedValue(companion('voice.srt'));
    const { result } = read(setupOf());
    await waitFor(() => expect(result.current.voice).toBe('ready'), { timeout: 3000 });
    expect(mocks.analyze).not.toHaveBeenCalled();
    expect(result.current.fromTranscript).toBe(true);
    expect(result.current.analysis?.words).toHaveLength(5);
    act(() => result.current.saveTranscript());
    expect(teamApi.startProcess).not.toHaveBeenCalled();
  });

  it('listens again when asked, and the new transcription is the one put in the space', async () => {
    vi.spyOn(teamApi, 'getTranscriptCompanion').mockResolvedValue(companion('voice.srt'));
    const { result } = read(setupOf({ fresh: true }));
    await waitFor(() => expect(result.current.voice).toBe('ready'), { timeout: 3000 });
    expect(mocks.analyze).toHaveBeenCalledTimes(1);
    expect(result.current.fromTranscript).toBe(false);
    act(() => result.current.saveTranscript());
    await waitFor(() => expect(teamApi.startProcess).toHaveBeenCalledTimes(1));
  });

  it('saves a new transcription only once, and only when the person goes on to the paid step', async () => {
    vi.spyOn(teamApi, 'getTranscriptCompanion').mockResolvedValue(null);
    const { result } = read(setupOf());
    await waitFor(() => expect(result.current.voice).toBe('ready'), { timeout: 3000 });
    expect(teamApi.startProcess).not.toHaveBeenCalled();
    act(() => {
      result.current.saveTranscript();
      result.current.saveTranscript();
    });
    await waitFor(() => expect(teamApi.startProcess).toHaveBeenCalledTimes(1));
  });

  it('goes on when the space would not take the transcription, and says so', async () => {
    mocks.agentRun.mockResolvedValue({ state: 'failed' });
    vi.spyOn(teamApi, 'getTranscriptCompanion').mockResolvedValue(null);
    const { result } = read(setupOf());
    await waitFor(() => expect(result.current.voice).toBe('ready'), { timeout: 3000 });
    act(() => result.current.saveTranscript());
    await waitFor(() => expect(result.current.notSaved).toBe(true));
    expect(result.current.analysis).not.toBeNull();
  });
});

describe('the plan’s job key', () => {
  const PLAN = { plan: { slots: [], wish: [] }, price: 3, reused: false, credits: null };
  const clip = (key: string): ClipFacts => ({
    key,
    contentId: null,
    name: key,
    folder: 'Clips',
    durationMs: 9000,
    width: 1080,
    height: 1920
  });
  const analysis: VoiceoverAnalysis = {
    ...LISTENED,
    durationMs: 40_000,
    words: Array.from({ length: 40 }, (_, at) => ({
      text: `w${at}`,
      startMs: at * 1000,
      endMs: at * 1000 + 800
    }))
  };
  const reading = {
    voice: 'ready',
    clips: 'ready',
    step: null,
    fraction: null,
    analysis,
    library: {
      clips: ['a', 'b', 'c', 'd', 'e', 'f'].map(clip),
      hooks: [],
      music: [],
      truncated: false,
      unreadable: 0
    },
    folders: [{ id: FOLDER, name: 'Clips' }],
    fromTranscript: false,
    needsAgent: false,
    stopped: false,
    error: null,
    notSaved: false,
    saveTranscript: vi.fn(),
    cancel: vi.fn(),
    retry: vi.fn(),
    listenAgain: vi.fn()
  } as unknown as ReadingHandle;

  const harness = () =>
    renderHook(() => {
      const montage = useMontage({ docs: [], blank: blankDoc(), composed: false });
      const plan = usePlan({
        teamId: SPACE,
        scope: 'scope',
        setup: setupOf({ variations: 2 }),
        reading,
        montage,
        composed: null,
        onComposed: vi.fn()
      });
      return plan;
    });
  const keys = () => mocks.plan.mock.calls.map(([call]) => (call as { jobKey: string }).jobKey);
  const press = async (
    result: { current: { run(): void; error: string | null } },
    calls: number
  ) => {
    act(() => result.current.run());
    await waitFor(() => expect(mocks.plan).toHaveBeenCalledTimes(calls), { timeout: 3000 });
    await act(async () => undefined);
  };

  it('asks for consent on a new key when the server says the old one is spent', async () => {
    mocks.plan
      .mockRejectedValueOnce(new TeamApiError('KEY_REUSED', false))
      .mockResolvedValueOnce(PLAN);
    const { result } = harness();
    await press(result, 1);
    await waitFor(() =>
      expect(result.current.error).toBe('Previous attempt closed. Confirm a new plan.')
    );
    await press(result, 2);
    const [first, second] = keys();
    expect(second).not.toBe(first);
  });

  it('keeps the key while the plan is still being made, and says so in its own words', async () => {
    mocks.plan.mockRejectedValue(new TeamApiError('IDEMPOTENCY_CONFLICT', true));
    const { result } = harness();
    await press(result, 1);
    await waitFor(() =>
      expect(result.current.error).toBe(
        'The plan is still being put together. Try again in a minute.'
      )
    );
    await press(result, 2);
    const [first, second] = keys();
    expect(second).toBe(first);
  });

  it('says the credits are back, and takes a new key, only when the server refunded them', async () => {
    mocks.plan.mockRejectedValueOnce(
      new TeamApiError('MODEL_UNAVAILABLE', true, { refunded: true })
    );
    const { result } = harness();
    await press(result, 1);
    await waitFor(() =>
      expect(result.current.error).toBe(
        "The AI isn't answering right now. Your credits are back, try again in a minute."
      )
    );
    mocks.plan.mockRejectedValueOnce(new TeamApiError('MODEL_UNAVAILABLE', true));
    await press(result, 2);
    await waitFor(() =>
      expect(result.current.error).toBe("The AI isn't answering right now. Try again in a minute.")
    );
    mocks.plan.mockRejectedValueOnce(new TeamApiError('MODEL_UNAVAILABLE', true));
    await press(result, 3);
    const [first, second, third] = keys();
    expect(second).not.toBe(first);
    // Nothing was said to be refunded: the key stays, so the server can still settle it.
    expect(third).toBe(second);
  });
});
