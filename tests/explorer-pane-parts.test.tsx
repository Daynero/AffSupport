// @vitest-environment jsdom
import React, { useState } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { teamApi } from '../apps/web/src/api/team';
import { PaneChosen, type ChosenItem } from '../apps/web/src/team/explorer/PaneChosen';
import { PaneFold } from '../apps/web/src/team/explorer/PaneFold';
import { usePanePlayer } from '../apps/web/src/team/explorer/usePanePlayer';

/** What the side panel of the files is made of: the chosen, the player, the folded lines. */

beforeEach(() => {
  // jsdom plays nothing.
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockReturnValue(undefined);
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockReturnValue(undefined);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const items = (count: number): ChosenItem[] =>
  Array.from({ length: count }, (_, index) => ({
    id: `id-${index}`,
    name: `file-${index}.png`,
    kind: 'image',
    sizeBytes: 100,
    mimeType: 'image/png'
  }));

describe('what is chosen, one by one', () => {
  function Chosen({ start }: { start: ChosenItem[] }) {
    const [left, setLeft] = useState(start);
    return (
      <PaneChosen
        items={left}
        picture={picture}
        onRemove={item => setLeft(all => all.filter(other => other.id !== item.id))}
      />
    );
  }
  const picture = vi.fn((_item: ChosenItem) => null);
  const cross = (index: number) =>
    screen.getByRole('button', { name: `Remove file-${index}.png from selection` });

  it('lets one go by its cross, and the focus goes to the next, then to the one before', () => {
    render(<Chosen start={items(3)} />);
    cross(1).focus();
    fireEvent.click(cross(1));
    expect(screen.getAllByRole('listitem')).toHaveLength(2);
    expect(document.activeElement).toBe(cross(2));
    fireEvent.click(cross(2));
    expect(document.activeElement).toBe(cross(0));
  });

  it('draws hundreds as they are scrolled to, and draws none of them again for one let go', () => {
    const seen: (() => void)[] = [];
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        constructor(call: (entries: { isIntersecting: boolean }[]) => void) {
          seen.push(() => call([{ isIntersecting: true }]));
        }
        observe() {}
        disconnect() {}
      }
    );
    render(<Chosen start={items(400)} />);
    const lines = () => document.querySelectorAll('.team-explorer-pane-chosen-line').length;
    expect(lines()).toBe(60);
    act(() => seen.at(-1)!());
    expect(lines()).toBe(120);
    picture.mockClear();
    fireEvent.click(cross(5));
    // Only the line that came in at the end is new.
    expect(lines()).toBe(120);
    expect(picture).toHaveBeenCalledTimes(1);
  });
});

describe('a video in its card', () => {
  const media = (id: string) =>
    ({ kind: 'media', rangeUrl: `https://files.test/${id}.mp4`, mimeType: 'video/mp4' }) as never;

  function Card({ id, onOpen }: { id: string; onOpen: () => void }) {
    const player = usePanePlayer({
      teamId: 'team',
      materialId: id,
      enabled: true,
      picture: <i>picture</i>,
      onOpen
    });
    return (
      <>
        {player.player ?? <button onClick={player.onPlay}>Play</button>}
        <button onClick={player.onOpen}>Full screen</button>
      </>
    );
  }
  const video = () => document.querySelector('video');

  it('plays at a press, and another file or the whole screen stops it', async () => {
    const ask = vi
      .spyOn(teamApi, 'previewMaterial')
      .mockImplementation(async (_team, id) => media(id));
    const onOpen = vi.fn();
    const { rerender } = render(<Card id="a" onOpen={onOpen} />);
    // Nothing is asked for until it is wanted.
    expect(ask).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Play' }));
    await waitFor(() => expect(video()?.getAttribute('src')).toBe('https://files.test/a.mp4'));
    rerender(<Card id="b" onOpen={onOpen} />);
    expect(video()).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Play' }));
    await waitFor(() => expect(video()?.getAttribute('src')).toBe('https://files.test/b.mp4'));
    fireEvent.click(screen.getByRole('button', { name: 'Full screen' }));
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(video()).toBeNull();
  });

  it('leaves what cannot be played here to the viewer', async () => {
    vi.spyOn(teamApi, 'previewMaterial').mockResolvedValue({ kind: 'unsupported' } as never);
    const onOpen = vi.fn();
    render(<Card id="a" onOpen={onOpen} />);
    fireEvent.click(screen.getByRole('button', { name: 'Play' }));
    await waitFor(() => expect(onOpen).toHaveBeenCalledTimes(1));
  });

  it('says that it did not load, and tries again when asked', async () => {
    const ask = vi
      .spyOn(teamApi, 'previewMaterial')
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValue(media('a'));
    render(<Card id="a" onOpen={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Play' }));
    const alert = await screen.findByRole('alert');
    fireEvent.click(alert.querySelector('button')!);
    await waitFor(() => expect(video()?.getAttribute('src')).toBe('https://files.test/a.mp4'));
    expect(ask).toHaveBeenCalledTimes(2);
  });
});

describe('a line of the card', () => {
  const line = () => screen.getByRole('button', { name: /Note/ });

  it('says in short what is in it, and opens under itself', () => {
    render(
      <PaneFold title="Note" summary="in short">
        the whole of it
      </PaneFold>
    );
    expect(line().textContent).toContain('in short');
    expect(line().getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByText('the whole of it')).toBeNull();
    fireEvent.click(line());
    expect(line().getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText('the whole of it')).toBeTruthy();
  });

  it('is open by itself while something in it waits, and can still be closed', () => {
    render(
      <PaneFold title="Note" startsOpen>
        words not saved
      </PaneFold>
    );
    expect(screen.getByText('words not saved')).toBeTruthy();
    fireEvent.click(line());
    expect(screen.queryByText('words not saved')).toBeNull();
  });

  it('has no line where what is inside is short enough to stand by itself', () => {
    render(
      <PaneFold title="Note" folds={false}>
        <button>Add a note</button>
      </PaneFold>
    );
    expect(screen.getAllByRole('button')).toHaveLength(1);
  });
});
