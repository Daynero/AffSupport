// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ThumbnailSession } from '@video-compressor/shared';
import type { LaunchCardSummary } from '../apps/web/src/api/launch-card-creatives';
import { withCardCreatives } from '../apps/web/src/api/launch-card-creatives';

/*
 * Owner, 2026-12-04: a launch's creatives as pictures on its card (one row, sideways scroll),
 * larger and square inside a finished launch, and a video's frames under the pointer wherever a
 * launch shows them — the source files from the explorer, as the explorer draws them.
 */

const session: ThumbnailSession = {
  teamId: '62000000-0000-4000-8000-000000000001',
  endpoint: 'https://files.example',
  token: 't',
  expiresAt: '2099-01-01T00:00:00Z'
} as unknown as ThumbnailSession;
vi.mock('../apps/web/src/team/explorer/useThumbnailSession', async original => ({
  ...(await original<typeof import('../apps/web/src/team/explorer/useThumbnailSession')>()),
  useThumbnailSession: () => session
}));
const { teamApi } = await import('../apps/web/src/api/team');
const { LaunchCard } = await import('../apps/web/src/team/launches/LaunchCard');
const { LaunchCreativeThumbnail } =
  await import('../apps/web/src/team/launches/LaunchCreativeList');

const ids = [
  '62000000-0000-4000-8000-0000000000a1',
  '62000000-0000-4000-8000-0000000000a2',
  '62000000-0000-4000-8000-0000000000a3'
];
function summary(patch: Partial<LaunchCardSummary> = {}): LaunchCardSummary {
  return {
    id: 'launch-one',
    version: '1',
    launchDate: null,
    offer: 'Offer',
    social: 'g1',
    creativeAlias: 'TR_32',
    method: 'catalog',
    workStatus: 'todo',
    assigneeId: null,
    budgets: [],
    generationState: null,
    ...patch
  };
}
beforeEach(() => {
  localStorage.setItem('language', 'en');
  vi.spyOn(teamApi, 'thumbnailUrl').mockImplementation((_s, id) => `https://pic.example/${id}`);
  vi.spyOn(teamApi, 'spriteUrl').mockImplementation((_s, id) => `https://sprite.example/${id}`);
});
afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
});

it('shows the creatives as one row of pictures on the card; a press opens the launch', () => {
  const onOpen = vi.fn();
  const { container } = render(
    <LaunchCard
      teamId={session.teamId}
      value={summary({ creativeMaterialIds: ids, creativeCount: 5, creativeKind: 'video' })}
      onOpen={onOpen}
    />
  );
  const row = container.querySelector('ul.launch-creative-tiles.launch-card-creatives')!;
  const pictures = [...row.querySelectorAll('li.launch-card-creative img')];
  expect(pictures.map(img => img.getAttribute('src'))).toEqual(
    ids.map(id => `https://pic.example/${id}`)
  );
  // Five creatives, three named: the rest are counted, not drawn.
  expect(row.querySelector('.launch-card-creatives-more')?.textContent).toBe('+2');
  // A video's frames wait under each picture for the pointer.
  expect(row.querySelectorAll('.team-explorer-tile-frames')).toHaveLength(3);
  fireEvent.click(row.querySelector('li.launch-card-creative')!);
  expect(onOpen).toHaveBeenCalledOnce();
});

it('draws no row without the space or the files, and no frames on pictures of stills', () => {
  const { container, rerender } = render(
    <LaunchCard value={summary({ creativeMaterialIds: ids })} onOpen={vi.fn()} />
  );
  expect(container.querySelector('.launch-card-creatives')).toBeNull();
  rerender(<LaunchCard teamId={session.teamId} value={summary()} onOpen={vi.fn()} />);
  expect(container.querySelector('.launch-card-creatives')).toBeNull();
  rerender(
    <LaunchCard
      teamId={session.teamId}
      value={summary({ creativeMaterialIds: ids, creativeKind: 'image' })}
      onOpen={vi.fn()}
    />
  );
  expect(container.querySelectorAll('.launch-card-creative img')).toHaveLength(3);
  expect(container.querySelector('.team-explorer-tile-frames')).toBeNull();
});

it('gives a settings thumbnail the video frames under the pointer, and a square one when asked', () => {
  const { container } = render(
    <LaunchCreativeThumbnail
      thumbnailUrl="https://pic.example/a"
      spriteUrl="https://sprite.example/a"
      kind="video"
      disabled={false}
      square
      onPreview={vi.fn()}
    />
  );
  expect(container.querySelector('.launch-creative-thumbnail.is-square')).toBeTruthy();
  expect(container.querySelector('.team-explorer-tile-frames')).toBeTruthy();
});

it('reads the card files from the list: ids only, unique, at most 24', () => {
  const many = Array.from(
    { length: 30 },
    (_, i) => `62000000-0000-4000-8000-${String(i).padStart(12, '0')}`
  );
  const parsed = withCardCreatives(summary(), {
    creativeMaterialIds: [ids[0], ids[0], 'not-an-id', 7, ...many]
  });
  expect(parsed?.creativeMaterialIds?.[0]).toBe(ids[0]);
  expect(parsed?.creativeMaterialIds).toHaveLength(24);
  expect(new Set(parsed?.creativeMaterialIds).size).toBe(24);
  expect(withCardCreatives(summary(), {}).creativeMaterialIds).toBeUndefined();
});

it('gives an R2 video read by id its frames, though the read does not say they are made', async () => {
  // Next, 2026-12-04: the card's files come from `materials/read`, whose snapshot carries the
  // content but not `thumbnailReady`; the picture showed, the frames under the pointer did not.
  const space = await import('../apps/web/src/api/space-storage');
  vi.mocked(teamApi.thumbnailUrl).mockRestore();
  vi.mocked(teamApi.spriteUrl).mockRestore();
  space.rememberSpaceBackend(session.teamId, 'r2');
  space.rememberSpaceMaterials(
    session.teamId,
    ids.map((id, index) => ({ id, contentId: `${'c'.repeat(63)}${index}`, mimeType: 'video/mp4' }))
  );
  try {
    const { container } = render(
      <LaunchCard
        teamId={session.teamId}
        value={summary({ creativeMaterialIds: ids, creativeKind: 'video' })}
        onOpen={vi.fn()}
      />
    );
    expect(container.querySelectorAll('li.launch-card-creative img')).toHaveLength(3);
    expect(container.querySelectorAll('.team-explorer-tile-frames')).toHaveLength(3);
  } finally {
    space.clearSpaceStorageCaches();
  }
});
