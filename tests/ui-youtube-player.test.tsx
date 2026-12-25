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

  it('falls back to a link to YouTube when the poster cannot be fetched', () => {
    render(
      <YouTubePlayer
        youtubeId={ID}
        title="Explorer"
        playLabel="Play: Explorer"
        fallbackLabel="Open on YouTube"
      />
    );
    fireEvent.error(document.querySelector('img')!);
    const link = screen.getByRole('link');
    expect(link.getAttribute('href')).toBe(`https://www.youtube.com/watch?v=${ID}`);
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
