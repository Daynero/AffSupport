// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  defaultImageEmbeddingSettings,
  type ImageEmbeddingSettings,
  type VideoAsset
} from '../packages/shared/src/types.js';
import { translate, type Language, type Translate } from '../apps/web/src/i18n';

/**
 * Feature 086, the compressor's final frame: the picture/video switch (FR-022), a drop that sorts
 * pictures from videos (FR-023), the video tiles, the pool as the empty answer (FR-024); and a new
 * catalog launch starting on the space's own end kind (FR-003).
 */

const { ImageEmbeddingSection, formatVideoDuration, isSupportedVideoFile } =
  await import('../apps/web/src/components/ImageEmbeddingSection');
const { withSpaceEndKind } = await import('../apps/web/src/team/launches/RestitchModeControl');
const { rememberSpaceBackend } = await import('../apps/web/src/api/space-storage');
const { teamApi } = await import('../apps/web/src/api/team');
const readDefaults = vi.spyOn(teamApi, 'getRestitchDefaults');

const t: Translate = (key, values) => translate('en' as Language, key, values);

beforeEach(() => {
  vi.stubGlobal(
    'fetch',
    vi.fn(
      async () =>
        new Response(JSON.stringify({ ticket: '9999999999.stub', expiresInMs: 300_000 }), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        })
    )
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  readDefaults.mockReset();
});

const video = (id: string, fileName: string, durationSeconds: number | null): VideoAsset => ({
  id,
  fileName,
  size: 10,
  durationSeconds,
  width: 1080,
  height: 1920,
  extension: '.mp4'
});

function mount(overrides: Partial<ImageEmbeddingSettings> = {}, videoTail = true) {
  const update = vi.fn();
  const uploadImages = vi.fn(async () => {});
  const uploadEndVideos = vi.fn(async (_files: File[]) => {});
  const removeImage = vi.fn(async () => {});
  const removeEndVideo = vi.fn(async () => {});
  const onValidityChange = vi.fn();
  const settings: ImageEmbeddingSettings = {
    ...defaultImageEmbeddingSettings(),
    enabled: true,
    ...overrides
  };
  const view = render(
    <ImageEmbeddingSection
      toggleElsewhere
      explicitChoiceAllowed
      settings={settings}
      disabled={false}
      update={update}
      uploadImages={uploadImages}
      removeImage={removeImage}
      uploadEndVideos={videoTail ? uploadEndVideos : undefined}
      removeEndVideo={videoTail ? removeEndVideo : undefined}
      videoTail={videoTail}
      onValidityChange={onValidityChange}
      t={t}
    />
  );
  return {
    update,
    uploadImages,
    uploadEndVideos,
    removeImage,
    removeEndVideo,
    onValidityChange,
    view
  };
}

describe('the final frame kind switch', () => {
  it('writes the kind the person picks', async () => {
    const { update } = mount();
    await userEvent.setup().click(screen.getByRole('radio', { name: 'Video' }));
    expect(update).toHaveBeenCalledWith({ endKind: 'video' });
  });

  it('is absent where the final frame can only be a picture', () => {
    mount({}, false);
    expect(screen.queryByRole('radio', { name: 'Video' })).toBeNull();
  });

  it('keeps the picture view, with its picker, when the kind is image', () => {
    mount({ endImages: [] });
    expect(screen.getAllByLabelText('Choose final image').length).toBeGreaterThan(0);
  });
});

describe('the video mode', () => {
  const settings = {
    endKind: 'video' as const,
    endVideos: [video('v1', 'tail one.mp4', 65), video('v2', 'tail two.mov', 3725)]
  };

  it('shows the videos with names and durations, and no picture picker', () => {
    mount(settings);
    expect(screen.getByText('tail one.mp4')).toBeTruthy();
    expect(screen.getByText('1:05')).toBeTruthy();
    expect(screen.getByText('1:02:05')).toBeTruthy();
    // Only the file input carries that name now; the picker (a combobox) is gone.
    expect(screen.queryByRole('button', { name: /Choose final image/ })).toBeNull();
    expect(screen.queryByRole('combobox', { name: /Choose final image/ })).toBeNull();
  });

  it('names the block for what it ends on, under a neutral switch (086-02)', () => {
    mount(settings);
    expect(screen.getByRole('region', { name: 'Final' })).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Final video' })).toBeNull();
    expect(screen.getByRole('radiogroup', { name: 'Final' })).toBeTruthy();
  });

  it('removes a video through its own route, not the picture one', async () => {
    const { removeEndVideo, removeImage } = mount(settings);
    const tile = screen.getByText('tail one.mp4').closest('.selected-image-tile') as HTMLElement;
    fireEvent.click(tile.querySelector('.selected-image-action') as HTMLElement);
    await waitFor(() => expect(removeEndVideo).toHaveBeenCalledWith('v1'));
    expect(removeImage).not.toHaveBeenCalled();
  });

  it('switches a video off by clicking it, in the shared disabled list', () => {
    const { update } = mount(settings);
    fireEvent.click(screen.getByText('tail two.mov').closest('.selected-image-tile')!);
    expect(update).toHaveBeenCalledWith({ disabledImageIds: ['v2'] });
  });

  it('offers the built-in Soty video when there are none of its own', () => {
    mount({ endKind: 'video' });
    expect(screen.getByText('Soty video')).toBeTruthy();
  });

  it('is valid with no own videos and no pictures: the shared pool answers', () => {
    const { onValidityChange } = mount({ endKind: 'video', selectedEndImageId: 'gone' });
    expect(onValidityChange).toHaveBeenLastCalledWith(true);
    expect(screen.queryByText(/Add at least one image/)).toBeNull();
  });

  it('still reports a stale picture choice in the picture mode', () => {
    const { onValidityChange } = mount({ selectedEndImageId: 'gone', endImages: [] });
    expect(onValidityChange).toHaveBeenLastCalledWith(false);
  });
});

describe('dropping files on the final frame', () => {
  const file = (name: string, type: string) => new File(['x'], name, { type });
  const dropOnEnd = (files: File[]) => {
    const panel = screen.getByRole('region', { name: 'Final' });
    fireEvent.drop(panel, { dataTransfer: { files } });
  };

  it('sorts a mixed set into the picture and the video lists', async () => {
    const { uploadImages, uploadEndVideos } = mount();
    dropOnEnd([
      file('a.png', 'image/png'),
      file('b.mp4', 'video/mp4'),
      file('c.jpg', 'image/jpeg')
    ]);
    await waitFor(() => expect(uploadEndVideos).toHaveBeenCalledTimes(1));
    expect(uploadImages).toHaveBeenCalledWith('end', [
      expect.objectContaining({ name: 'a.png' }),
      expect.objectContaining({ name: 'c.jpg' })
    ]);
    expect(uploadEndVideos.mock.calls[0]?.[0].map((f: File) => f.name)).toEqual(['b.mp4']);
  });

  it('refuses anything else with the usual message, uploading nothing', async () => {
    const { uploadImages, uploadEndVideos } = mount();
    dropOnEnd([file('notes.pdf', 'application/pdf'), file('b.mp4', 'video/mp4')]);
    await screen.findByText('Choose a PNG, JPG/JPEG or WebP image.');
    expect(uploadImages).not.toHaveBeenCalled();
    expect(uploadEndVideos).not.toHaveBeenCalled();
  });

  it('does not take a video where the final frame is only a picture', async () => {
    const { uploadEndVideos } = mount({}, false);
    dropOnEnd([file('b.mp4', 'video/mp4')]);
    await screen.findByText('Choose a PNG, JPG/JPEG or WebP image.');
    expect(uploadEndVideos).not.toHaveBeenCalled();
  });
});

describe('helpers', () => {
  it('formats durations', () => {
    expect(formatVideoDuration(0)).toBe('0:00');
    expect(formatVideoDuration(59.6)).toBe('1:00');
    expect(formatVideoDuration(null)).toBe('—');
  });
  it('knows a supported video', () => {
    expect(isSupportedVideoFile({ name: 'a.MP4', type: 'video/mp4' })).toBe(true);
    expect(isSupportedVideoFile({ name: 'a.png', type: 'image/png' })).toBe(false);
    expect(isSupportedVideoFile({ name: 'a.mp4', type: 'image/png' })).toBe(false);
  });
});

describe('a new launch draft (FR-003)', () => {
  const R2 = '30000000-0000-4000-8000-0000000000b1';
  const DRIVE = '30000000-0000-4000-8000-0000000000b2';
  const draft = (catalog: Record<string, unknown>) => ({
    catalog: { productCount: 100, ...catalog }
  });
  beforeEach(() => {
    rememberSpaceBackend(R2, 'r2');
    rememberSpaceBackend(DRIVE, 'drive');
  });

  it('starts the tail on a video when the space ends with one', async () => {
    readDefaults.mockResolvedValue({ endKind: 'video' } as never);
    const next = await withSpaceEndKind(R2, draft({ restitchEnabled: true }) as never);
    expect((next as never as { catalog: { restitchTail?: string } }).catalog.restitchTail).toBe(
      'video'
    );
  });

  it('leaves the draft alone for a picture space, a switched-off re-stitch or a tail already set', async () => {
    const PICTURE = '30000000-0000-4000-8000-0000000000b3';
    rememberSpaceBackend(PICTURE, 'r2');
    readDefaults.mockResolvedValue({} as never);
    const plain = draft({ restitchEnabled: true });
    expect(await withSpaceEndKind(PICTURE, plain as never)).toBe(plain);
    readDefaults.mockResolvedValue({ endKind: 'video' } as never);
    const off = draft({ restitchEnabled: false });
    expect(await withSpaceEndKind(R2, off as never)).toBe(off);
    const set = draft({ restitchEnabled: true, restitchTail: 'video' });
    expect(await withSpaceEndKind(R2, set as never)).toBe(set);
    const onDrive = draft({ restitchEnabled: true });
    expect(await withSpaceEndKind(DRIVE, onDrive as never)).toBe(onDrive);
  });

  it('follows settings changed during the visit, and does not remember a failed read', async () => {
    const SPACE = '30000000-0000-4000-8000-0000000000b4';
    rememberSpaceBackend(SPACE, 'r2');
    const fresh = () => draft({ restitchEnabled: true }) as never;
    const tail = async () =>
      ((await withSpaceEndKind(SPACE, fresh())) as { catalog: { restitchTail?: string } }).catalog
        .restitchTail;
    // The first read of the visit fails: it is asked again, not taken for a picture.
    vi.useFakeTimers();
    try {
      readDefaults.mockRejectedValueOnce(new Error('offline'));
      readDefaults.mockResolvedValue({ endKind: 'video' } as never);
      const first = tail();
      await vi.advanceTimersByTimeAsync(2_000);
      expect(await first).toBe('video');
    } finally {
      vi.useRealTimers();
    }
    readDefaults.mockRejectedValueOnce(new Error('offline'));
    expect(await tail()).toBe('video');
    readDefaults.mockResolvedValue({} as never);
    expect(await tail()).toBeUndefined();
  });
});
