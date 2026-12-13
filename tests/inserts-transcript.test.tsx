// @vitest-environment jsdom
import React from 'react';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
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
import InsertsPage from '../apps/web/src/inserts/InsertsPage';
import type { VoiceoverAnalysis } from '../apps/web/src/inserts/api';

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

vi.mock('../apps/web/src/AgentContext', async original => ({
  ...(await original<typeof import('../apps/web/src/AgentContext')>()),
  useAgentStatus: () => ({
    connection: 'connected',
    connectedOnce: true,
    toolContracts: { inserts: 99, transcription: 7 }
  })
}));
vi.mock('../apps/web/src/team/TeamContext', async original => ({
  ...(await original<typeof import('../apps/web/src/team/TeamContext')>()),
  useTeam: () => ({
    teams: [{ id: SPACE, storageBackend: 'r2', permissions: { process: true } }]
  })
}));
vi.mock('../apps/web/src/team/tasks/TaskAttachmentPicker', () => ({
  TaskAttachmentPicker: ({
    trigger,
    onAdd
  }: {
    trigger: (open: () => void) => React.ReactNode;
    onAdd: (rows: { id: string; name: string; category: string }[]) => void;
  }) => <>{trigger(() => onAdd([{ id: VOICE, name: 'voice.mp4', category: 'video' }]))}</>
}));
vi.mock('../apps/web/src/team/catalog/FolderPicker', () => ({
  FolderPicker: ({ onSelect }: { onSelect: (folder: { id: string; name: string }) => void }) => (
    <button type="button" onClick={() => onSelect({ id: FOLDER, name: 'Clips' })}>
      Take Clips
    </button>
  )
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

  async function prepare(transcript: ReturnType<typeof companion> | null) {
    vi.spyOn(teamApi, 'getTranscriptCompanion').mockResolvedValue(transcript);
    const user = userEvent.setup();
    render(<InsertsPage teamId={SPACE} />);
    await user.click(await screen.findByRole('button', { name: 'Choose a video' }));
    await user.click(screen.getByRole('button', { name: 'Add a folder' }));
    await user.click(screen.getByRole('button', { name: 'Take Clips' }));
    return user;
  }

  it('reads a timed voiceover from its transcript, without listening', async () => {
    const user = await prepare(companion('voice.srt'));
    expect(await screen.findByText('Use the existing transcript')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Analyze for free' }));
    expect(await screen.findByRole('button', { name: /^Create variations/u })).toBeTruthy();
    expect(mocks.analyze).not.toHaveBeenCalled();
    expect(teamApi.startProcess).not.toHaveBeenCalled();
  });

  it('listens again when asked, and sends that transcription to the space', async () => {
    const user = await prepare(companion('voice.srt'));
    await user.click(await screen.findByText('Transcribe again'));
    await user.click(screen.getByRole('button', { name: 'Analyze for free' }));
    await waitFor(() => expect(teamApi.startProcess).toHaveBeenCalledTimes(1));
    expect(mocks.analyze).toHaveBeenCalledTimes(1);
  });

  it('goes on when the space would not take the transcription, and says so', async () => {
    mocks.agentRun.mockResolvedValue({ state: 'failed' });
    const user = await prepare(null);
    expect(screen.queryByText('Use the existing transcript')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Analyze for free' }));
    expect(await screen.findByText('The transcript could not be saved to the space.')).toBeTruthy();
    expect(mocks.analyze).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('status').textContent).toMatch(/0:04/u);
  });
});

describe('the plan’s job key', () => {
  const PLAN = { plan: { slots: [], wish: [] }, price: 3, reused: false, credits: null };

  async function readAndPlan() {
    vi.spyOn(teamApi, 'getTranscriptCompanion').mockResolvedValue(companion('voice.srt'));
    const user = userEvent.setup();
    render(<InsertsPage teamId={SPACE} />);
    await user.click(await screen.findByRole('button', { name: 'Choose a video' }));
    await user.click(screen.getByRole('button', { name: 'Add a folder' }));
    await user.click(screen.getByRole('button', { name: 'Take Clips' }));
    await user.click(await screen.findByRole('button', { name: 'Analyze for free' }));
    const pick = await screen.findByRole('button', { name: /^Create variations/u });
    await user.click(pick);
    return { user, pick };
  }
  const keys = () => mocks.plan.mock.calls.map(([call]) => (call as { jobKey: string }).jobKey);

  it('asks for consent on a new key when the server says the old one is spent', async () => {
    mocks.plan
      .mockRejectedValueOnce(new TeamApiError('KEY_REUSED', false))
      .mockResolvedValueOnce(PLAN);
    const { user, pick } = await readAndPlan();
    expect(await screen.findByText('Previous attempt closed. Confirm a new plan.')).toBeTruthy();
    expect(mocks.plan).toHaveBeenCalledTimes(1);
    await user.click(pick);
    await waitFor(() => expect(mocks.plan).toHaveBeenCalledTimes(2));
    const [first, second] = keys();
    expect(second).not.toBe(first);
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: /^Create variations/u })).toBeNull()
    );
  });

  it('keeps the key while the plan is still being made, and says so in its own words', async () => {
    mocks.plan.mockRejectedValue(new TeamApiError('IDEMPOTENCY_CONFLICT', true));
    const { user, pick } = await readAndPlan();
    expect(
      await screen.findByText('The plan is still being put together. Try again in a minute.')
    ).toBeTruthy();
    await user.click(pick);
    await waitFor(() => expect(mocks.plan).toHaveBeenCalledTimes(2));
    const [first, second] = keys();
    expect(second).toBe(first);
  });

  it('says the credits are back, and takes a new key, only when the server refunded them', async () => {
    mocks.plan.mockRejectedValueOnce(
      new TeamApiError('MODEL_UNAVAILABLE', true, { refunded: true })
    );
    const { user, pick } = await readAndPlan();
    expect(
      await screen.findByText(
        "The AI isn't answering right now. Your credits are back, try again in a minute."
      )
    ).toBeTruthy();
    mocks.plan.mockRejectedValueOnce(new TeamApiError('MODEL_UNAVAILABLE', true));
    await user.click(pick);
    expect(
      await screen.findByText("The AI isn't answering right now. Try again in a minute.")
    ).toBeTruthy();
    mocks.plan.mockRejectedValueOnce(new TeamApiError('MODEL_UNAVAILABLE', true));
    await user.click(pick);
    await waitFor(() => expect(mocks.plan).toHaveBeenCalledTimes(3));
    const [first, second, third] = keys();
    expect(second).not.toBe(first);
    // Nothing was said to be refunded: the key stays, so the server can still settle it.
    expect(third).toBe(second);
  });
});
