// @vitest-environment jsdom
import React from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RestitchPoolSummary, RestitchSource } from '@video-compressor/shared';
import { parseLaunchDraft } from '../packages/shared/src/team/launches/persistence';

/**
 * Feature 086, the web side: the three-way re-stitch choice, the end's kind in the space
 * settings, and the video count of the end's pool.
 */

const { ToastProvider } = await import('../apps/web/src/components/toast');
const { RestitchSourcePool } = await import('../apps/web/src/team/workspace/RestitchSourcePool');
const { RestitchSlotPanel } =
  await import('../apps/web/src/team/workspace/restitch/RestitchSlotPanel');
const { FORM_DEFAULTS, formOf } =
  await import('../apps/web/src/team/workspace/restitch/restitch-form');
const mode = await import('../apps/web/src/team/launches/RestitchModeControl');
const { rememberSpaceBackend } = await import('../apps/web/src/api/space-storage');

const R2_TEAM = '30000000-0000-4000-8000-0000000000a1';
const DRIVE_TEAM = '30000000-0000-4000-8000-0000000000a2';

beforeEach(() => {
  localStorage.setItem('language', 'en');
});
afterEach(() => {
  cleanup();
  localStorage.clear();
});

const source = (overrides: Partial<RestitchSource> = {}): RestitchSource => ({
  materialId: 'm-folder',
  driveFileId: null,
  kind: 'folder',
  name: 'Finals',
  availability: 'available',
  imageCount: 4,
  skipped: { format: 0, size: 0, animated: 0 },
  ...overrides
});
const pool = (overrides: Partial<RestitchPoolSummary> = {}): RestitchPoolSummary => ({
  state: 'ready',
  overLimit: false,
  eligibleCount: 4,
  sources: [source()],
  ...overrides
});

describe('the re-stitch mode', () => {
  it('names the end it writes, a picture too', () => {
    expect(mode.restitchFieldsOf('off')).toEqual({ restitchEnabled: false });
    expect(mode.restitchFieldsOf('image')).toEqual({
      restitchEnabled: true,
      restitchTail: 'image'
    });
    expect(mode.restitchFieldsOf('video')).toEqual({
      restitchEnabled: true,
      restitchTail: 'video'
    });
  });

  it('reads a catalog back, and drops the tail when re-stitch goes off', () => {
    expect(mode.restitchModeOf({ restitchEnabled: true, restitchTail: 'video' })).toBe('video');
    expect(mode.restitchModeOf({ restitchEnabled: true })).toBe('image');
    expect(mode.restitchModeOf({ restitchEnabled: false, restitchTail: 'video' })).toBe('off');
    expect(
      mode.withRestitchMode(
        { restitchEnabled: true, restitchTail: 'video' as const, productCount: 5 },
        'off'
      )
    ).toEqual({ restitchEnabled: false, productCount: 5 });
  });

  it('keeps the tail in a launch draft only with re-stitch on, and only one there is', () => {
    const base = {
      productCount: 5,
      finalDurationMode: 'random-30-40',
      customFinalDurationSeconds: null
    };
    const parse = (catalog: Record<string, unknown>) =>
      (
        parseLaunchDraft({ method: 'catalog', catalog }) as {
          catalog?: Record<string, unknown>;
        } | null
      )?.catalog;
    expect(parse({ ...base, restitchEnabled: true, restitchTail: 'video' })?.restitchTail).toBe(
      'video'
    );
    expect(parse({ ...base, restitchEnabled: true, restitchTail: 'image' })?.restitchTail).toBe(
      'image'
    );
    expect(parse({ ...base, restitchEnabled: true, restitchTail: 'film' })).not.toHaveProperty(
      'restitchTail'
    );
    expect(parse({ ...base, restitchEnabled: false, restitchTail: 'video' })).not.toHaveProperty(
      'restitchTail'
    );
  });

  it('offers two choices on Drive and three on R2', () => {
    rememberSpaceBackend(R2_TEAM, 'r2');
    rememberSpaceBackend(DRIVE_TEAM, 'drive');
    const onChange = vi.fn();
    const { rerender } = render(
      <mode.RestitchModeControl teamId={R2_TEAM} value="image" onChange={onChange} />
    );
    expect(screen.getByText('Re-stitch with a video')).toBeTruthy();
    rerender(<mode.RestitchModeControl teamId={DRIVE_TEAM} value="image" onChange={onChange} />);
    expect(screen.queryByText('Re-stitch with a video')).toBeNull();
    expect(screen.getByText('No re-stitch')).toBeTruthy();
  });
});

describe('the end’s kind in the space settings', () => {
  const panel = (
    onForm = vi.fn(),
    form = FORM_DEFAULTS,
    videos = null as null | { count: number; sources: Record<string, number> }
  ) => {
    render(
      <ToastProvider>
        <RestitchSlotPanel
          teamId={R2_TEAM}
          slot="end"
          form={form}
          onForm={onForm}
          formEditable
          pool={pool()}
          poolsEditable
          poolClient={{ listMaterials: vi.fn().mockResolvedValue([]) }}
          onPoolChange={vi.fn()}
          videos={videos}
        />
      </ToastProvider>
    );
    return onForm;
  };

  it('reads the kind from the row and defaults to the picture', () => {
    expect(FORM_DEFAULTS.endKind).toBe('image');
    expect(formOf({ endKind: 'video' } as never).endKind).toBe('video');
  });

  it('chooses the kind without turning the end on', async () => {
    const onForm = panel(vi.fn(), { ...FORM_DEFAULTS, endEnabled: false });
    await userEvent.click(screen.getByText('Video'));
    expect(onForm).toHaveBeenCalledTimes(1);
    const next = onForm.mock.calls[0]![0];
    expect(next.endKind).toBe('video');
    expect(next.endEnabled).toBe(false);
  });

  it('shows Soty’s video tile when a video end has no video of its own', () => {
    panel(vi.fn(), { ...FORM_DEFAULTS, endKind: 'video' }, { count: 0, sources: {} });
    expect(screen.getByText('Soty video')).toBeTruthy();
  });

  it('says how many videos a source gives, only when there are some', () => {
    panel(
      vi.fn(),
      { ...FORM_DEFAULTS, endKind: 'video' },
      { count: 3, sources: { 'm-folder': 3 } }
    );
    expect(screen.getByText(/3 videos/)).toBeTruthy();
    expect(screen.queryByText('Soty video')).toBeNull();
  });
});

describe('the end’s pool', () => {
  const renderPool = (slot: 'start' | 'end') =>
    render(
      <ToastProvider>
        <RestitchSourcePool
          teamId={R2_TEAM}
          slot={slot}
          pool={pool()}
          editable
          client={{ listMaterials: vi.fn().mockResolvedValue([]) }}
          onChange={vi.fn()}
        />
      </ToastProvider>
    );

  it('adds files to the end and pictures to the start', () => {
    renderPool('end');
    expect(screen.getByText('Add files')).toBeTruthy();
    cleanup();
    renderPool('start');
    expect(screen.getByText('Add pictures')).toBeTruthy();
  });

  it('shows a video file of the end pool as videos, not as an unsupported picture', () => {
    render(
      <ToastProvider>
        <RestitchSourcePool
          teamId={R2_TEAM}
          slot="end"
          pool={pool({
            state: 'partial',
            eligibleCount: 0,
            sources: [
              source({
                materialId: 'm-video',
                kind: 'file',
                name: 'tail.mp4',
                availability: 'unsupported',
                imageCount: 0,
                skipped: { format: 1, size: 0, animated: 0 }
              })
            ]
          })}
          editable
          client={{ listMaterials: vi.fn().mockResolvedValue([]) }}
          onChange={vi.fn()}
          videos={{ count: 1, sources: { 'm-video': 1 } }}
        />
      </ToastProvider>
    );
    expect(screen.getByText(/1 videos/)).toBeTruthy();
    expect(screen.queryByText(/files skipped/)).toBeNull();
    // The server marks the pool partial for a video it cannot use as a picture: no «0 sources
    // are unavailable» (beta, 2026-12-16).
    expect(screen.queryByText(/sources are unavailable/)).toBeNull();
  });

  it('gives a video of the end its poster, as a picture gets its tile (086-04)', () => {
    const videoPool = pool({
      state: 'partial',
      eligibleCount: 0,
      sources: [
        source({
          materialId: 'm-video',
          kind: 'file',
          name: 'tail.mp4',
          availability: 'unsupported',
          imageCount: 0,
          skipped: { format: 1, size: 0, animated: 0 }
        })
      ]
    });
    const thumbnailFor = vi.fn((id: string) => `https://files.test/${id}/tile`);
    const view = render(
      <ToastProvider>
        <RestitchSourcePool
          teamId={R2_TEAM}
          slot="end"
          pool={videoPool}
          editable
          client={{ listMaterials: vi.fn().mockResolvedValue([]) }}
          onChange={vi.fn()}
          videos={{ count: 1, sources: { 'm-video': 1 } }}
          thumbnailFor={thumbnailFor}
        />
      </ToastProvider>
    );
    expect(thumbnailFor).toHaveBeenCalledWith('m-video');
    expect(
      view.container.querySelector('.team-restitch-tile-picture img')?.getAttribute('src')
    ).toBe('https://files.test/m-video/tile');
  });
});
