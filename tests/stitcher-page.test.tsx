// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { StitchJob, StitchPlan, StitcherState } from '../packages/shared/src/stitcher.js';

/**
 * The promise the tool makes to the user: pick a video, pick a photo, press start.
 *
 * The list is the compressor's queue, so the two halves are asserted separately — choosing a
 * file adds a row and runs nothing, and starting runs the selection and nothing else.
 */

const inspectStitchSource = vi.hoisted(() => vi.fn());
const addStitchFiles = vi.hoisted(() => vi.fn());
const startStitchJobs = vi.hoisted(() => vi.fn());
const selectStitchSources = vi.hoisted(() => vi.fn());
const revealStitchOutput = vi.hoisted(() => vi.fn());
const removeStitch = vi.hoisted(() => vi.fn());
const cancelStitch = vi.hoisted(() => vi.fn());
const fetchStitcherState = vi.hoisted(() => vi.fn());
const resolveDroppedVideo = vi.hoisted(() => vi.fn());
const request = vi.hoisted(() => vi.fn());
const uploadScreenVideo = vi.hoisted(() => vi.fn());

vi.mock('../apps/web/src/stitcher/api', () => ({
  inspectStitchSource,
  addStitchFiles,
  startStitchJobs,
  selectStitchSources,
  resolveDroppedVideo,
  selectStitchFolder: vi.fn(),
  cancelStitch,
  fetchStitcherState,
  updateStitcherSettings: vi.fn(),
  revealStitchOutput,
  openStitchOutput: vi.fn(),
  repeatStitch: vi.fn(),
  removeStitch,
  clearFinishedStitches: vi.fn(),
  // The screens are the compressor's library, read through its own endpoints.
  fetchCompressorState: vi.fn(async () => ({
    settings: { imageEmbedding: EMBEDDING }
  })),
  updateCompressorSettings: vi.fn(),
  uploadScreenImage: vi.fn(),
  removeScreenImage: vi.fn(),
  uploadScreenVideo,
  removeScreenVideo: vi.fn()
}));
vi.mock('../apps/web/src/api/client', () => ({
  request,
  imageContentPath: (id: string) => `/api/images/${id}/content`,
  imageContentUrl: vi.fn(async () => null),
  toolEventUrl: () => 'http://127.0.0.1:43140/api/stitcher/events'
}));
// The tile thumbnails ask for a ticketed URL; the page under test is not about images.
vi.mock('../apps/web/src/api/useSubresourceUrl', () => ({ useSubresourceUrl: () => null }));
vi.mock('../apps/web/src/api/useAgentEventStream', () => ({ useAgentEventStream: () => {} }));

import { reportAgentLinked } from '../apps/web/src/api/agent-link';
import { AgentContextOverride } from '../apps/web/src/AgentContext';
import {
  StitcherContextOverride,
  type StitcherStore
} from '../apps/web/src/stitcher/StitcherContext';
import type { AgentCapability } from '../packages/shared/src/types.js';
import { agentContextStub } from './support/agent-stub.js';

const { Stitcher } = await import('../apps/web/src/stitcher/StitcherPage');

const PLAN: StitchPlan = {
  operation: 'restitch',
  bodyStartSeconds: 0.033333,
  bodyEndSeconds: 20.033333,
  headReencodeUntilSeconds: 8.333333,
  startScreen: { frames: 2, frameRate: 30, durationSeconds: 0.066667, aacFrames: 3 },
  endScreen: { frames: 45, frameRate: 1, durationSeconds: 45, aacFrames: 2109 },
  promisedDurationSeconds: 65.066667,
  promisedFrameCount: 647
};

const EMBEDDING = {
  enabled: true,
  startEnabled: true,
  endEnabled: true,
  startImages: [],
  endImages: [] as unknown[],
  disabledImageIds: [],
  replaceExisting: true,
  finalDurationMode: 'random-40-50',
  customFinalDurationSeconds: 45 * 60,
  startDurationMode: 'one-frame',
  customStartDurationMs: 100,
  fitMode: 'cover'
};

const IMAGES = [
  {
    id: 'end-photo',
    fileName: 'promo.png',
    width: 1080,
    height: 1080,
    size: 1024,
    mimeType: 'image/png' as const,
    extension: '.png' as const
  }
];

function stitcherStore(jobs: StitchJob[] = []): StitcherStore {
  const state: StitcherState = {
    settings: { destination: { kind: 'beside' }, outputSuffix: '' },
    jobs,
    busy: false
  };
  return {
    state,
    connected: true,
    refresh: vi.fn(),
    applyState: vi.fn(),
    updateSettings: vi.fn()
  };
}

function job(overrides: Partial<StitchJob>): StitchJob {
  return {
    id: 'job-1',
    sourcePath: '/Users/x/Movies/creative.mp4',
    sourceName: 'creative.mp4',
    plan: PLAN,
    detected: { startSeconds: 0.033333, endSeconds: 30, adjustedByUser: false },
    operation: 'stitch',
    destination: { kind: 'beside' },
    outputSuffix: '',
    status: 'done',
    stage: null,
    outputPath: '/Users/x/Movies/creative_stitched.mp4',
    elapsedMs: 1144,
    error: null,
    verification: null,
    createdAt: '2026-09-01T00:00:00.000Z',
    source: {
      sizeBytes: 7_356_009,
      durationSeconds: 50,
      width: 1080,
      height: 1080,
      frameRate: 30,
      codec: 'h264'
    },
    result: {
      sizeBytes: 8_780_000,
      durationSeconds: 2947,
      width: 1080,
      height: 1080,
      frameRate: 30,
      codec: 'h264'
    },
    ...overrides
  };
}

function page(store: StitcherStore, extra: AgentCapability[] = []) {
  return (
    <AgentContextOverride
      value={agentContextStub({ capabilities: ['native-file-picker', 'stitcher', ...extra] })}
    >
      <StitcherContextOverride value={store}>
        <Stitcher />
      </StitcherContextOverride>
    </AgentContextOverride>
  );
}

const renderPage = (store = stitcherStore(), extra: AgentCapability[] = []) =>
  render(page(store, extra));

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem('language', 'en');
  inspectStitchSource.mockReset();
  addStitchFiles.mockReset();
  startStitchJobs.mockReset();
  selectStitchSources.mockReset();
  resolveDroppedVideo.mockReset();
  request.mockReset();
  revealStitchOutput.mockReset().mockResolvedValue({ state: stitcherStore().state });
  cancelStitch.mockReset();
  fetchStitcherState.mockReset();
  removeStitch.mockReset().mockResolvedValue({ state: stitcherStore().state });
  EMBEDDING.endImages = IMAGES;
  selectStitchSources.mockResolvedValue({ paths: ['/Users/x/Movies/creative.mp4'] });
  inspectStitchSource.mockResolvedValue({
    profile: { path: '/Users/x/Movies/creative.mp4' },
    detected: { startSeconds: 0.033333, endSeconds: 30, adjustedByUser: false },
    plan: PLAN
  });
  addStitchFiles.mockResolvedValue({ state: stitcherStore().state, refused: [] });
  startStitchJobs.mockResolvedValue({ state: stitcherStore().state, failures: [] });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('a break in the link to Soty', () => {
  const linkBack = () =>
    act(async () => {
      await new Promise(resolve => setTimeout(resolve, 0));
      reportAgentLinked();
    });

  it('does not lose the rest of a drop', async () => {
    resolveDroppedVideo
      .mockRejectedValueOnce(new Error('CONNECTION_FAILED'))
      .mockImplementation(async (file: File) => [`/Movies/${file.name}`]);
    renderPage();
    const files = ['a.mp4', 'b.mp4'].map(name => new File(['x'], name, { type: 'video/mp4' }));
    fireEvent.drop(await screen.findByRole('button', { name: /Drag a video here/i }), {
      dataTransfer: { files, types: ['Files'], items: [] }
    });
    await waitFor(() => expect(resolveDroppedVideo).toHaveBeenCalledTimes(1));
    await linkBack();
    await waitFor(() =>
      expect(addStitchFiles).toHaveBeenCalledWith(['/Movies/a.mp4', '/Movies/b.mp4'])
    );
  });

  it('stops every row, though one of them had ended or could not be stopped', async () => {
    fetchStitcherState.mockResolvedValue({ state: stitcherStore().state });
    cancelStitch
      .mockRejectedValueOnce(new Error('STITCH_JOB_FINISHED'))
      .mockRejectedValueOnce(new Error('OPERATION_FAILED'))
      .mockResolvedValue({ state: stitcherStore().state });
    const row = (id: string) =>
      job({ id, sourceName: `${id}.mp4`, status: 'queued', outputPath: null, result: null });
    renderPage(stitcherStore([row('one'), row('two'), row('three')]));
    fireEvent.click(await screen.findByRole('button', { name: 'Stop' }));
    await waitFor(() => expect(cancelStitch).toHaveBeenCalledTimes(3));
    expect(cancelStitch.mock.calls.map(([id]) => id)).toEqual(['one', 'two', 'three']);
  });
});

describe('the first thing the page asks for', () => {
  it('offers to choose a video, and nothing else is required', async () => {
    renderPage();
    // The drop zone is the control, exactly as on the compressor.
    expect(await screen.findByRole('button', { name: /Drag a video here/i })).toBeTruthy();
  });

  it('adds the chosen video to the list instead of running it', async () => {
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: /Drag a video here/i }));
    await waitFor(() => expect(addStitchFiles).toHaveBeenCalled());
    expect(addStitchFiles.mock.calls[0]?.[0]).toEqual(['/Users/x/Movies/creative.mp4']);
    // Choosing a file starts nothing: the compressor's rule, and the reason rows can be
    // selected at all.
    expect(startStitchJobs).not.toHaveBeenCalled();
  });

  it('runs the selection, and names the operation on the button', async () => {
    const ready = job({ status: 'ready', outputPath: null, result: null, elapsedMs: null });
    renderPage(stitcherStore([ready]));
    fireEvent.click(await screen.findByRole('checkbox', { name: 'creative.mp4' }));
    fireEvent.click(screen.getByRole('button', { name: 'Re-stitch (1)' }));
    await waitFor(() => expect(startStitchJobs).toHaveBeenCalled());
    expect(startStitchJobs.mock.calls[0]).toEqual([['job-1'], 'restitch']);
  });

  it('hides image settings and names the row action when removing screens', async () => {
    const ready = job({ status: 'ready', outputPath: null, result: null, elapsedMs: null });
    renderPage(stitcherStore([ready]));
    // With files on the page the settings are folded to their summary.
    fireEvent.click(await screen.findByRole('button', { name: 'Stitching settings' }));
    expect(await screen.findByText('Frame fit')).toBeTruthy();

    fireEvent.click(screen.getByRole('radio', { name: 'Remove the stitching' }));

    expect(screen.queryByText('Frame fit')).toBeNull();
    const rowAction = screen
      .getAllByRole('button', { name: 'Remove the stitching' })
      .find(button => button.closest('.file-row-actions'));
    expect(rowAction).toBeTruthy();
    fireEvent.click(rowAction!);
    await waitFor(() => expect(startStitchJobs).toHaveBeenCalledWith(['job-1'], 'unstitch'));
  });

  it('starts everything that is ready while nothing is selected', async () => {
    const ready = { status: 'ready' as const, outputPath: null, result: null, elapsedMs: null };
    renderPage(stitcherStore([job(ready), job({ ...ready, id: 'job-2' }), job({ id: 'job-3' })]));
    fireEvent.click(await screen.findByRole('button', { name: 'Re-stitch (2)' }));
    await waitFor(() =>
      expect(startStitchJobs).toHaveBeenCalledWith(['job-1', 'job-2'], 'restitch')
    );
  });

  it('offers what failed again, and says the operation when it is another one', async () => {
    const failed = job({ status: 'failed', error: 'STITCH_JOIN_FAILED', outputPath: null });
    renderPage(stitcherStore([{ ...failed, operation: 'restitch' }]));
    expect(await screen.findByRole('button', { name: 'Repeat (1)' })).toBeTruthy();
    cleanup();
    renderPage(stitcherStore([{ ...failed, operation: 'unstitch' }]));
    expect(await screen.findByRole('button', { name: 'Re-stitch (1)' })).toBeTruthy();
  });

  it('ends on the folder of the latest result', async () => {
    renderPage(stitcherStore([job({}), job({ id: 'job-2' })]));
    fireEvent.click(await screen.findByRole('button', { name: 'Open folder' }));
    expect(revealStitchOutput).toHaveBeenCalledWith('job-2');
  });

  it('lets go of what it has started, so a finished selection ends on the folder', async () => {
    const ready = job({ status: 'ready', outputPath: null, result: null, elapsedMs: null });
    const store = stitcherStore([ready]);
    startStitchJobs.mockResolvedValue({ state: store.state, failures: [] });
    const view = renderPage(store);
    fireEvent.click(await screen.findByRole('checkbox', { name: 'creative.mp4' }));
    fireEvent.click(screen.getByRole('button', { name: 'Re-stitch (1)' }));
    await waitFor(() => expect(startStitchJobs).toHaveBeenCalledWith(['job-1'], 'restitch'));
    view.rerender(page(stitcherStore([job({})])));
    expect(await screen.findByRole('button', { name: 'Open folder' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Repeat (1)' })).toBeNull();
  });

  it('stops the waiting rows first and is quiet about one that has just ended', async () => {
    const going = job({ status: 'running', stage: 'joining', outputPath: null });
    const queued = job({ id: 'job-2', status: 'queued', outputPath: null });
    const store = stitcherStore([going, queued]);
    cancelStitch.mockImplementation(async (id: string) => {
      if (id === 'job-1') throw new Error('STITCH_JOB_FINISHED');
      return { state: store.state };
    });
    fetchStitcherState.mockResolvedValue({ state: store.state });
    renderPage(store);
    fireEvent.click(await screen.findByRole('button', { name: 'Stop' }));
    await waitFor(() => expect(fetchStitcherState).toHaveBeenCalled());
    expect(cancelStitch.mock.calls).toEqual([['job-2'], ['job-1']]);
    expect(document.querySelector('.stitch-note.is-error')).toBeNull();
  });

  it('says that a row which has started meanwhile was left', async () => {
    removeStitch.mockRejectedValue(new Error('STITCH_JOB_RUNNING'));
    renderPage(stitcherStore([job({})]));
    fireEvent.click(await screen.findByRole('checkbox', { name: 'creative.mp4' }));
    fireEvent.click(screen.getByRole('button', { name: 'Remove selected' }));
    expect(await screen.findByText('Active jobs were left in the list.')).toBeTruthy();
  });

  it('measures the run that is going, not the results that were there before', async () => {
    const going = job({ id: 'job-2', status: 'running', stage: 'joining', outputPath: null });
    const waiting = job({ id: 'job-3', status: 'queued', outputPath: null });
    const view = renderPage(stitcherStore([job({}), going, waiting]));
    const bar = () => screen.getByRole('progressbar', { name: 'Overall batch progress' });
    await screen.findByRole('button', { name: 'Stop' });
    // One file has no share of its own, so nothing is claimed until the first is over.
    expect(bar().getAttribute('aria-valuenow')).toBeNull();
    view.rerender(
      page(stitcherStore([job({}), job({ id: 'job-2' }), { ...waiting, status: 'running' }]))
    );
    expect(bar().getAttribute('aria-valuenow')).toBe('50');
  });

  it('lets a chosen file join a queue that is already going', async () => {
    const ready = job({ status: 'ready', outputPath: null, result: null, elapsedMs: null });
    const going = job({
      id: 'job-2',
      sourceName: 'other.mp4',
      status: 'running',
      stage: 'joining'
    });
    renderPage(stitcherStore([ready, going]));
    expect(await screen.findByRole('button', { name: 'Stop' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Re-stitch (1)' })).toBeNull();
    fireEvent.click(screen.getByRole('checkbox', { name: 'creative.mp4' }));
    expect(screen.getByRole('button', { name: 'Re-stitch (1)' })).toBeTruthy();
  });

  it('removes the selection', async () => {
    renderPage(stitcherStore([job({}), job({ id: 'job-2', sourceName: 'other.mp4' })]));
    fireEvent.click(await screen.findByRole('checkbox', { name: 'other.mp4' }));
    fireEvent.click(screen.getByRole('button', { name: 'Remove selected' }));
    await waitFor(() => expect(removeStitch.mock.calls).toEqual([['job-2']]));
  });
});

describe('the runs list', () => {
  it('says what a previous run found, and claims nothing before the first', async () => {
    const ready = { status: 'ready' as const, outputPath: null, result: null, elapsedMs: null };
    renderPage(stitcherStore([job(ready)]));
    expect(await screen.findByText('Photo screens found in this video')).toBeTruthy();
    expect(screen.getByText('Ready to start')).toBeTruthy();

    // A row that has only just been added has not been looked at — the search happens when
    // the run starts, so that dropping a file is instant.
    cleanup();
    renderPage(stitcherStore([job({ ...ready, detected: null })]));
    expect(await screen.findByText('Ready to start')).toBeTruthy();
    expect(screen.queryByText('Photo screens found in this video')).toBeNull();
    expect(screen.queryByText('No photo screens found')).toBeNull();
  });

  it('reports how long a finished run took', async () => {
    renderPage(stitcherStore([job({})]));
    expect(await screen.findByText('Done in 1.1s')).toBeTruthy();
  });

  it('turns a failure code into one sentence', async () => {
    renderPage(
      stitcherStore([
        job({ status: 'failed', error: 'STITCH_VERIFICATION_FAILED', outputPath: null })
      ])
    );
    expect(await screen.findByText(/did not match what was promised/i)).toBeTruthy();
  });

  it('calls a full disk a full disk', async () => {
    renderPage(
      stitcherStore([job({ status: 'failed', error: 'DISK_FULL', outputPath: null, result: null })])
    );
    expect(await screen.findByText(/not enough free space/i)).toBeTruthy();
  });

  it('tells a reader that the file has grown', async () => {
    renderPage(stitcherStore([job({})]));
    expect(await screen.findByText(/% larger than the original/)).toBeTruthy();
  });

  it('says why the planner refused, whichever spelling the agent sends', async () => {
    renderPage(
      stitcherStore([job({ status: 'failed', error: 'STITCH_PLAN_VIDEO-CODEC', outputPath: null })])
    );
    expect(await screen.findByText(/is not H\.264/i)).toBeTruthy();
  });

  it('says that a video end became an image', async () => {
    renderPage(stitcherStore([job({ tail: { kind: 'image', failures: ['VIDEO_UNAVAILABLE'] } })]));
    expect(await screen.findByText('The video failed — a picture is shown instead')).toBeTruthy();
  });

  it('says that an own video was replaced by a Soty one', async () => {
    renderPage(
      stitcherStore([
        job({ tail: { kind: 'video', source: 'global', failures: ['VIDEO_UNAVAILABLE'] } })
      ])
    );
    expect(
      await screen.findByText('Your video is no longer on the disk — a Soty video is used')
    ).toBeTruthy();
  });

  it('offers to stop a run that is still going, and nothing else', async () => {
    renderPage(stitcherStore([job({ status: 'running', stage: 'joining', outputPath: null })]));
    expect(await screen.findByText('Joining…')).toBeTruthy();
    // The compressor's rule: while a run is going, nothing competes with stopping it.
    expect(screen.getByRole('button', { name: /Cancel/i })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Show in folder/i })).toBeNull();
  });

  it('shows what the file was and what it became', async () => {
    renderPage(stitcherStore([job({})]));
    expect(await screen.findByText('Ready file')).toBeTruthy();
    // Both panels carry the same facts, so each label appears twice.
    expect(screen.getAllByText('Resolution')).toHaveLength(2);
    // Once per panel, plus the tile caption in the gallery.
    expect(screen.getAllByText('1080×1080').length).toBeGreaterThanOrEqual(2);
    expect(screen.getByRole('button', { name: /Show in folder/i })).toBeTruthy();
  });
});

describe('when the local app cannot open a file dialog', () => {
  it('says so instead of offering a button that does nothing', async () => {
    render(
      <AgentContextOverride value={agentContextStub({ capabilities: ['stitcher'] })}>
        <StitcherContextOverride value={stitcherStore()}>
          <Stitcher />
        </StitcherContextOverride>
      </AgentContextOverride>
    );
    expect(await screen.findByText(/needs the Soty app running/i)).toBeTruthy();
  });
});

describe('the final video and its length', () => {
  const ready = () => job({ status: 'ready', outputPath: null, result: null, elapsedMs: null });
  const withSettings = (patch: Partial<StitcherState['settings']>) => {
    const store = stitcherStore([ready()]);
    store.state!.settings = { ...store.state!.settings, ...patch };
    return store;
  };
  const openSettings = async () => {
    fireEvent.click(await screen.findByRole('button', { name: 'Stitching settings' }));
    await screen.findByText('Frame fit');
  };
  const start = async () => {
    fireEvent.click(screen.getByRole('checkbox', { name: 'creative.mp4' }));
    fireEvent.click(screen.getByRole('button', { name: 'Re-stitch (1)' }));
    await waitFor(() => expect(startStitchJobs).toHaveBeenCalled());
    return startStitchJobs.mock.calls[0];
  };

  it('says the end kind out loud, never borrowing the compressor’s', async () => {
    renderPage(stitcherStore([ready()]), ['stitcher-end-video-v1']);
    await screen.findByRole('button', { name: 'Stitching settings' });
    expect(await start()).toEqual([
      ['job-1'],
      'restitch',
      { endKind: 'image', finalDurationRangeSeconds: null }
    ]);
  });

  it('sends a video end and its range in seconds, and says both while folded', async () => {
    renderPage(withSettings({ endKind: 'video', finalDurationRangeSeconds: [40 * 60, 50 * 60] }), [
      'stitcher-end-video-v1'
    ]);
    expect(await screen.findByText('video · 40–50 minutes')).toBeTruthy();
    expect((await start())?.[2]).toEqual({
      endKind: 'video',
      finalDurationRangeSeconds: [2400, 3000]
    });
  });

  it('saves an exact length as a range of one minute', async () => {
    const store = withSettings({ finalDurationRangeSeconds: [40 * 60, 50 * 60] });
    renderPage(store, ['stitcher-end-video-v1']);
    await openSettings();
    fireEvent.click(screen.getByRole('button', { name: 'Exact' }));
    expect(store.updateSettings).toHaveBeenCalledWith({
      finalDurationRangeSeconds: [2700, 2700]
    });
  });

  it('turns to video when one is dropped on a picture end', async () => {
    uploadScreenVideo.mockResolvedValue({ settings: { imageEmbedding: EMBEDDING } });
    const store = stitcherStore([ready()]);
    renderPage(store, ['stitcher-end-video-v1']);
    await openSettings();
    const video = new File(['v'], 'tail.mp4', { type: 'video/mp4' });
    fireEvent.drop(screen.getByRole('region', { name: 'Final' }), {
      dataTransfer: { files: [video] }
    });
    await waitFor(() => expect(uploadScreenVideo).toHaveBeenCalledWith(video));
    expect(store.updateSettings).toHaveBeenCalledWith({ endKind: 'video' });
  });

  it('keeps the picture end when the dropped video is refused', async () => {
    uploadScreenVideo.mockRejectedValue(new Error('VIDEO_IMPORT_FAILED'));
    const store = stitcherStore([ready()]);
    renderPage(store, ['stitcher-end-video-v1']);
    await openSettings();
    fireEvent.drop(screen.getByRole('region', { name: 'Final' }), {
      dataTransfer: { files: [new File(['v'], 'tail.mp4', { type: 'video/mp4' })] }
    });
    expect(await screen.findByText('The video could not be added.')).toBeTruthy();
    expect(store.updateSettings).not.toHaveBeenCalled();
  });

  it('starts with what was just chosen while its save is still travelling', async () => {
    const store = withSettings({ finalDurationRangeSeconds: [40 * 60, 50 * 60] });
    vi.mocked(store.updateSettings).mockReturnValue(new Promise(() => undefined));
    renderPage(store, ['stitcher-end-video-v1']);
    await openSettings();
    fireEvent.click(screen.getByRole('button', { name: 'Exact' }));
    expect((await start())?.[2]).toMatchObject({ finalDurationRangeSeconds: [2700, 2700] });
  });

  it('takes a refused choice back and says so', async () => {
    const store = withSettings({ finalDurationRangeSeconds: [40 * 60, 50 * 60] });
    vi.mocked(store.updateSettings).mockRejectedValue(new Error('CONNECTION_FAILED'));
    renderPage(store, ['stitcher-end-video-v1']);
    await openSettings();
    fireEvent.click(screen.getByRole('button', { name: 'Exact' }));
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect((await start())?.[2]).toMatchObject({ finalDurationRangeSeconds: [2400, 3000] });
  });

  it('offers an older agent the picture and the compressor’s preset only', async () => {
    renderPage(withSettings({ endKind: 'video' }));
    expect(await screen.findByText('picture · 40–50 minutes')).toBeTruthy();
    await openSettings();
    expect(screen.queryByRole('radio', { name: 'Video' })).toBeNull();
    expect(await start()).toEqual([['job-1'], 'restitch']);
  });

  it('folds the pictures and length away when the stitching is removed', async () => {
    renderPage(stitcherStore([ready()]), ['stitcher-end-video-v1']);
    await openSettings();
    fireEvent.click(screen.getByRole('radio', { name: 'Remove the stitching' }));
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Final' })).toBeNull());
    expect(screen.queryByText('picture · 40–50 minutes')).toBeNull();
  });
});
