// @vitest-environment jsdom

import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  TranscriptionDocument,
  TranscriptionJob,
  TranscriptionModelInfo,
  TranscriptionState
} from '@video-compressor/shared';

const api = vi.hoisted(() => ({
  request: vi.fn(),
  transcriptionAddLocalFiles: vi.fn(),
  transcriptionCancel: vi.fn(),
  transcriptionCancelAll: vi.fn(),
  transcriptionClearFinished: vi.fn(),
  transcriptionDocument: vi.fn(),
  toolEventUrl: vi.fn(() => '/events'),
  transcriptionMediaCancel: vi.fn(),
  transcriptionMediaPrepare: vi.fn(),
  transcriptionMediaStatus: vi.fn(),
  transcriptionMediaUrl: vi.fn(() => '/media'),
  transcriptionModelCancel: vi.fn(),
  transcriptionModelDownload: vi.fn(),
  transcriptionRemove: vi.fn(),
  transcriptionRetry: vi.fn(),
  transcriptionReveal: vi.fn(),
  transcriptionSelect: vi.fn(),
  transcriptionSettings: vi.fn(),
  transcriptionStart: vi.fn(),
  transcriptionTranslate: vi.fn(),
  transcriptionTranslation: vi.fn(),
  transcriptionTranslatorCancel: vi.fn(),
  transcriptionTranslatorDownload: vi.fn(),
  transcriptionUpload: vi.fn()
}));

vi.mock('../apps/web/src/api/client.js', () => api);
/** Mutable, so a test can mount the page before the agent has answered and then connect. */
const agent = vi.hoisted(() => ({
  connection: 'connected' as 'checking' | 'connected' | 'disconnected',
  connectedOnce: true,
  reconnect: vi.fn(),
  capabilities: ['local-file-paths'],
  attempt: null as null | { id: string },
  reason: null as null | string
}));
vi.mock('../apps/web/src/AgentContext.js', () => ({
  useAgent: () => ({ ...agent }),
  useOptionalAgent: () => ({ ...agent })
}));
vi.mock('../apps/web/src/App.js', async () => {
  const ReactModule = await import('react');
  return {
    Header: () => ReactModule.createElement('header'),
    Onboarding: () => null
  };
});
vi.mock('../apps/web/src/analytics/service.js', () => ({
  analytics: {
    setLocale: vi.fn(),
    track: vi.fn()
  }
}));

import TranscriptionPage from '../apps/web/src/transcription/TranscriptionPage.js';
import { reportAgentLinked } from '../apps/web/src/api/agent-link.js';
import { forgetTranscriptDocuments } from '../apps/web/src/transcription/document-cache.js';

const installedModel: TranscriptionModelInfo = {
  present: true,
  downloading: false,
  progress: 100,
  sizeBytes: 1,
  downloadedBytes: 1,
  label: 'installed',
  error: null
};

function job(id: string, createdAt: number, status: TranscriptionJob['status']): TranscriptionJob {
  return {
    id,
    inputPath: '',
    fileName: `${id}.mp4`,
    sourceKind: 'local',
    sourceKey: null,
    durationSeconds: 1,
    status,
    progress: status === 'completed' ? 100 : null,
    requestedLanguage: 'uk',
    detectedLanguage: status === 'completed' ? 'uk' : null,
    text: null,
    characters: status === 'completed' ? 10 : null,
    error: null,
    errorDetails: null,
    batchId: null,
    createdAt,
    startedAt: status === 'completed' ? createdAt + 1 : null,
    finishedAt: status === 'completed' ? createdAt + 2 : null
  };
}

function transcript(
  jobId: string,
  text: string,
  _translated: string | null = null
): TranscriptionDocument {
  const segmentId = `${jobId}-segment`;
  return {
    jobId,
    sourceLanguage: 'uk',
    modelVersion: 'test',
    segments: [
      {
        id: segmentId,
        startMs: 0,
        endMs: 1,
        sourceText: text,
        words: []
      }
    ]
  };
}

const state: TranscriptionState = {
  jobs: [
    job('older', 1, 'completed'),
    job('newer', 2, 'completed'),
    job('waiting', 3, 'ready'),
    { ...job('silent', 4, 'completed'), characters: 0 }
  ],
  running: false,
  tools: { ffmpeg: true, whisper: true, model: true },
  model: installedModel,
  settings: { language: 'uk', quality: 'fast' }
};

class EventSourceStub {
  static latest: EventSourceStub | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor() {
    EventSourceStub.latest = this;
  }
  close() {}
  /** What the agent would push: one frame carrying the whole state. */
  push(next: TranscriptionState) {
    this.onmessage?.({
      data: JSON.stringify({ type: 'transcription:state', state: next })
    } as MessageEvent);
  }
}

beforeEach(() => {
  // Documents are remembered across renders of the page; a test starts with none.
  forgetTranscriptDocuments();
  localStorage.setItem('language', 'uk');
  vi.stubGlobal('EventSource', EventSourceStub);
  api.request.mockReset().mockResolvedValue(state);
  api.transcriptionStart.mockReset().mockResolvedValue(state);
  api.transcriptionCancelAll.mockReset().mockResolvedValue(state);
  api.transcriptionDocument
    .mockReset()
    .mockImplementation((id: string) =>
      Promise.resolve(
        id === 'newer'
          ? transcript(id, 'Новіший текст.', 'Newer text.')
          : transcript(id, 'Старіший текст.')
      )
    );
  api.transcriptionSettings.mockReset().mockResolvedValue(state);
  api.transcriptionTranslate.mockReset().mockResolvedValue({
    targetLanguage: 'en',
    modelVersion: 'test',
    status: 'queued',
    totalSegments: 1,
    completedSegments: 0,
    segments: [],
    error: null
  });
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText: vi.fn().mockResolvedValue(undefined) }
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
});

/** The queue bar above the list; rows carry buttons with the same words. */
const bar = () => within(document.querySelector<HTMLElement>('.batch-toolbar')!);
const yellow = () => document.querySelector<HTMLElement>('.batch-toolbar .batch-primary');
const NEWER_AND_OLDER =
  'Транскрипція 1: newer.mp4\n' +
  'Новіший текст.\n\n' +
  'Транскрипція 2: older.mp4\n' +
  'Старіший текст.';

async function shown(jobs: TranscriptionJob[]) {
  api.request.mockResolvedValue({ ...state, jobs });
  render(<TranscriptionPage />);
  await screen.findByRole('checkbox', { name: 'Вибрати все' });
}

describe('a drop on the transcription page', () => {
  const file = (name: string) => new File(['x'], name, { type: 'video/mp4', lastModified: 7 });
  const added = (name: string) => ({
    ...job(name, 9, 'ready'),
    fileName: name,
    sourceKey: `${name}:1:7`
  });
  const dropTwo = async () => {
    render(<TranscriptionPage />);
    const zone = () => document.querySelector('.drop-zone')!;
    await waitFor(() => expect(zone().getAttribute('aria-disabled')).toBe('false'));
    fireEvent.drop(zone(), {
      dataTransfer: { files: [file('one.mp4'), file('two.mp4')], types: ['Files'], items: [] }
    });
    await waitFor(() => expect(api.transcriptionUpload).toHaveBeenCalledTimes(1));
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 0));
      reportAgentLinked();
    });
  };
  const sent = () => api.transcriptionUpload.mock.calls.map(([dropped]) => (dropped as File).name);

  beforeEach(() => {
    api.transcriptionUpload
      .mockReset()
      .mockRejectedValueOnce(new Error('CONNECTION_FAILED'))
      .mockResolvedValue({ state, warnings: [] });
  });

  it('sends the file the link broke at again, then the rest', async () => {
    await dropTwo();
    await waitFor(() => expect(sent()).toEqual(['one.mp4', 'one.mp4', 'two.mp4']));
  });

  it('does not send again a file that had arrived before the link broke', async () => {
    api.request
      .mockReset()
      .mockResolvedValueOnce(state)
      .mockResolvedValue({ ...state, jobs: [...state.jobs, added('one.mp4')] });
    await dropTwo();
    await waitFor(() => expect(sent()).toEqual(['one.mp4', 'two.mp4']));
  });
});

describe('transcription page batch copy', () => {
  it('copies only finished original transcripts from the toolbar', async () => {
    render(<TranscriptionPage />);

    await screen.findByRole('checkbox', { name: 'Вибрати все' });
    expect(screen.getByText(/вашому комп’ютері/)).toBeTruthy();
    fireEvent.click(bar().getByRole('button', { name: 'Скопіювати всі (2)' }));

    await waitFor(() =>
      expect(navigator.clipboard.writeText).toHaveBeenCalledWith(NEWER_AND_OLDER)
    );
    expect(api.transcriptionDocument).toHaveBeenCalledTimes(2);
    expect(api.transcriptionDocument).not.toHaveBeenCalledWith('waiting');
    expect(api.transcriptionDocument).not.toHaveBeenCalledWith('silent');
  });

  it('copies the picked transcripts only', async () => {
    render(<TranscriptionPage />);

    fireEvent.click(await screen.findByRole('checkbox', { name: 'Вибрати newer.mp4' }));
    fireEvent.click(bar().getByRole('button', { name: 'Скопіювати вибрані (1)' }));

    await waitFor(() =>
      expect(navigator.clipboard.writeText).toHaveBeenCalledWith(
        'Транскрипція 1: newer.mp4\nНовіший текст.'
      )
    );
    expect(api.transcriptionDocument).toHaveBeenCalledTimes(1);
  });

  it('offers no batch copy when the only transcript is empty', async () => {
    await shown([{ ...job('silent', 1, 'completed'), characters: 0 }]);
    expect(bar().queryByRole('button', { name: /Скопіювати|Експортувати/ })).toBeNull();
    expect(yellow()).toBeNull();
  });
});

describe('the one yellow button', () => {
  it('starts what has not been started, and nothing else', async () => {
    render(<TranscriptionPage />);
    await screen.findByRole('checkbox', { name: 'Вибрати все' });

    expect(yellow()!.textContent).toBe('Транскрибувати (1)');
    fireEvent.click(yellow()!);
    await waitFor(() => expect(api.transcriptionStart).toHaveBeenCalledWith(['waiting']));
  });

  it('transcribes the picked files, finished ones included, and lets go of them', async () => {
    render(<TranscriptionPage />);

    const box = await screen.findByRole('checkbox', { name: 'Вибрати newer.mp4' });
    fireEvent.click(box);
    fireEvent.click(bar().getByRole('button', { name: 'Транскрибувати (1)' }));

    await waitFor(() => expect(api.transcriptionStart).toHaveBeenCalledWith(['newer']));
    await waitFor(() => expect((box as HTMLInputElement).checked).toBe(false));
  });

  it('keeps the choice when the start is refused', async () => {
    api.transcriptionStart.mockRejectedValue(new Error('TRANSCRIBE_FAILED'));
    render(<TranscriptionPage />);

    const box = await screen.findByRole('checkbox', { name: 'Вибрати newer.mp4' });
    fireEvent.click(box);
    fireEvent.click(bar().getByRole('button', { name: 'Транскрибувати (1)' }));

    await waitFor(() => expect(api.transcriptionStart).toHaveBeenCalled());
    expect((box as HTMLInputElement).checked).toBe(true);
  });

  it('retries the failed ones, with the finished text still to copy', async () => {
    await shown([job('newer', 2, 'completed'), job('broken', 1, 'failed')]);

    expect(yellow()!.textContent).toBe('Повторити (1)');
    expect(bar().getByRole('button', { name: 'Скопіювати всі (1)' })).toBeTruthy();
    fireEvent.click(yellow()!);
    await waitFor(() => expect(api.transcriptionStart).toHaveBeenCalledWith(['broken']));
  });

  it('copies everything once all is done, with the export beside it', async () => {
    await shown([job('older', 1, 'completed'), job('newer', 2, 'completed')]);

    expect(yellow()!.textContent).toBe('Скопіювати всі (2)');
    expect(bar().getByRole('button', { name: 'Експортувати' })).toBeTruthy();
    expect(bar().queryByRole('button', { name: 'Зупинити' })).toBeNull();
  });

  it('pauses and stops while something runs, and finished text stays within reach', async () => {
    await shown([
      job('newer', 2, 'completed'),
      job('running', 6, 'processing'),
      job('waiting', 7, 'queued')
    ]);

    expect(yellow()!.textContent).toBe('Пауза');
    expect(bar().getByRole('button', { name: 'Скопіювати всі (1)' })).toBeTruthy();
    fireEvent.click(bar().getByRole('button', { name: 'Зупинити' }));
    await waitFor(() => expect(api.transcriptionCancelAll).toHaveBeenCalled());
  });

  it('transcribes a finished file again from its row', async () => {
    render(<TranscriptionPage />);

    const rows = await screen.findAllByRole('article');
    fireEvent.click(within(rows[0]).getByRole('button', { name: 'Транскрибувати знову' }));

    await waitFor(() => expect(api.transcriptionStart).toHaveBeenCalledWith(['silent']));
  });
});

describe('exporting the queue', () => {
  it('saves every finished transcript into one text file', async () => {
    const saved: Array<{ name: string; blob: Blob }> = [];
    let blob: Blob | null = null;
    URL.createObjectURL = vi.fn((value: Blob | MediaSource) => {
      blob = value as Blob;
      return 'blob:batch';
    });
    URL.revokeObjectURL = vi.fn();
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement
    ) {
      saved.push({ name: this.download, blob: blob! });
    });
    try {
      await shown([job('older', 1, 'completed'), job('newer', 2, 'completed')]);
      fireEvent.click(bar().getByRole('button', { name: 'Експортувати' }));
      await waitFor(() => expect(saved).toHaveLength(1));
      expect(saved[0]!.name).toBe('Транскрипції.txt');
      const text = await new Promise<string>(resolve => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.readAsText(saved[0]!.blob);
      });
      expect(text).toBe(NEWER_AND_OLDER);
    } finally {
      click.mockRestore();
    }
  });
});

describe('live updates', () => {
  it('applies newer frames, drops stale ones, and accepts a restarted agent', async () => {
    api.request.mockResolvedValue({ ...state, revision: 10, instance: 'run-one' });
    render(<TranscriptionPage />);
    await screen.findByText('older.mp4');
    const stream = EventSourceStub.latest!;

    // A frame from the same run with a higher revision is shown.
    await act(async () => {
      stream.push({
        ...state,
        revision: 11,
        instance: 'run-one',
        jobs: [job('fresh', 9, 'ready')]
      });
    });
    expect(await screen.findByText('fresh.mp4')).toBeTruthy();
    expect(screen.queryByText('older.mp4')).toBeNull();

    // An older frame from the same run — a request that raced the stream — is not.
    await act(async () => {
      stream.push({ ...state, revision: 5, instance: 'run-one', jobs: [job('stale', 1, 'ready')] });
    });
    expect(screen.queryByText('stale.mp4')).toBeNull();

    // The agent restarted: its numbers start over, and the first frame of the new run wins
    // whatever its number says. This used to freeze the page on the old run's last state.
    await act(async () => {
      stream.push({
        ...state,
        revision: 1,
        instance: 'run-two',
        jobs: [job('after-restart', 2, 'ready')]
      });
    });
    expect(await screen.findByText('after-restart.mp4')).toBeTruthy();
  });
});

describe('mounting before the agent answers', () => {
  it('renders the checking state, then the page, without a hooks mismatch', async () => {
    agent.connection = 'checking';
    agent.connectedOnce = false;
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const view = render(<TranscriptionPage />);
      expect(screen.queryByRole('checkbox', { name: 'Вибрати все' })).toBeNull();
      agent.connection = 'connected';
      agent.connectedOnce = true;
      view.rerender(<TranscriptionPage />);
      await screen.findByRole('checkbox', { name: 'Вибрати все' });
      // "Rendered more hooks than during the previous render" arrives through console.error.
      expect(errors.mock.calls.map(call => String(call[0]))).not.toContainEqual(
        expect.stringContaining('hooks')
      );
      view.unmount();
    } finally {
      errors.mockRestore();
      agent.connection = 'connected';
      agent.connectedOnce = true;
    }
  });
});

describe('losing and recovering the link (032)', () => {
  it('says the link is gone with a way back, then re-reads the state and re-enables input', async () => {
    const view = render(<TranscriptionPage />);
    await screen.findByRole('checkbox', { name: 'Вибрати все' });
    expect(api.request).toHaveBeenCalledTimes(1);
    const zone = () =>
      screen.getByRole('button', { name: 'Перетягніть аудіо чи відео сюди або виберіть файли' });
    expect(zone().getAttribute('aria-disabled')).toBe('false');

    agent.connection = 'disconnected';
    view.rerender(<TranscriptionPage />);
    expect(screen.getByText('Підключіть Soty')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Перепідключити' })).toBeTruthy();
    expect(zone().getAttribute('aria-disabled')).toBe('true');

    agent.connection = 'connected';
    view.rerender(<TranscriptionPage />);
    await waitFor(() => expect(api.request).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(zone().getAttribute('aria-disabled')).toBe('false'));
    expect(screen.queryByText('Підключіть Soty')).toBeNull();
  });

  it('says so when the state cannot be read, instead of silently disabling the page', async () => {
    vi.useFakeTimers();
    try {
      api.request.mockRejectedValue(new Error('CONNECTION_FAILED'));
      render(<TranscriptionPage />);
      // The first read and three quick retries, two seconds apart: nothing is
      // said until the last of them has failed.
      for (let attempt = 0; attempt < 3; attempt += 1) {
        await act(async () => {
          await Promise.resolve();
          await Promise.resolve();
        });
        expect(screen.queryByText('Стан інструмента не прочитано')).toBeNull();
        await act(async () => {
          vi.advanceTimersByTime(2_000);
        });
      }
      await act(async () => {
        await Promise.resolve();
      });
      expect(api.request).toHaveBeenCalledTimes(4);
      expect(screen.getByText('Стан інструмента не прочитано')).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Перепідключити' })).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });
});
