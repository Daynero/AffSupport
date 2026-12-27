// @vitest-environment jsdom
import React, { useRef, useState } from 'react';
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { teamApi } from '../apps/web/src/api/team';
import { PaneChosen, type ChosenItem } from '../apps/web/src/team/explorer/PaneChosen';
import { PaneFold } from '../apps/web/src/team/explorer/PaneFold';
import { useDescribed } from '../apps/web/src/team/explorer/usePaneSubject';
import { useQuietVideo } from '../apps/web/src/team/preview/useQuietVideo';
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

describe('what the panel acts on', () => {
  const [a, b, c] = items(3) as [ChosenItem, ChosenItem, ChosenItem];
  const subject = (checked: ChosenItem[], focused: ChosenItem | null) => {
    const hook = renderHook(props => useDescribed(props.checked, props.focused), {
      initialProps: { checked, focused }
    });
    return {
      ids: () => hook.result.current.map(item => item.id),
      now: (next: ChosenItem[], focus: ChosenItem | null) =>
        hook.rerender({ checked: next, focused: focus })
    };
  };

  it('is the file ticked by its box, not the thing that has the focus', () => {
    const it = subject([], a);
    expect(it.ids()).toEqual([a.id]);
    it.now([b], a);
    expect(it.ids()).toEqual([b.id]);
  });

  it('is what is still ticked after a cross, with the focus on a third', () => {
    const it = subject([a, b], c);
    expect(it.ids()).toEqual([a.id, b.id]);
    it.now([b], c);
    expect(it.ids()).toEqual([b.id]);
  });

  it('goes on with the arrows', () => {
    const it = subject([b], a);
    const same = [b];
    it.now(same, a);
    it.now(same, c);
    expect(it.ids()).toEqual([c.id]);
  });
});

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

describe('one video at a time', () => {
  function Stage({ name }: { name: string }) {
    const stage = useRef<HTMLDivElement>(null);
    const video = useRef<HTMLVideoElement>(null);
    useQuietVideo(stage, video);
    return (
      <div ref={stage} className="team-preview-stage">
        <video ref={video} data-testid={name} />
      </div>
    );
  }

  it('pauses the card under the viewer, and the card never pauses the viewer', () => {
    vi.spyOn(Element.prototype, 'getClientRects').mockReturnValue([{}] as never);
    const paused: string[] = [];
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(function (this: Element) {
      paused.push(this.getAttribute('data-testid')!);
    });
    const { rerender } = render(<Stage name="card" />);
    fireEvent.play(screen.getByTestId('card'));
    expect(paused).toEqual([]);
    rerender(
      <>
        <Stage name="card" />
        <div role="dialog">
          <Stage name="viewer" />
        </div>
      </>
    );
    fireEvent.play(screen.getByTestId('viewer'));
    expect(paused).toEqual(['card']);
    // It was still loading when the viewer opened.
    fireEvent.play(screen.getByTestId('card'));
    expect(paused).toEqual(['card', 'card']);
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
