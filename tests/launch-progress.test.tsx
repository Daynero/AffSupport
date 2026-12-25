// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import {
  LAUNCH_RECOVERY_PATIENCE_MS,
  LAUNCH_SILENCE_MS,
  LaunchGenerationProgress
} from '../apps/web/src/team/launches/LaunchGenerationProgress';
import { LAUNCH_STATUS_POLL_MS } from '../apps/web/src/team/launches/useLaunchProgressWatch';
import type { LaunchGeneration } from '../packages/shared/src/team/launches';
import { rememberSpaceBackend } from '../apps/web/src/api/space-storage';
import { teamPoolApi } from '../apps/web/src/api/team-pool';
import { clearTeamPoolReads } from '../apps/web/src/team/pool/useTeamPool';
import { POOL_SPACE } from './fixtures/team-pool';
import { calmShare, shareView } from './fixtures/team-share';
const child = vi.hoisted(() => ({
  operation: null as { progress: number; state: string } | null,
  localState: null as string | null,
  localErrorCode: null as string | null,
  streamDisconnected: false,
  localProgress: null as { stage: string; progress: number } | null
}));
const workspace = vi.hoisted(() => ({
  realtimeState: 'connected',
  realtimeConnectionState: 'connected'
}));
vi.mock('../apps/web/src/team/TeamContext', () => ({ useOptionalTeam: () => workspace }));
vi.mock('../apps/web/src/team/processing/useTeamOperation', () => ({
  useTeamOperation: () => child
}));
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  child.operation = null;
  child.localProgress = null;
  child.localState = null;
  child.localErrorCode = null;
  child.streamDisconnected = false;
  workspace.realtimeState = 'connected';
  workspace.realtimeConnectionState = 'connected';
  sessionStorage.clear();
  localStorage.clear();
  vi.useRealTimers();
});
const generation = {
  id: 'generation',
  state: 'running',
  stage: 'catalog_creating',
  progress: null
} as LaunchGeneration;
it('keeps video progress independent when a deferred blank catalog has already finished', () => {
  const cancel = vi.fn();
  render(
    <LaunchGenerationProgress
      generation={{
        ...generation,
        state: 'succeeded',
        stage: 'result_committed',
        videoGeneration: {
          setId: '47000000-0000-4000-8000-000000000001',
          requestedCount: 5,
          registeredCount: 2,
          state: 'preparing'
        }
      }}
      onCancel={cancel}
      restitchEnabled={false}
      disabled={false}
    />
  );
  expect(screen.getByText('Videos ready: 2 of 5')).toBeTruthy();
  const video = screen.getAllByRole('listitem').find(item => item.textContent === 'Video')!;
  expect(video.dataset.state).toBe('active');
  const result = screen
    .getAllByRole('listitem')
    .find(item => item.textContent?.startsWith('Result'))!;
  expect(result.dataset.state).toBe('complete');
  fireEvent.click(screen.getByRole('button', { name: 'Cancel video generation' }));
  expect(cancel).toHaveBeenCalledOnce();
});
it('says what to do when nothing makes an R2 Launch’s variations (057 T119)', () => {
  const props = {
    generation: {
      ...generation,
      state: 'accepted',
      stage: 'restitch_preparing',
      videoGeneration: {
        setId: '47000000-0000-4000-8000-000000000001',
        requestedCount: 4,
        registeredCount: 0,
        state: 'preparing' as const,
        waitReason: 'AGENT_REQUIRED'
      }
    } as LaunchGeneration,
    teamId: 'r2-team',
    onCancel: vi.fn(),
    restitchEnabled: true,
    disabled: false
  };
  Object.assign(workspace, { teams: [] });
  const view = render(<LaunchGenerationProgress {...props} space />);
  expect(
    screen.getByText(
      'Waiting for Soty to be opened on a computer. The variations are made by themselves.'
    )
  ).toBeTruthy();
  // A Drive Launch's progress says nothing new.
  view.rerender(<LaunchGenerationProgress {...props} />);
  expect(screen.queryByText(/Waiting for Soty to be opened/u)).toBeNull();
  delete (workspace as Record<string, unknown>).teams;
});
it('keeps catalog progress steady through cache invalidation and quiet through a channel drop', () => {
  vi.useFakeTimers();
  const props = {
    generation: {
      ...generation,
      progress: { completed: 2, total: 4, unit: 'items', source: 'worker' }
    },
    onCancel: vi.fn(),
    disabled: false
  };
  const view = render(<LaunchGenerationProgress {...props} />);
  const catalog = screen.getAllByRole('listitem').find(item => item.textContent === 'Catalog')!;
  const fill = () => catalog.querySelector('.is-measured')?.getAttribute('style');
  const confirmed = fill();
  for (let update = 0; update < 6; update++) {
    workspace.realtimeState = update % 2 ? 'connected' : 'reconnecting';
    view.rerender(<LaunchGenerationProgress {...props} />);
    expect(catalog.dataset.state).toBe('active');
    expect(fill()).toBe(confirmed);
    expect(screen.getByRole('progressbar')).toBeTruthy();
    expect(screen.queryByText(/has not answered/u)).toBeNull();
  }
  workspace.realtimeConnectionState = 'reconnecting';
  view.rerender(<LaunchGenerationProgress {...props} />);
  // A dropped channel says nothing: the run goes on, and so does its progress.
  act(() => {
    vi.advanceTimersByTime(60_000);
  });
  expect(screen.getByRole('progressbar')).toBeTruthy();
  expect(screen.queryByText(/has not answered|connection to the server dropped/u)).toBeNull();
  expect(catalog.dataset.state).toBe('active');
  // Only minutes with no word at all say what happened, with the time it began.
  act(() => {
    vi.advanceTimersByTime(LAUNCH_SILENCE_MS);
  });
  expect(screen.queryByRole('progressbar')).toBeNull();
  expect(screen.getByText(/The server has not answered since \d\d:\d\d/u)).toBeTruthy();
  expect(screen.queryByText(/may still be running/u)).toBeNull();
  expect(catalog.dataset.state).toBe('attention');
  expect(fill()).toBe(confirmed);
  workspace.realtimeConnectionState = 'connected';
  view.rerender(<LaunchGenerationProgress {...props} />);
  expect(screen.queryByText(/has not answered/u)).toBeNull();
  expect(fill()).toBe(confirmed);
  view.rerender(
    <LaunchGenerationProgress
      {...props}
      generation={{ ...props.generation, state: 'failed', errorCode: 'DRIVE_UNAVAILABLE' }}
    />
  );
  expect(catalog.dataset.state).toBe('attention');
  expect(screen.getByRole('alert').textContent).toContain('Generation stopped');
});

it('says the computer does not answer when the server stopped an R2 launch for its silence', () => {
  const stopped = { ...generation, state: 'interrupted', errorCode: 'AGENT_REQUIRED' };
  const retry = <button type="button">Retry</button>;
  const view = render(
    <LaunchGenerationProgress
      generation={stopped as LaunchGeneration}
      onCancel={vi.fn()}
      disabled={false}
      method="catalog"
      space
      retryActions={retry}
    />
  );
  expect(screen.getByRole('alert').textContent).toContain('Generation stopped');
  expect(screen.getByRole('alert').textContent).toContain(
    'Failed — your computer is not answering.'
  );
  expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
  // Elsewhere the code keeps its own sentence.
  view.rerender(
    <LaunchGenerationProgress
      generation={stopped as LaunchGeneration}
      onCancel={vi.fn()}
      disabled={false}
      method="catalog"
      retryActions={retry}
    />
  );
  expect(screen.getByRole('alert').textContent).not.toContain('your computer is not answering');
});

it('retains measured fill through missing or older samples and resets it for another attempt', () => {
  const props = { onCancel: vi.fn(), disabled: false };
  const measured = {
    ...generation,
    progress: { completed: 3, total: 4, unit: 'items', source: 'worker' }
  };
  const view = render(<LaunchGenerationProgress {...props} generation={measured} />);
  const catalog = screen.getAllByRole('listitem').find(item => item.textContent === 'Catalog')!;
  const fill = () => catalog.querySelector('.is-measured')?.getAttribute('style');
  const confirmed = fill();
  view.rerender(
    <LaunchGenerationProgress {...props} generation={{ ...measured, progress: null }} />
  );
  expect(fill()).toBe(confirmed);
  const restarted = { ...measured, progress: { ...measured.progress, completed: 1 } };
  view.rerender(<LaunchGenerationProgress {...props} generation={restarted} />);
  expect(fill()).toBe(confirmed);
  view.rerender(
    <LaunchGenerationProgress
      {...props}
      generation={{
        ...restarted,
        steps: [
          {
            id: 'retry',
            stage: 'catalog_creating',
            state: 'running',
            attemptNo: 2,
            errorCode: null
          }
        ]
      }}
    />
  );
  expect(fill()).toContain('0.0625');
});
it('shows indeterminate progress without inventing a percentage', () => {
  const cancel = vi.fn();
  const retry = vi.fn();
  render(
    <LaunchGenerationProgress
      generation={generation}
      onCancel={cancel}
      disabled={false}
      retryActions={<button onClick={retry}>Repeat</button>}
    />
  );
  expect(screen.getByRole('progressbar').hasAttribute('aria-valuenow')).toBe(false);
  expect(screen.queryByText(/\d+%/u)).toBeNull();
  const cancelButton = screen.getByRole('button', { name: 'Cancel' });
  expect(screen.queryByRole('button', { name: 'Repeat' })).toBeNull();
  expect(retry).not.toHaveBeenCalled();
  expect(cancel).not.toHaveBeenCalled();
  fireEvent.click(cancelButton);
  expect(cancel).toHaveBeenCalledTimes(1);
});
it('does not repeat the generic preparing status while a request is unresolved', () => {
  render(<LaunchGenerationProgress generation={null} onCancel={vi.fn()} disabled={false} />);
  expect(screen.getAllByText('Checking values')).toHaveLength(1);
  expect(screen.queryByText('Preparing launch…')).toBeNull();
});
it('explains invalid re-stitch settings and stops presenting the operation as active work', () => {
  render(
    <LaunchGenerationProgress
      generation={{
        ...generation,
        state: 'waiting_dependency',
        stage: 'restitch_preparing',
        errorCode: 'RESTITCH_INVALID'
      }}
      onCancel={vi.fn()}
      disabled={false}
    />
  );
  expect(screen.getByRole('alert').textContent).toContain(
    'Re-stitching is off: both the start and the end of the video are turned off'
  );
  expect(screen.queryByRole('progressbar')).toBeNull();
});
it('keeps a stage indeterminate when its measured total is unavailable', () => {
  render(
    <LaunchGenerationProgress
      generation={{
        ...generation,
        progress: { completed: 0, total: 0, unit: 'files', source: 'provider' }
      }}
      onCancel={vi.fn()}
      disabled={false}
    />
  );
  expect(screen.getByRole('progressbar').hasAttribute('aria-valuenow')).toBe(false);
  expect(screen.queryByText(/NaN|Infinity|0 \/ 0/u)).toBeNull();
});
it('hides stale measured work and prevents repeated cancellation', () => {
  const cancel = vi.fn();
  render(
    <LaunchGenerationProgress
      generation={{
        ...generation,
        state: 'cancel_requested',
        progress: { completed: 2, total: 5, unit: 'files', source: 'provider' }
      }}
      onCancel={cancel}
      disabled={false}
    />
  );
  expect(screen.queryByRole('progressbar')).toBeNull();
  expect(screen.queryByRole('button')).toBeNull();
  expect(cancel).not.toHaveBeenCalled();
});

it('keeps cancellation available after failure without showing work as still running', () => {
  const cancel = vi.fn();
  render(
    <LaunchGenerationProgress
      generation={{
        ...generation,
        state: 'failed',
        stage: 'restitch_processing',
        errorCode: 'SOURCE_CHANGED'
      }}
      onCancel={cancel}
      disabled={false}
    />
  );
  expect(screen.queryByRole('progressbar')).toBeNull();
  const cancelButton = screen.getByRole('button', { name: 'Cancel' });
  fireEvent.click(cancelButton);
  expect(cancel).toHaveBeenCalledTimes(1);
});

it('tells a launch stopped on a changed source to start again, not to reopen a file', () => {
  // Incident 2026-11-26: the catalog video of a launch is frozen with its re-stitch pictures;
  // when one of them really changes the generation stops with SOURCE_CHANGED.
  render(
    <LaunchGenerationProgress
      method="catalog"
      generation={{
        ...generation,
        state: 'interrupted',
        stage: 'catalog_planning',
        errorCode: 'SOURCE_CHANGED'
      }}
      onCancel={vi.fn()}
      disabled={false}
    />
  );
  const alert = screen.getByRole('alert').textContent ?? '';
  expect(alert).toContain('Generation stopped');
  expect(alert).toContain(
    'The video or the re-stitch pictures changed while the launch was running. Start the generation again.'
  );
  expect(alert).not.toContain('Reopen it');
  expect(alert).not.toContain('unexpected');
});
it('names unresolved cancellation without claiming that cleanup already finished', () => {
  render(
    <LaunchGenerationProgress
      generation={{
        ...generation,
        state: 'canceled_with_cleanup_pending',
        stage: 'cleanup',
        errorCode: 'LAUNCH_RESULT_UNCERTAIN'
      }}
      onCancel={vi.fn()}
      disabled={false}
    />
  );
  expect(screen.getByText(/waiting for safe cleanup/u)).toBeTruthy();
  expect(screen.queryByRole('button')).toBeNull();
  expect(screen.queryByRole('progressbar')).toBeNull();
});

it('lists only authoritative stages from the current attempt without inventing restitch work', () => {
  render(
    <LaunchGenerationProgress
      generation={{
        ...generation,
        stepsTruncated: true,
        steps: [
          {
            id: 'older',
            stage: 'restitch_processing',
            state: 'failed',
            attemptNo: 1,
            errorCode: 'PROCESS_FAILED'
          },
          {
            id: 'plan',
            stage: 'catalog_planning',
            state: 'succeeded',
            attemptNo: 2,
            errorCode: null
          },
          {
            id: 'create',
            stage: 'catalog_creating',
            state: 'running',
            attemptNo: 2,
            errorCode: null
          }
        ]
      }}
      onCancel={vi.fn()}
      disabled={false}
    />
  );
  const steps = screen.getByRole('list', { name: 'Generation steps' });
  expect(steps.textContent).toContain('Catalog');
  expect(screen.getByRole('progressbar').getAttribute('aria-valuetext')).toContain(
    'Creating catalog'
  );
  expect(steps.textContent).not.toContain('Re-stitching video');
  expect(steps.querySelectorAll('li')).toHaveLength(3);
  expect(screen.getByText('Earlier steps are not shown.')).toBeTruthy();
  expect(screen.getByRole('progressbar').hasAttribute('aria-valuenow')).toBe(false);
});

it('shows the observed native child progress during re-stitching instead of another generic spinner', () => {
  child.localProgress = { stage: 'processing', progress: 63 };
  render(
    <LaunchGenerationProgress
      generation={{
        ...generation,
        state: 'waiting_dependency',
        stage: 'restitch_processing',
        restitchOperationId: 'child'
      }}
      onCancel={vi.fn()}
      disabled={false}
      teamId="team"
    />
  );
  expect(screen.getByRole('progressbar').hasAttribute('aria-valuenow')).toBe(false);
  expect(screen.getByRole('progressbar').getAttribute('aria-valuetext')).toContain('63%');
});

it('does not pretend that an early catalog preflight completed the optional video', () => {
  render(
    <LaunchGenerationProgress
      generation={{
        ...generation,
        state: 'accepted',
        stage: 'catalog_planning',
        steps: [
          {
            id: 'plan',
            stage: 'catalog_planning',
            state: 'succeeded',
            attemptNo: 1,
            errorCode: null
          }
        ]
      }}
      restitchEnabled
      onCancel={vi.fn()}
      disabled={false}
    />
  );
  const items = screen.getAllByRole('listitem');
  expect(items).toHaveLength(4);
  expect(items[0].getAttribute('aria-current')).toBe('step');
  expect(items[1].textContent).toBe('Video');
  expect(items[2].textContent).toBe('Catalog');
});

it('omits both video and catalog stages from a launch without a catalog', () => {
  render(
    <LaunchGenerationProgress
      generation={null}
      method="other"
      restitchEnabled={false}
      onCancel={vi.fn()}
      disabled={false}
    />
  );
  expect(screen.getAllByRole('listitem').map(item => item.textContent)).toEqual([
    'Preparation',
    'Result'
  ]);
});

it('stops active progress immediately when the observed child failed but the parent is stale', () => {
  child.localState = 'failed';
  child.localErrorCode = 'PROCESS_FAILED';
  render(
    <LaunchGenerationProgress
      generation={{
        ...generation,
        state: 'waiting_dependency',
        stage: 'restitch_processing',
        restitchOperationId: 'child'
      }}
      onCancel={vi.fn()}
      disabled={false}
      teamId="team"
    />
  );
  expect(screen.queryByRole('progressbar')).toBeNull();
  expect(screen.getByRole('alert')).toBeTruthy();
  expect(screen.getByText(/Last confirmed/u)).toBeTruthy();
});

it('keeps a finished video separate from the still unconfirmed catalog result', () => {
  child.localState = 'succeeded';
  render(
    <LaunchGenerationProgress
      generation={{
        ...generation,
        state: 'waiting_dependency',
        stage: 'restitch_processing',
        restitchOperationId: 'child'
      }}
      onCancel={vi.fn()}
      disabled={false}
      teamId="team"
    />
  );
  expect(screen.getByText('Video is ready. Waiting for server confirmation.')).toBeTruthy();
  const items = screen.getAllByRole('listitem');
  expect(items.find(item => item.textContent?.startsWith('Video'))?.textContent).toContain('✓');
  expect(items.find(item => item.textContent?.startsWith('Result'))?.textContent).not.toContain(
    '✓'
  );
});

it('says nothing over a dropped stream while the server keeps answering', async () => {
  vi.useFakeTimers();
  child.streamDisconnected = true;
  child.localProgress = { stage: 'uploading', progress: 90 };
  workspace.realtimeConnectionState = 'reconnecting';
  const refresh = vi.fn().mockResolvedValue(undefined);
  render(
    <LaunchGenerationProgress
      generation={{
        ...generation,
        state: 'waiting_dependency',
        stage: 'restitch_processing',
        restitchOperationId: 'child'
      }}
      onRefresh={refresh}
      onCancel={vi.fn()}
      disabled={false}
      teamId="team"
    />
  );
  await act(async () => {
    await vi.advanceTimersByTimeAsync(LAUNCH_SILENCE_MS * 2);
  });
  expect(refresh).toHaveBeenCalled();
  expect(screen.getByRole('progressbar')).toBeTruthy();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.queryByText(/has not answered|connection to the server dropped/u)).toBeNull();
});

it('hides the note when progress arrives after a pause of every channel (production 2026-12-10)', async () => {
  vi.useFakeTimers();
  workspace.realtimeConnectionState = 'reconnecting';
  const refresh = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'));
  const props = {
    onRefresh: refresh,
    onCancel: vi.fn(),
    disabled: false,
    teamId: 'team',
    retryActions: <button type="button">Retry</button>
  };
  const making = (registeredCount: number) =>
    ({
      ...generation,
      stage: 'restitch_processing',
      videoGeneration: {
        setId: '47000000-0000-4000-8000-000000000010',
        requestedCount: 15,
        registeredCount,
        state: 'preparing'
      }
    }) as LaunchGeneration;
  const view = render(<LaunchGenerationProgress {...props} generation={making(1)} />);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(LAUNCH_SILENCE_MS + 1_000);
  });
  expect(screen.getByText(/The server has not answered since \d\d:\d\d/u)).toBeTruthy();
  // The run may well be alive: Retry would only start it twice.
  expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
  // The next video comes through some channel: that is contact, and the note goes.
  view.rerender(<LaunchGenerationProgress {...props} generation={making(2)} />);
  expect(screen.queryByText(/has not answered/u)).toBeNull();
  expect(screen.getByText('Videos ready: 2 of 15')).toBeTruthy();
  expect(screen.getByRole('progressbar')).toBeTruthy();
});

it('keeps a live agent’s progress free of notes while the realtime channel is dead', async () => {
  vi.useFakeTimers();
  workspace.realtimeConnectionState = 'reconnecting';
  // The server read fails too; only Soty on this computer is heard from.
  const refresh = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'));
  const props = {
    generation: {
      ...generation,
      state: 'waiting_dependency',
      stage: 'restitch_processing',
      restitchOperationId: 'child'
    } as LaunchGeneration,
    onRefresh: refresh,
    onCancel: vi.fn(),
    disabled: false,
    teamId: 'team',
    retryActions: <button type="button">Retry</button>
  };
  child.operation = { progress: 0, state: 'running' };
  const view = render(<LaunchGenerationProgress {...props} />);
  for (let percent = 5; percent <= 60; percent += 5) {
    child.localProgress = { stage: 'processing', progress: percent };
    view.rerender(<LaunchGenerationProgress {...props} />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });
  }
  // Six minutes on, every one of them with a word from the agent.
  expect(screen.queryByText(/has not answered|No internet/u)).toBeNull();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
  expect(screen.getByRole('progressbar')).toBeTruthy();
});

it('reads a quick R2 catalog result before the normal polling interval', async () => {
  vi.useFakeTimers();
  const refresh = vi.fn(async () => {});
  render(
    <LaunchGenerationProgress
      generation={generation}
      method="catalog"
      space
      onRefresh={refresh}
      onCancel={vi.fn()}
      disabled={false}
    />
  );
  await act(async () => {
    await vi.advanceTimersByTimeAsync(2_000);
  });
  expect(refresh).toHaveBeenCalledOnce();
});

it('never offers Retry over a run whose status reads are refused (1.4.3 QA)', async () => {
  vi.useFakeTimers();
  // A restarted agent still refusing its set made the launch read fail with a
  // non-transport error, and the dialog asked to retry at once.
  const refresh = vi
    .fn()
    .mockRejectedValue(Object.assign(new Error('REFUSED'), { code: 'LAUNCH_BUSY' }));
  render(
    <LaunchGenerationProgress
      generation={generation}
      onRefresh={refresh}
      onCancel={vi.fn()}
      disabled={false}
      retryActions={<button type="button">Retry</button>}
    />
  );
  await act(async () => {
    await vi.advanceTimersByTimeAsync(LAUNCH_STATUS_POLL_MS);
  });
  expect(refresh).toHaveBeenCalled();
  expect(screen.queryByText(/has not answered|connection to the server dropped/u)).toBeNull();
  expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(LAUNCH_SILENCE_MS);
  });
  // Minutes without an answer are said plainly; Retry still waits for a run that has ended.
  expect(screen.getByText(/The server has not answered since/u)).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
  refresh.mockResolvedValue(undefined);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(30_000);
  });
  expect(screen.queryByText(/has not answered/u)).toBeNull();
});

it('keeps long processing active, displays a timer and automatically refreshes', async () => {
  vi.useFakeTimers();
  const refresh = vi.fn().mockResolvedValue(undefined);
  render(
    <LaunchGenerationProgress
      generation={generation}
      onRefresh={refresh}
      onCancel={vi.fn()}
      disabled={false}
    />
  );
  await act(async () => {
    await vi.advanceTimersByTimeAsync(45_000);
  });
  expect(refresh).toHaveBeenCalledTimes(Math.floor(45_000 / LAUNCH_STATUS_POLL_MS));
  expect(screen.getByText('Creating catalog')).toBeTruthy();
  expect(screen.getByLabelText('Generation duration: 00:45')).toBeTruthy();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.getByRole('progressbar')).toBeTruthy();
});

it('fills catalog cells from measured work and keeps encoding completion below video delivery', () => {
  const view = render(
    <LaunchGenerationProgress
      generation={{
        ...generation,
        progress: { completed: 2, total: 4, unit: 'items', source: 'worker' }
      }}
      onCancel={vi.fn()}
      disabled={false}
    />
  );
  const catalog = screen.getAllByRole('listitem').find(item => item.textContent === 'Catalog')!;
  expect(catalog.querySelector('.is-measured')?.getAttribute('style')).toContain('0.125');
  child.localProgress = { stage: 'processing', progress: 100 };
  view.rerender(
    <LaunchGenerationProgress
      generation={{
        ...generation,
        state: 'waiting_dependency',
        stage: 'restitch_processing',
        restitchOperationId: 'child'
      }}
      teamId="team"
      onCancel={vi.fn()}
      disabled={false}
    />
  );
  const video = screen.getAllByRole('listitem').find(item => item.textContent === 'Video')!;
  expect(video.querySelector('.is-measured')?.getAttribute('style')).toContain('0.5');
  expect(video.dataset.state).toBe('active');
  child.localProgress = { stage: 'uploading', progress: 40 };
  view.rerender(
    <LaunchGenerationProgress
      generation={{
        ...generation,
        state: 'waiting_dependency',
        stage: 'restitch_processing',
        restitchOperationId: 'child'
      }}
      teamId="team"
      onCancel={vi.fn()}
      disabled={false}
    />
  );
  expect(screen.getByText('Saving video')).toBeTruthy();
  expect(video.querySelector('.is-measured')?.getAttribute('style')).toContain('0.6');
});

it('offers image settings for a durable or immediate missing-image failure', () => {
  const open = vi.fn();
  const view = render(
    <LaunchGenerationProgress
      generation={{
        ...generation,
        state: 'failed',
        stage: 'restitch_preparing',
        errorCode: 'RESTITCH_POOL_EMPTY'
      }}
      onCancel={vi.fn()}
      disabled={false}
      onOpenRestitchSettings={open}
    />
  );
  fireEvent.click(screen.getByRole('button', { name: 'Open re-stitching settings' }));
  expect(open).toHaveBeenCalledOnce();
  view.rerender(
    <LaunchGenerationProgress
      generation={null}
      requestError="Missing images"
      requestErrorCode="RESTITCH_IMAGE_UNAVAILABLE"
      onCancel={vi.fn()}
      disabled={false}
      onOpenRestitchSettings={open}
    />
  );
  expect(screen.getByRole('button', { name: 'Open re-stitching settings' })).toBeTruthy();
  expect(screen.queryByRole('progressbar')).toBeNull();
});

it('keeps a durably finalized video complete when catalog planning resumes', () => {
  render(
    <LaunchGenerationProgress
      generation={{
        ...generation,
        stage: 'catalog_planning',
        steps: [
          {
            id: 'video',
            stage: 'restitch_processing',
            state: 'succeeded',
            attemptNo: 1,
            errorCode: null
          }
        ]
      }}
      restitchEnabled
      onCancel={vi.fn()}
      disabled={false}
    />
  );
  const video = screen
    .getAllByRole('listitem')
    .find(item => item.textContent?.startsWith('Video'))!;
  expect(video.dataset.state).toBe('complete');
  expect(
    screen.getAllByRole('listitem').find(item => item.textContent === 'Catalog')?.dataset.state
  ).toBe('active');
});

it('makes an uncertain request error explicit without claiming the server stopped', () => {
  render(
    <LaunchGenerationProgress
      generation={null}
      pendingStage="preparing"
      requestError="The server returned an unexpected response. Try again."
      requestErrorCode="INVALID_RESPONSE"
      onCancel={vi.fn()}
      disabled={false}
    />
  );
  const alert = screen.getByRole('alert');
  expect(alert.textContent).toContain('Error — check the status');
  expect(alert.textContent).toContain('The operation may still be running');
  expect(screen.queryByText('Generation stopped')).toBeNull();
  expect(screen.queryByRole('progressbar')).toBeNull();
  expect(document.querySelector('.launch-generation-progress.is-error')).toBeTruthy();
  expect(screen.getAllByRole('listitem').some(item => item.dataset.state === 'active')).toBe(false);
});

it('says Google is busy and Repeat is safe when Google refused even after the automatic repeats', () => {
  // Production 2026-11-12: «Помилка — перевірте стан… Операція може ще виконуватися» for a launch
  // nothing had started; Repeat sends the same key and can never duplicate.
  render(
    <LaunchGenerationProgress
      generation={null}
      pendingStage="preparing"
      requestError="Google Drive is not responding. Try again later."
      requestErrorCode="DRIVE_UNAVAILABLE"
      onCancel={vi.fn()}
      disabled={false}
    />
  );
  const alert = screen.getByRole('alert');
  expect(alert.textContent).toContain('The storage is not responding right now');
  expect(alert.textContent).toContain('nothing will be duplicated');
  expect(alert.textContent).not.toContain('may still be running');
  expect(alert.textContent).not.toContain('check the status');
});

it.each(['share', 'none'] as const)(
  'a launch that does not fit is told by the pool of the space (%s)',
  async scope => {
    rememberSpaceBackend(POOL_SPACE, 'r2');
    clearTeamPoolReads();
    const read = vi
      .spyOn(teamPoolApi, 'read')
      .mockResolvedValue(scope === 'share' ? shareView(calmShare()) : { pool: false });
    render(
      <LaunchGenerationProgress
        teamId={POOL_SPACE}
        generation={null}
        pendingStage="preparing"
        requestError="As before."
        requestErrorCode="STORAGE_QUOTA_EXCEEDED"
        requestErrorDefinitive
        requestCause={{
          code: 'STORAGE_QUOTA_EXCEEDED',
          details: { needBytes: '84000000000', freeBytes: '14000000000' }
        }}
        onCancel={vi.fn()}
        disabled={false}
      />
    );
    await waitFor(() => expect(read).toHaveBeenCalled());
    if (scope === 'share') {
      expect(await screen.findByRole('button', { name: 'Ask for 70 GB more' })).toBeTruthy();
      expect(screen.getByRole('alert').textContent).toContain(
        'Doesn’t fit your share. Needs 84 GB, 14 GB left.'
      );
    } else {
      await act(async () => undefined);
      expect(screen.getByRole('alert').textContent).toContain('As before.');
      expect(document.querySelector('.share-ask')).toBeNull();
    }
    read.mockRestore();
    rememberSpaceBackend(POOL_SPACE, 'drive');
  }
);

it('says plainly that a refused launch did not start, without a running clock or "may still be running"', () => {
  // Beta 2026-11-09: a 409 before admission showed "check the status", "may still be running"
  // and a frozen 00:02 timer, so it looked hung.
  render(
    <LaunchGenerationProgress
      generation={null}
      pendingStage="preparing"
      requestError="A screen picture is unavailable."
      requestErrorCode="RESTITCH_SOURCES_INVALID"
      requestErrorDefinitive
      onCancel={vi.fn()}
      disabled={false}
    />
  );
  const alert = screen.getByRole('alert');
  expect(alert.textContent).toContain('The launch did not start');
  expect(alert.textContent).toContain('A screen picture is unavailable.');
  expect(alert.textContent).not.toContain('may still be running');
  expect(screen.queryByLabelText(/elapsed/i)).toBeNull();
});

it('keeps completed segment colors and the active stage coherent through partial and older snapshots', () => {
  const receipt = {
    id: 'video-receipt',
    stage: 'restitch_processing',
    state: 'succeeded',
    attemptNo: 1,
    errorCode: null
  } as const;
  const props = { onCancel: vi.fn(), disabled: false, teamId: 'team', restitchEnabled: true };
  const current = { ...generation, stateVersion: '10', steps: [receipt] };
  const view = render(<LaunchGenerationProgress {...props} generation={current} />);
  const states = () => screen.getAllByRole('listitem').map(item => item.dataset.state);
  expect(states()).toEqual(['complete', 'complete', 'active', 'pending']);
  view.rerender(
    <LaunchGenerationProgress
      {...props}
      generation={{ ...current, stateVersion: '11', stage: 'preparing', steps: [] }}
    />
  );
  expect(states()).toEqual(['complete', 'complete', 'active', 'pending']);
  expect(screen.getByRole('progressbar').getAttribute('aria-valuetext')).toContain(
    'Creating catalog'
  );
  workspace.realtimeConnectionState = 'reconnecting';
  view.rerender(
    <LaunchGenerationProgress
      {...props}
      generation={{ ...current, stateVersion: '9', stage: 'restitch_preparing', steps: [] }}
    />
  );
  // A stale observation during a brief outage neither rewinds nor alarms.
  expect(states()).toEqual(['complete', 'complete', 'active', 'pending']);
  workspace.realtimeConnectionState = 'connected';
  view.rerender(
    <LaunchGenerationProgress
      {...props}
      generation={{ ...current, stateVersion: '12', stage: 'result_committing' }}
    />
  );
  expect(states()).toEqual(['complete', 'complete', 'complete', 'active']);
});

it('shows the specific media cause and usable cancel/repeat actions for a failed native child', () => {
  child.localState = 'failed';
  child.localErrorCode = 'STITCH_PLAN_VIDEO_CODEC';
  const retry = vi.fn();
  const cancel = vi.fn();
  render(
    <LaunchGenerationProgress
      generation={{
        ...generation,
        state: 'waiting_dependency',
        stage: 'restitch_processing',
        restitchOperationId: 'child'
      }}
      teamId="team"
      onCancel={cancel}
      disabled={false}
      retryActions={<button onClick={retry}>Repeat</button>}
    />
  );
  expect(screen.getByRole('alert').textContent).toContain('not H.264');
  expect(screen.queryByLabelText(/Generation duration/u)).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  fireEvent.click(screen.getByRole('button', { name: 'Repeat' }));
  expect(cancel).toHaveBeenCalledOnce();
  expect(retry).toHaveBeenCalledOnce();
});

it('offers the original video alternative and warns about future updates for an incompatible source', () => {
  child.localState = 'failed';
  child.localErrorCode = 'STITCH_PLAN_VIDEO_CODEC';
  const original = vi.fn();
  render(
    <LaunchGenerationProgress
      generation={{
        ...generation,
        state: 'waiting_dependency',
        stage: 'restitch_processing',
        restitchOperationId: 'child'
      }}
      teamId="team"
      restitchEnabled
      onUseOriginalVideo={original}
      onCancel={vi.fn()}
      disabled={false}
    />
  );
  expect(
    screen.getByText(/Future catalog updates will also keep the video unstitched/u)
  ).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Create with original video' }));
  expect(original).toHaveBeenCalledOnce();
});

it('keeps reconciling an active generation after a coordinator lease rejection instead of declaring it stopped', async () => {
  vi.useFakeTimers();
  const refresh = vi.fn().mockResolvedValue(undefined);
  render(
    <LaunchGenerationProgress
      generation={generation}
      onCancel={vi.fn()}
      disabled={false}
      requestError="This job is running on another device."
      requestErrorCode="LEASE_MISMATCH"
      onRefresh={refresh}
    />
  );
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.queryByText(/another device/u)).toBeNull();
  expect(screen.getByRole('progressbar')).toBeTruthy();
  expect(screen.getByText(/Updating generation status/u)).toBeTruthy();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(15_000);
  });
  expect(refresh).toHaveBeenCalledOnce();
});

it('does not turn an authoritative failed generation into an active reconciliation', () => {
  render(
    <LaunchGenerationProgress
      generation={{ ...generation, state: 'failed', errorCode: 'LEASE_MISMATCH' }}
      onCancel={vi.fn()}
      disabled={false}
      requestError="lease"
      requestErrorCode="LEASE_MISMATCH"
    />
  );
  expect(screen.getByRole('alert')).toBeTruthy();
  expect(screen.queryByRole('progressbar')).toBeNull();
});

it('does not claim accepted work after a proved missing-executor rejection', () => {
  render(
    <LaunchGenerationProgress
      generation={null}
      pendingStage="preparing"
      disabled={false}
      onCancel={() => {}}
      requestError="Allow background work in workspace settings."
      requestErrorCode="AGENT_REQUIRED"
    />
  );
  expect(screen.getByText('Allow background work in workspace settings.')).toBeTruthy();
  expect(screen.queryByText(/operation may still be running/i)).toBeNull();
});

it('uses one video phase and one count when admitted N preparation conflicts with a later catalog checkpoint', () => {
  render(
    <LaunchGenerationProgress
      generation={{
        ...generation,
        stage: 'catalog_registering',
        progress: { completed: 0, total: 5, unit: 'videos', source: 'registered_video_variants' },
        videoGeneration: {
          setId: '47000000-0000-4000-8000-000000000001',
          requestedCount: 5,
          registeredCount: 0,
          state: 'preparing'
        }
      }}
      onCancel={vi.fn()}
      disabled={false}
    />
  );
  const items = screen.getAllByRole('listitem');
  expect(items.find(item => item.textContent === 'Video')?.dataset.state).toBe('active');
  expect(items.find(item => item.textContent === 'Catalog')?.dataset.state).not.toBe('active');
  expect(screen.getByRole('progressbar').getAttribute('aria-valuetext')).toContain(
    'Preparing video'
  );
  expect(screen.getAllByText('Videos ready: 0 of 5')).toHaveLength(1);
  expect(screen.queryByText(/result is not confirmed/)).toBeNull();
});

it('moves a restarted N attempt back to video instead of retaining the old active catalog lane', () => {
  const view = render(
    <LaunchGenerationProgress
      generation={{ ...generation, stateVersion: '1', attemptNo: 1 }}
      onCancel={vi.fn()}
      disabled={false}
      restitchEnabled
    />
  );
  expect(
    screen.getAllByRole('listitem').find(item => item.textContent === 'Catalog')?.dataset.state
  ).toBe('active');
  view.rerender(
    <LaunchGenerationProgress
      generation={{
        ...generation,
        stateVersion: '2',
        attemptNo: 2,
        stage: 'preparing',
        videoGeneration: {
          setId: '47000000-0000-4000-8000-000000000002',
          requestedCount: 5,
          registeredCount: 0,
          state: 'preparing'
        }
      }}
      onCancel={vi.fn()}
      disabled={false}
      restitchEnabled
    />
  );
  expect(
    screen.getAllByRole('listitem').find(item => item.textContent === 'Video')?.dataset.state
  ).toBe('active');
  expect(
    screen.getAllByRole('listitem').find(item => item.textContent === 'Catalog')?.dataset.state
  ).toBe('pending');
  expect(screen.getByRole('progressbar').getAttribute('aria-valuetext')).toContain(
    'Preparing video'
  );
  expect(screen.queryByText('Verifying sources')).toBeNull();
});

it('checks an interrupted unknown N receipt calmly during Repeat instead of presenting new source verification (1.4.3)', () => {
  // An unsettled video result is picked up again by the agent or the server;
  // the run finished 5 of 5 while the dialog said «Генерацію зупинено».
  render(
    <LaunchGenerationProgress
      generation={{
        ...generation,
        state: 'interrupted',
        stage: 'catalog_planning',
        errorCode: 'PROCESS_RESULT_UNCERTAIN',
        videoGeneration: {
          setId: '47000000-0000-4000-8000-000000000003',
          requestedCount: 5,
          registeredCount: 0,
          state: 'unknown'
        }
      }}
      pendingStage="preparing"
      retryActions={<button type="button">Retry</button>}
      onCancel={vi.fn()}
      disabled
    />
  );
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.queryByText('Generation stopped')).toBeNull();
  expect(screen.getByText(/Checking the video result/)).toBeTruthy();
  expect(screen.getByText(/Videos ready: 0 of 5 · checking the result/)).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
  expect(
    screen.getAllByRole('listitem').find(item => item.textContent === 'Video')?.dataset.state
  ).not.toBe('attention');
  expect(screen.queryByText('Verifying sources')).toBeNull();
});

it('keeps an unknown N receipt a stop once the run has failed', () => {
  render(
    <LaunchGenerationProgress
      generation={{
        ...generation,
        state: 'failed',
        stage: 'catalog_planning',
        errorCode: 'PROCESS_RESULT_UNCERTAIN',
        videoGeneration: {
          setId: '47000000-0000-4000-8000-000000000003',
          requestedCount: 5,
          registeredCount: 0,
          state: 'unknown'
        }
      }}
      onCancel={vi.fn()}
      disabled
    />
  );
  expect(screen.getByRole('alert').textContent).toContain('Generation stopped');
  expect(screen.getByText(/Videos ready: 0 of 5 · The result is not confirmed/)).toBeTruthy();
});

it('advances from a ready N set to actual catalog planning without dropping the active phase', () => {
  render(
    <LaunchGenerationProgress
      generation={{
        ...generation,
        stage: 'catalog_planning',
        videoGeneration: {
          setId: '47000000-0000-4000-8000-000000000004',
          requestedCount: 5,
          registeredCount: 5,
          state: 'ready'
        }
      }}
      onCancel={vi.fn()}
      disabled={false}
    />
  );
  expect(
    screen.getAllByRole('listitem').find(item => item.textContent?.startsWith('Video'))?.dataset
      .state
  ).toBe('complete');
  expect(
    screen.getAllByRole('listitem').find(item => item.textContent === 'Catalog')?.dataset.state
  ).toBe('active');
  expect(screen.getByRole('progressbar').getAttribute('aria-valuetext')).toContain(
    'Preparing catalog'
  );
});

it('keeps the proven terminal codec cause and its action over a later busy retry summary', () => {
  const original = vi.fn();
  render(
    <LaunchGenerationProgress
      generation={{
        ...generation,
        state: 'interrupted',
        stage: 'catalog_planning',
        errorCode: 'STITCH_PLAN_VIDEO_CODEC',
        videoGeneration: {
          setId: '47000000-0000-4000-8000-000000000005',
          requestedCount: 10,
          registeredCount: 0,
          state: 'unknown'
        }
      }}
      requestErrorCode="LAUNCH_BUSY"
      requestError="The previous operation is still running."
      onUseOriginalVideo={original}
      onCancel={vi.fn()}
      disabled={false}
    />
  );
  expect(screen.getByRole('alert').textContent).toContain('not H.264');
  expect(screen.getByRole('alert').textContent).not.toContain(
    'previous operation is still running'
  );
  expect(screen.queryByRole('progressbar')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Create with original video' }));
  expect(original).toHaveBeenCalledOnce();
});

it.each(['cancel_requested', 'canceled_with_cleanup_pending', 'video_only'] as const)(
  'does not offer Repeat while canonical cancellation is %s and observes cleanup automatically',
  async state => {
    const refresh = vi.fn(async () => {});
    render(
      <LaunchGenerationProgress
        generation={{
          ...generation,
          state: state === 'video_only' ? 'succeeded' : state,
          stage: 'cancel',
          errorCode: 'PROCESS_RESULT_UNCERTAIN',
          videoGeneration: {
            setId: '47000000-0000-4000-8000-000000000006',
            requestedCount: 10,
            registeredCount: 0,
            state: 'cancel_requested'
          }
        }}
        pendingStage="preparing"
        onCancel={vi.fn()}
        onRefresh={refresh}
        retryActions={<button>Repeat</button>}
        disabled={false}
      />
    );
    expect(screen.queryByRole('button', { name: 'Repeat' })).toBeNull();
    expect(screen.queryByText(/waiting for active video work/)).toBeNull();
    expect(screen.getByText(/waiting for safe cleanup/)).toBeTruthy();
    expect(screen.queryByRole('progressbar')).toBeNull();
    await waitFor(() => expect(refresh).toHaveBeenCalledOnce());
    expect(screen.queryByRole('button', { name: 'Check status' })).toBeNull();
  }
);
it('keeps exact cancellation retry reachable when its reply is unconfirmed rather than canonically accepted', () => {
  render(
    <LaunchGenerationProgress
      generation={null}
      pendingStage="cancel"
      requestError="The cancellation reply was lost."
      onCancel={vi.fn()}
      retryActions={<button>Retry cancellation</button>}
      disabled={false}
    />
  );
  expect(screen.getByRole('button', { name: 'Retry cancellation' })).toBeTruthy();
});

it('names a confirmed canceled generation even when its final backend stage is not a known progress step', () => {
  render(
    <LaunchGenerationProgress
      generation={{
        ...generation,
        state: 'canceled',
        stage: 'unknown',
        videoGeneration: {
          setId: '47000000-0000-4000-8000-000000000007',
          requestedCount: 10,
          registeredCount: 0,
          state: 'canceled'
        }
      }}
      onCancel={vi.fn()}
      disabled={false}
    />
  );
  expect(screen.getByText('Canceled')).toBeTruthy();
  expect(screen.queryByText(/The created catalog is preserved/)).toBeNull();
  expect(screen.queryByText('Stage not identified')).toBeNull();
  expect(screen.queryByRole('progressbar')).toBeNull();
});

it('shows an interruption the server recovers as continuing work, not a stopped generation (1.4.3)', () => {
  vi.useFakeTimers();
  const view = render(
    <LaunchGenerationProgress
      generation={{
        ...generation,
        state: 'interrupted',
        stage: 'catalog_sharing',
        errorCode: 'LEASE_MISMATCH'
      }}
      method="catalog"
      retryActions={<button type="button">Retry</button>}
      onCancel={vi.fn()}
      disabled={false}
    />
  );
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.queryByText('Generation stopped')).toBeNull();
  expect(screen.getByText(/continues on its own/)).toBeTruthy();
  expect(screen.getByRole('progressbar')).toBeTruthy();
  // No Retry while the run picks itself up; it returns in case the recovery never comes.
  expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
  act(() => {
    vi.advanceTimersByTime(LAUNCH_RECOVERY_PATIENCE_MS);
  });
  expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
  // A cause the server does not retry is still a stop.
  view.rerender(
    <LaunchGenerationProgress
      generation={{
        ...generation,
        state: 'interrupted',
        stage: 'catalog_sharing',
        errorCode: 'PERMISSION_DENIED'
      }}
      method="catalog"
      onCancel={vi.fn()}
      disabled={false}
    />
  );
  expect(screen.getByRole('alert').textContent).toContain('Generation stopped');
});

it('waits for pictures without an error while the server waits for the picture pool (2026-12-10)', () => {
  const view = render(
    <LaunchGenerationProgress
      generation={{
        ...generation,
        state: 'interrupted',
        stage: 'catalog_planning',
        errorCode: 'GLOBAL_IMAGE_READINESS_UNKNOWN'
      }}
      method="catalog"
      retryActions={<button type="button">Retry</button>}
      onCancel={vi.fn()}
      disabled={false}
    />
  );
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.getByText('Waiting for pictures…')).toBeTruthy();
  expect(screen.getByRole('progressbar')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
  // The pass that tries again runs with the code still set: still a wait, not an error.
  view.rerender(
    <LaunchGenerationProgress
      generation={{
        ...generation,
        state: 'running',
        stage: 'catalog_planning',
        errorCode: 'GLOBAL_IMAGE_ALLOCATION_UNKNOWN'
      }}
      method="catalog"
      onCancel={vi.fn()}
      disabled={false}
    />
  );
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.getByText('Waiting for pictures…')).toBeTruthy();
  // Past the wait's bound the server stops it with another code: an error now.
  view.rerender(
    <LaunchGenerationProgress
      generation={{
        ...generation,
        state: 'interrupted',
        stage: 'catalog_planning',
        errorCode: 'GLOBAL_IMAGE_POOL_UNAVAILABLE'
      }}
      method="catalog"
      onCancel={vi.fn()}
      disabled={false}
    />
  );
  expect(screen.getByRole('alert').textContent).toContain('Generation stopped');
  expect(screen.queryByText('Waiting for pictures…')).toBeNull();
});

it('keeps the wait for pictures while words arrive, and says the silence when none does', async () => {
  vi.useFakeTimers();
  const refresh = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'));
  const props = {
    method: 'catalog' as const,
    onRefresh: refresh,
    onCancel: vi.fn(),
    disabled: false,
    teamId: 'team',
    retryActions: <button type="button">Retry</button>
  };
  const waiting = (stateVersion: string) =>
    ({
      ...generation,
      state: 'interrupted',
      stage: 'catalog_planning',
      stateVersion,
      errorCode: 'GLOBAL_IMAGE_READINESS_UNKNOWN'
    }) as LaunchGeneration;
  const view = render(<LaunchGenerationProgress {...props} generation={waiting('1')} />);
  // A word on the run arrives before the silence is long: the wait is still the wait.
  // (Well inside the recovery patience, after which Retry is offered as a way out.)
  await act(async () => {
    await vi.advanceTimersByTimeAsync(30_000);
  });
  view.rerender(<LaunchGenerationProgress {...props} generation={waiting('2')} />);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(LAUNCH_SILENCE_MS - 5_000);
  });
  expect(screen.getByText('Waiting for pictures…')).toBeTruthy();
  expect(screen.queryByText(/has not answered/u)).toBeNull();
  // Nothing at all for the whole silence: that is said, and Retry stays away over a live run.
  await act(async () => {
    await vi.advanceTimersByTimeAsync(10_000);
  });
  expect(screen.getByText(/The server has not answered since \d\d:\d\d/u)).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
  // The next word is contact: the note goes and the wait is said again.
  view.rerender(<LaunchGenerationProgress {...props} generation={waiting('3')} />);
  expect(screen.queryByText(/has not answered/u)).toBeNull();
  expect(screen.getByText('Waiting for pictures…')).toBeTruthy();
});

it('keeps a non-catalog interruption a stop: nothing on the server picks it up again', () => {
  render(
    <LaunchGenerationProgress
      generation={{
        ...generation,
        state: 'interrupted',
        stage: 'validation',
        errorCode: 'LEASE_MISMATCH'
      }}
      method="other"
      onCancel={vi.fn()}
      disabled={false}
    />
  );
  expect(screen.getByRole('alert').textContent).toContain('Generation stopped');
});

it('says an R2 Launch’s videos wait for the computer when the open page’s passes find no Soty', () => {
  // perf-bench, 2026-12-07: with the agent gone the page tries again every few seconds, and
  // the progress went on reading «re-stitching» as if somebody were doing it.
  const props = {
    generation: {
      ...generation,
      state: 'accepted',
      stage: 'restitch_preparing',
      videoGeneration: {
        setId: '47000000-0000-4000-8000-000000000001',
        requestedCount: 4,
        registeredCount: 1,
        state: 'preparing' as const
      }
    } as LaunchGeneration,
    teamId: 'r2-team',
    onCancel: vi.fn(),
    restitchEnabled: true,
    disabled: false
  };
  Object.assign(workspace, { teams: [] });
  const waits = 'Open Soty on your computer — we carry on by ourselves.';
  const view = render(<LaunchGenerationProgress {...props} space />);
  expect(screen.queryByText(waits)).toBeNull();
  expect(screen.queryByText('Waiting for your computer')).toBeNull();

  view.rerender(<LaunchGenerationProgress {...props} space sotyAway />);
  expect(screen.getByText(waits)).toBeTruthy();
  expect(screen.getAllByText('Waiting for your computer').length).toBeGreaterThan(0);

  // Soty answered a pass: the videos are being made again.
  view.rerender(<LaunchGenerationProgress {...props} space />);
  expect(screen.queryByText(waits)).toBeNull();

  // Nothing left to make: there is nothing to wait for, whatever the page last learned.
  const made = {
    ...props.generation,
    videoGeneration: { ...props.generation.videoGeneration!, registeredCount: 4 }
  } as LaunchGeneration;
  view.rerender(<LaunchGenerationProgress {...props} generation={made} space sotyAway />);
  expect(screen.queryByText(waits)).toBeNull();
  delete (workspace as Record<string, unknown>).teams;
});
