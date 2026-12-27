// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { defaultLandingSettings } from '../packages/shared/src/types.js';
import type { LandingJob, LandingState } from '../packages/shared/src/types.js';

/** The optimizer's queue on the shared frame: one yellow button, honest rows. */

const request = vi.hoisted(() => vi.fn());
const requestBody = vi.hoisted(() => vi.fn());

vi.mock('../apps/web/src/api/client', () => ({
  request,
  requestBody,
  toolEventUrl: () => 'http://127.0.0.1:43140/api/landing/events',
  landingFolderBegin: vi.fn(),
  landingFolderFile: vi.fn(),
  landingFolderFinish: vi.fn(),
  uploadLandingZip: vi.fn(),
  landingPreviewPath: () => '/preview'
}));
vi.mock('../apps/web/src/api/useAgentEventStream', () => ({ useAgentEventStream: () => {} }));

import { AgentContextOverride } from '../apps/web/src/AgentContext';
import { agentContextStub } from './support/agent-stub.js';

const { default: LandingOptimizerPage } =
  await import('../apps/web/src/landing/LandingOptimizerPage');

function job(id: string, overrides: Partial<LandingJob> = {}): LandingJob {
  return {
    id,
    name: id,
    sourceKind: 'zip',
    status: 'ready',
    phase: 'ready',
    progress: 0,
    completedAssets: 0,
    totalAssets: 0,
    currentAssetId: null,
    settings: defaultLandingSettings(),
    assets: [],
    imagesOptimized: 0,
    videosOptimized: 0,
    filesSkipped: 0,
    filesFailed: 0,
    referencesUpdated: 0,
    originalMediaSize: 2_000_000,
    optimizedMediaSize: 500_000,
    savedBytes: 1_500_000,
    savedPercent: 75,
    outputPath: null,
    outputIsArchive: false,
    paused: false,
    repeatable: false,
    error: null,
    warnings: [],
    createdAt: 1,
    startedAt: null,
    finishedAt: null,
    ...overrides
  };
}
const done = (id: string, overrides: Partial<LandingJob> = {}) =>
  job(id, { status: 'completed', phase: 'completed', outputPath: `/tmp/${id}`, ...overrides });

function snapshot(jobs: LandingJob[], revision = 1): LandingState {
  return {
    revision,
    jobs,
    job: jobs.at(-1) ?? null,
    settings: defaultLandingSettings(),
    tools: { ffmpeg: true, ffprobe: true },
    running: jobs.some(one => one.status === 'processing')
  };
}

async function open(jobs: LandingJob[]) {
  request.mockImplementation(async () => snapshot(jobs));
  requestBody.mockImplementation(async () => snapshot(jobs, 2));
  const view = render(
    <AgentContextOverride value={agentContextStub()}>
      <LandingOptimizerPage />
    </AgentContextOverride>
  );
  await screen.findByRole('button', { name: 'Choose folders' });
  if (jobs.length) await screen.findByRole('heading', { name: jobs[0]!.name });
  return view;
}
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
const box = (name: string) => screen.getByRole('checkbox', { name: `Select ${name}` });

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem('language', 'en');
  request.mockReset();
  requestBody.mockReset();
});
afterEach(cleanup);

describe('the landing optimizer queue', () => {
  it('keeps both ways in on the empty page', async () => {
    await open([]);
    expect(screen.getByRole('button', { name: 'Choose files' })).toBeTruthy();
    press('Choose folders');
    await waitFor(() => expect(request).toHaveBeenCalledWith('/api/landing/select/folder', 'POST'));
  });

  it('starts every ready landing and drops the started rows from the selection', async () => {
    await open([job('one'), job('two')]);
    fireEvent.click(box('one'));
    press('Optimize selected (1)');
    await waitFor(() =>
      expect(requestBody).toHaveBeenCalledWith('/api/landing/start', { ids: ['one'] })
    );
    await waitFor(() => expect((box('one') as HTMLInputElement).checked).toBe(false));
    expect(screen.getByRole('button', { name: 'Optimize all (2)' })).toBeTruthy();
  });

  it('holds and stops a run', async () => {
    await open([job('one', { status: 'processing', phase: 'optimizing' }), job('two')]);
    expect(screen.getByRole('button', { name: 'Stop' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Optimize all/ })).toBeNull();
    press('Pause all');
    await waitFor(() =>
      expect(requestBody).toHaveBeenCalledWith('/api/landing/jobs/one/pause', { paused: true })
    );
  });

  it('retries a failed landing by preparing it again and starting the new one', async () => {
    const failed = job('one', {
      status: 'failed',
      phase: 'failed',
      errorCode: 'DISK_FULL',
      repeatable: true
    });
    const again = job('again', { name: 'one' });
    await open([failed]);
    request.mockImplementation(async (url: string) =>
      snapshot(url.endsWith('/repeat') ? [failed, again] : [again], 2)
    );
    press('Repeat (1)');
    await waitFor(() =>
      expect(requestBody).toHaveBeenCalledWith('/api/landing/start', { ids: ['again'] })
    );
    expect(request).toHaveBeenCalledWith('/api/landing/jobs/one', 'DELETE');
  });

  it('runs the rest when one cannot be prepared again, and keeps that one selected', async () => {
    const gone = done('gone', { repeatable: true });
    await open([gone, job('fresh')]);
    fireEvent.click(box('gone'));
    fireEvent.click(box('fresh'));
    request.mockRejectedValue(new Error('TRANSITION_NOT_ALLOWED'));
    press('Optimize selected (2)');
    await waitFor(() =>
      expect(requestBody).toHaveBeenCalledWith('/api/landing/start', { ids: ['fresh'] })
    );
    await waitFor(() => expect((box('fresh') as HTMLInputElement).checked).toBe(false));
    expect((box('gone') as HTMLInputElement).checked).toBe(true);
    expect(screen.queryByText(/TRANSITION_NOT_ALLOWED/)).toBeNull();
  });

  it('never starts a landing that was added while another was being repeated', async () => {
    const old = done('one', { repeatable: true });
    await open([old]);
    fireEvent.click(box('one'));
    request.mockImplementation(async () =>
      snapshot([old, job('stranger'), job('again', { name: 'one' })], 2)
    );
    press(/\(1\)$/);
    await waitFor(() =>
      expect(requestBody).toHaveBeenCalledWith('/api/landing/start', { ids: ['again'] })
    );
  });

  it('opens the folder of the latest result once nothing is left to do', async () => {
    await open([done('old', { finishedAt: 1 }), done('new', { finishedAt: 2 })]);
    press('Open folder');
    await waitFor(() =>
      expect(request).toHaveBeenCalledWith('/api/landing/jobs/new/output/reveal', 'POST')
    );
    expect(screen.getByText('saved 75%', { exact: false })).toBeTruthy();
  });

  it('offers to repeat only a landing that can be repeated', async () => {
    await open([done('one')]);
    expect(screen.queryByRole('button', { name: 'Run again' })).toBeNull();
    cleanup();
    await open([done('two', { repeatable: true })]);
    expect(screen.getByRole('button', { name: 'Run again' })).toBeTruthy();
  });

  it('says why a landing failed in words, never in the agent’s own', async () => {
    const failed = (id: string, extra: Partial<LandingJob>) =>
      job(id, { status: 'failed', phase: 'failed', ...extra });
    await open([
      failed('coded', { errorCode: 'DESTINATION_NOT_WRITABLE', error: 'EACCES: /x' }),
      failed('older', { error: 'DISK_FULL' }),
      failed('unknown', { error: 'ffmpeg exploded' })
    ]);
    expect(screen.getByText(/cannot write to the destination/)).toBeTruthy();
    expect(screen.getByText(/free space/i)).toBeTruthy();
    expect(screen.getByText('Something went wrong. Try again.')).toBeTruthy();
    expect(screen.queryByText(/EACCES|exploded/)).toBeNull();
  });
});
