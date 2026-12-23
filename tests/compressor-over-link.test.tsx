// @vitest-environment jsdom

import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defaultImageEmbeddingSettings, type QueueState } from '@video-compressor/shared';
import { makeJob, optimalSettings } from './helpers.js';

/*
 * The compressor through a break in the link to Soty: a drop goes on from the file it stopped at,
 * and a change of the settings is sent once Soty is back, under whatever was changed meanwhile.
 */

const api = vi.hoisted(() => ({
  addLocalFiles: vi.fn(),
  agentUrl: 'http://127.0.0.1:43120',
  imageContentUrl: vi.fn(() => ''),
  markAgentInstallStarted: vi.fn(),
  request: vi.fn(),
  requestBody: vi.fn(),
  uploadFile: vi.fn(),
  uploadImage: vi.fn()
}));
const agent = vi.hoisted(() => ({
  state: null as unknown as QueueState,
  setState: vi.fn(),
  reconnect: vi.fn()
}));

vi.mock('../apps/web/src/api/client.js', () => api);
vi.mock('../apps/web/src/AgentContext.js', () => ({
  useAgent: () => ({
    connection: 'connected',
    connectedOnce: true,
    state: agent.state,
    setState: agent.setState,
    capabilities: [],
    reconnect: agent.reconnect
  })
}));
vi.mock('../apps/web/src/analytics/service.js', () => ({
  analytics: { setLocale: vi.fn(), track: vi.fn() }
}));

import CompressorPage from '../apps/web/src/App.js';
import { reportAgentLinked } from '../apps/web/src/api/agent-link.js';

const queueState = (jobs: QueueState['jobs']): QueueState => ({
  jobs,
  settings: { ...optimalSettings, imageEmbedding: defaultImageEmbeddingSettings() },
  tools: { ffmpeg: true, ffprobe: true },
  running: false,
  batch: null,
  warning: null
});
const lost = () => new Error('CONNECTION_FAILED');
const video = (name: string) => new File(['x'], name, { type: 'video/mp4' });
const drop = (...files: File[]) =>
  fireEvent.drop(document.querySelector('.drop-zone')!, {
    dataTransfer: { types: ['Files'], files }
  });
/** Lets what was refused settle, then says Soty is back. */
const linkBack = () =>
  act(async () => {
    await new Promise(resolve => setTimeout(resolve, 0));
    reportAgentLinked();
  });

beforeEach(() => {
  localStorage.setItem('language', 'en');
  agent.state = queueState([]);
  agent.setState.mockReset();
  agent.reconnect.mockReset();
  for (const mock of [api.request, api.requestBody, api.uploadFile]) mock.mockReset();
});
afterEach(() => {
  cleanup();
  localStorage.clear();
});

describe('a drop on the compressor', () => {
  it('waits for Soty and goes on from the file the break stopped it at', async () => {
    const one = makeJob('one', 'ready');
    const two = makeJob('two', 'ready');
    api.uploadFile
      .mockResolvedValueOnce({ state: queueState([one]), warnings: [] })
      .mockRejectedValueOnce(lost())
      .mockResolvedValueOnce({ state: queueState([one, two]), warnings: [] })
      .mockResolvedValueOnce({ state: queueState([one, two]), warnings: [] });
    render(<CompressorPage />);
    drop(video('one.mp4'), video('two.mp4'), video('three.mp4'));
    await waitFor(() => expect(api.uploadFile).toHaveBeenCalledTimes(2));
    await linkBack();
    await waitFor(() => expect(api.uploadFile).toHaveBeenCalledTimes(4));
    expect(api.uploadFile.mock.calls.map(([file]) => (file as File).name)).toEqual([
      'one.mp4',
      'two.mp4',
      'two.mp4',
      'three.mp4'
    ]);
    expect(agent.reconnect).not.toHaveBeenCalled();
  });

  it('ends at a refusal of Soty itself, as before', async () => {
    api.uploadFile.mockRejectedValue(new Error('UPDATE_PENDING'));
    render(<CompressorPage />);
    drop(video('one.mp4'), video('two.mp4'));
    await waitFor(() => expect(document.querySelector('.drop-zone.is-fail')).not.toBeNull());
    expect(api.uploadFile).toHaveBeenCalledTimes(1);
  });

  it('stops waiting when the page is left', async () => {
    api.uploadFile.mockRejectedValue(lost());
    const page = render(<CompressorPage />);
    drop(video('one.mp4'));
    await waitFor(() => expect(api.uploadFile).toHaveBeenCalledTimes(1));
    page.unmount();
    await linkBack();
    expect(api.uploadFile).toHaveBeenCalledTimes(1);
  });
});

describe('a change of the settings', () => {
  it('is sent when Soty is back, and the newer change of the same thing wins', async () => {
    api.requestBody.mockRejectedValueOnce(lost()).mockResolvedValue(queueState([]));
    render(<CompressorPage />);
    const strip = screen.getByRole('switch', { name: 'Remove metadata', hidden: true });
    const embed = screen.getByRole('switch', { name: 'Embed images into video', hidden: true });
    fireEvent.click(strip);
    await waitFor(() => expect(api.requestBody).toHaveBeenCalledTimes(1));
    const [, first] = api.requestBody.mock.calls[0]! as [string, { stripMetadata: boolean }];
    // Changed while Soty is away: nothing overtakes the change that waits.
    fireEvent.click(embed);
    expect(api.requestBody).toHaveBeenCalledTimes(1);
    await linkBack();
    await waitFor(() => expect(api.requestBody).toHaveBeenCalledTimes(2));
    expect(api.requestBody).toHaveBeenLastCalledWith('/api/settings', {
      stripMetadata: first.stripMetadata,
      imageEmbedding: { enabled: !agent.state.settings.imageEmbedding.enabled }
    });
  });
});
