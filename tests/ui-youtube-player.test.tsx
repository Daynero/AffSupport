// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  YOUTUBE_EMBED_ORIGIN,
  YouTubePlayer,
  playerStateOf,
  youTubeEmbedUrl
} from '../apps/web/src/components/ui/YouTubePlayer';

const ID = 'M7lc1UVf-VE';

beforeEach(() => {
  window.localStorage.setItem('language', 'en');
});
afterEach(cleanup);

const player = () => (
  <YouTubePlayer
    youtubeId={ID}
    title="Explorer"
    playLabel="Play: Explorer"
    fallbackLabel="Open on YouTube"
  />
);

describe('YouTubePlayer', () => {
  it('asks nothing of YouTube\u2019s player before the press: a poster and a button', () => {
    render(
      <YouTubePlayer
        youtubeId={ID}
        title="Explorer"
        playLabel="Play: Explorer"
        fallbackLabel="Open on YouTube"
      />
    );
    expect(document.querySelector('iframe')).toBeNull();
    const poster = document.querySelector('img');
    expect(poster?.getAttribute('src')).toBe(`https://i.ytimg.com/vi/${ID}/hqdefault.jpg`);
    expect(screen.getByRole('button')).toBeTruthy();
  });

  it('puts the privacy-enhanced embed in its place on the press, playing', () => {
    render(
      <YouTubePlayer
        youtubeId={ID}
        title="Explorer"
        playLabel="Play: Explorer"
        fallbackLabel="Open on YouTube"
      />
    );
    fireEvent.click(screen.getByRole('button'));
    const frame = document.querySelector('iframe');
    expect(frame).not.toBeNull();
    const src = new URL(frame!.getAttribute('src')!);
    expect(src.origin).toBe(YOUTUBE_EMBED_ORIGIN);
    expect(src.pathname).toBe(`/embed/${ID}`);
    expect(src.searchParams.get('enablejsapi')).toBe('1');
    expect(src.searchParams.get('autoplay')).toBe('1');
    expect(src.searchParams.get('rel')).toBe('0');
    expect(src.searchParams.get('origin')).toBe(window.location.origin);
  });

  it('plays without a press of its own when the press was made on a list', () => {
    render(
      <YouTubePlayer
        youtubeId={ID}
        title="Explorer"
        playLabel="Play: Explorer"
        fallbackLabel="Open on YouTube"
        startNow
      />
    );
    expect(document.querySelector('iframe')?.getAttribute('src')).toContain(`/embed/${ID}`);
  });

  it('reports the start and the end from the player\u2019s messages, and only from YouTube', () => {
    const started = vi.fn();
    const ended = vi.fn();
    render(
      <YouTubePlayer
        youtubeId={ID}
        title="Explorer"
        playLabel="Play: Explorer"
        fallbackLabel="Open on YouTube"
        onStarted={started}
        onEnded={ended}
      />
    );
    fireEvent.click(screen.getByRole('button'));
    const source = document.querySelector('iframe')!.contentWindow;
    const say = (data: unknown, origin = YOUTUBE_EMBED_ORIGIN) =>
      act(() => {
        window.dispatchEvent(new MessageEvent('message', { data, origin, source }));
      });
    say(JSON.stringify({ event: 'onStateChange', info: 0 }), 'https://evil.example');
    expect(ended).not.toHaveBeenCalled();
    say(JSON.stringify({ event: 'infoDelivery', info: { playerState: 1 } }));
    expect(started).toHaveBeenCalledTimes(1);
    say(JSON.stringify({ event: 'onStateChange', info: 0 }));
    expect(ended).toHaveBeenCalledTimes(1);
  });

  it('tells where the player is, from messages that carry only what changed', () => {
    const progress = vi.fn();
    const ended = vi.fn();
    render(
      <YouTubePlayer
        youtubeId={ID}
        title="Explorer"
        playLabel="Play: Explorer"
        fallbackLabel="Open on YouTube"
        onProgress={progress}
        onEnded={ended}
      />
    );
    fireEvent.click(screen.getByRole('button'));
    const source = document.querySelector('iframe')!.contentWindow;
    const say = (data: object) =>
      act(() => {
        window.dispatchEvent(
          new MessageEvent('message', {
            data: JSON.stringify(data),
            origin: YOUTUBE_EMBED_ORIGIN,
            source
          })
        );
      });
    say({ event: 'infoDelivery', info: { playerState: 1 } });
    expect(progress).not.toHaveBeenCalled();
    say({ event: 'infoDelivery', info: { currentTime: 0.2, duration: 30 } });
    say({ event: 'infoDelivery', info: { volume: 100 } });
    say({ event: 'infoDelivery', info: { currentTime: 0.5 } });
    say({ event: 'onStateChange', info: 0 });
    expect(progress.mock.calls.map(([sample]) => sample)).toEqual([
      { time: 0.2, duration: 30, state: 1 },
      { time: 0.5, duration: 30, state: 1 },
      { time: 0.5, duration: 30, state: 0 }
    ]);
    // Played again in the same frame: its end is an end again.
    say({ event: 'onStateChange', info: 0 });
    expect(ended).toHaveBeenCalledTimes(1);
    say({ event: 'onStateChange', info: 1 });
    say({ event: 'onStateChange', info: 0 });
    expect(ended).toHaveBeenCalledTimes(2);
  });

  it('still plays when only the poster cannot be fetched', () => {
    render(player());
    fireEvent.error(document.querySelector('img')!);
    expect(document.querySelector('img')).toBeNull();
    expect(screen.queryByRole('link')).toBeNull();
    fireEvent.click(screen.getByRole('button'));
    expect(document.querySelector('iframe')).not.toBeNull();
  });
});

describe('a player that will not play', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });
  const pass = (ms: number) => act(() => void vi.advanceTimersByTime(ms));
  const frame = () => document.querySelector('iframe');
  const press = () => fireEvent.click(screen.getByRole('button'));

  it('gives a slow frame its time: the wait for the player starts when it has loaded', () => {
    render(player());
    press();
    pass(20_000);
    expect(frame()).not.toBeNull();
    fireEvent.load(frame()!);
    pass(7_000);
    expect(frame()).not.toBeNull();
    pass(2_000);
    expect(frame()).toBeNull();
  });

  it('is not waited for without end, and another press tries again', () => {
    render(player());
    press();
    pass(31_000);
    expect(frame()).toBeNull();
    expect(screen.getByRole('link').getAttribute('href')).toBe(
      `https://www.youtube.com/watch?v=${ID}`
    );
    press();
    expect(frame()).not.toBeNull();
    expect(screen.queryByRole('link')).toBeNull();
  });

  it('asks a loaded player again until it answers', () => {
    render(player());
    press();
    const source = frame()!.contentWindow!;
    const heard = vi.spyOn(source, 'postMessage').mockImplementation(() => {});
    fireEvent.load(frame()!);
    const asked = () => heard.mock.calls.filter(([text]) => String(text).includes('listening'));
    pass(1_600);
    expect(asked()).toHaveLength(4);
    act(() => {
      window.dispatchEvent(
        new MessageEvent('message', {
          data: '{"event":"onReady"}',
          origin: YOUTUBE_EMBED_ORIGIN,
          source
        })
      );
    });
    pass(20_000);
    expect(asked()).toHaveLength(4);
    expect(frame()).not.toBeNull();
  });

  it('gives the link when YouTube refuses the video', () => {
    render(player());
    press();
    act(() => {
      window.dispatchEvent(
        new MessageEvent('message', {
          data: '{"event":"onError","info":150}',
          origin: YOUTUBE_EMBED_ORIGIN,
          source: frame()!.contentWindow
        })
      );
    });
    expect(frame()).toBeNull();
    expect(screen.getByRole('link')).toBeTruthy();
  });
});

describe('the player\u2019s messages', () => {
  it('reads the state from both message shapes and ignores the rest', () => {
    expect(playerStateOf('{"event":"onStateChange","info":0}')).toBe(0);
    expect(playerStateOf({ event: 'infoDelivery', info: { playerState: 1, currentTime: 3 } })).toBe(
      1
    );
    expect(playerStateOf('{"event":"onReady"}')).toBeNull();
    expect(playerStateOf('not json')).toBeNull();
    expect(youTubeEmbedUrl(ID, 'https://soty.pp.ua')).toContain('youtube-nocookie.com/embed/');
  });
});
