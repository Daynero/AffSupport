// @vitest-environment jsdom
import React, { useRef } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CaptionFix, InsertWord } from '@video-compressor/shared';

/*
 * The shadow subtitles on the strip under the picture: nothing is paid for without a press, a
 * press pays only for what is not translated yet, and nothing of it is written anywhere but its
 * own store.
 */

const mocks = vi.hoisted(() => ({ ask: vi.fn(), available: 50 }));
vi.mock('../apps/web/src/api/team', async original => ({
  ...(await original<object>()),
  invokeTeamFunction: mocks.ask
}));
vi.mock('../apps/web/src/credits/store', () => ({
  useCredits: () => ({ status: { available: mocks.available } }),
  refreshCredits: async () => undefined
}));
vi.mock('../apps/web/src/lib/auto-crossfade', async original => ({
  ...(await original<object>()),
  leaveCopy: vi.fn()
}));

import { primeCellsVisible } from '../apps/web/src/credits/access';
import { loadLanguage } from '../apps/web/src/dictionaries';
import type { MontageClock } from '../apps/web/src/studio/montage/types';
import { Transport } from '../apps/web/src/studio/preview/Transport';
import { chooseShadow, forgetShadowChoice } from '../apps/web/src/studio/shadow/choice';
import { forgetTranslations, translationOf } from '../apps/web/src/studio/shadow/translations';
import { setPrivateCacheScope } from '../apps/web/src/team/private-cache-scope';
import { MemoryStudioDatabase, replaceStudioDatabase } from '../apps/web/src/studio/store/db';

function say(text: string, startMs: number, endMs: number): InsertWord[] {
  const words = text.split(' ');
  const each = (endMs - startMs) / words.length;
  return words.map((word, at) => ({
    text: word.replace('.', ''),
    startMs: Math.round(startMs + each * at),
    endMs: Math.round(startMs + each * (at + 1)),
    ...(word.endsWith('.') ? { after: '.' } : {})
  }));
}
const words = [
  ...say('Merhaba sevgili dostlar.', 0, 2_000),
  ...say('Bugün bir ürün göstereceğim.', 2_100, 4_000),
  ...say('Çok iyi bir ürün.', 4_100, 6_000)
];

function clockAt(start = 0) {
  let now = start;
  const listeners = new Set<() => void>();
  const clock: MontageClock = {
    now: () => now,
    playing: () => false,
    subscribe: listener => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    seek: ms => {
      now = ms;
      for (const listener of listeners) listener();
    },
    play: () => undefined,
    pause: () => undefined
  };
  return clock;
}

interface StripProps {
  clock: MontageClock;
  words?: InsertWord[] | null;
  fixes?: CaptionFix[];
  language?: string | null;
}
function Strip({ clock, words: said = words, fixes, language = 'tr' }: StripProps) {
  const picture = useRef<HTMLDivElement>(null);
  return (
    <>
      <div ref={picture} />
      <Transport
        clock={clock}
        totalMs={6_000}
        picture={picture}
        speech={{ teamId: 'team', flow: 'flow', words: said, fixes, language }}
      />
    </>
  );
}

/** The server: «UK» before every sentence that was asked for. */
const answers = async (_fn: string, body: Record<string, unknown>) => {
  const lines = body.lines as string[];
  return {
    translations: (body.wanted as number[]).map(at => `UK ${lines[at]}`),
    price: body.expectedPrice,
    reused: false
  };
};
const askedFor = (call: number) => {
  const body = mocks.ask.mock.calls[call]![1] as { lines: string[]; wanted: number[] };
  return body.wanted.map(at => body.lines[at]);
};

const toggle = () => screen.getByRole('button', { name: 'Shadow subtitles' });
const offer = () => screen.findByRole('button', { name: /^Translate · 1 credit$/u });
const line = () => document.querySelector('.montage-shadow-part');
/** What a screen reader is told. */
const told = (role: 'status' | 'alert') => screen.queryByRole(role)?.textContent ?? '';
/** Whatever is on its way (storage, the lazy part) has come. */
const settle = () => act(async () => void (await new Promise(done => setTimeout(done, 20))));

let database: MemoryStudioDatabase;
let restore = () => {};
beforeEach(async () => {
  localStorage.clear();
  localStorage.setItem('language', 'en');
  await loadLanguage('en');
  forgetShadowChoice();
  forgetTranslations();
  database = new MemoryStudioDatabase();
  restore = replaceStudioDatabase(database);
  mocks.ask.mockReset().mockImplementation(answers);
  mocks.available = 50;
  primeCellsVisible(true);
});
afterEach(() => {
  cleanup();
  setPrivateCacheScope(null, '');
  restore();
});

async function translated(props: Partial<StripProps> = {}) {
  const clock = props.clock ?? clockAt();
  const view = render(<Strip {...props} clock={clock} />);
  fireEvent.click(toggle());
  fireEvent.click(await offer());
  await waitFor(() => expect(line()?.textContent).toBe('UK Merhaba sevgili dostlar.'));
  return { clock, view };
}

describe('the switch', () => {
  it('is off at first, and remembers that it was on and in which language', async () => {
    const view = render(<Strip clock={clockAt()} />);
    expect(toggle().getAttribute('aria-pressed')).toBe('false');
    expect(document.querySelector('.montage-shadow')).toBeNull();
    fireEvent.click(toggle());
    expect(toggle().getAttribute('aria-pressed')).toBe('true');
    await offer();
    act(() => chooseShadow({ language: 'es' }));
    view.unmount();

    forgetShadowChoice();
    render(<Strip clock={clockAt()} />);
    expect(toggle().getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(await offer());
    await settle();
    expect(mocks.ask.mock.calls[0]![1]).toMatchObject({ language: 'es' });
  });

  it('spends nothing by itself: found on, it shows the price and waits for a press', async () => {
    chooseShadow({ on: true });
    render(<Strip clock={clockAt()} />);
    await offer();
    await settle();
    expect(mocks.ask).not.toHaveBeenCalled();
  });

  it('is not there without a bought space, nor the line, even when it was left on', async () => {
    chooseShadow({ on: true });
    primeCellsVisible(false);
    render(<Strip clock={clockAt()} />);
    await settle();
    expect(screen.queryByRole('button', { name: 'Shadow subtitles' })).toBeNull();
    expect(document.querySelector('.montage-shadow')).toBeNull();
    expect(document.body.textContent).not.toMatch(/credit/iu);
  });
});

describe('the line', () => {
  it('follows the video at every seek, in the language it is translated into', async () => {
    const { clock } = await translated();
    expect(line()?.getAttribute('lang')).toBe('uk');
    act(() => clock.seek(4_500));
    expect(line()?.textContent).toBe('UK Çok iyi bir ürün.');
    act(() => clock.seek(2_500));
    expect(line()?.textContent).toBe('UK Bugün bir ürün göstereceğim.');
    act(() => clock.seek(60_000));
    expect(line()).toBeNull();
  });

  it('reads from right to left what is written so', async () => {
    chooseShadow({ language: 'ar' });
    await translated();
    expect(line()?.getAttribute('dir')).toBe('rtl');
  });

  it('is paid for once: after a reload it is there without a button', async () => {
    const { view } = await translated();
    view.unmount();
    forgetTranslations();
    render(<Strip clock={clockAt()} />);
    await waitFor(() => expect(line()?.textContent).toBe('UK Merhaba sevgili dostlar.'));
    expect(screen.queryByRole('button', { name: /^Translate/u })).toBeNull();
    expect(mocks.ask).toHaveBeenCalledTimes(1);
  });

  it('asks for the phrase the person wrote anew and for no other', async () => {
    const { clock, view } = await translated();
    const fixes = [{ startMs: 0, endMs: 2_000, text: 'Merhaba canlar' }];
    view.rerender(<Strip clock={clock} fixes={fixes} />);
    // What is said is read until it is translated; the rest stays translated.
    expect(line()?.textContent).toBe('Merhaba canlar.');
    fireEvent.click(await screen.findByRole('button', { name: 'Translate the rest · 1 credit' }));
    await waitFor(() => expect(line()?.textContent).toBe('UK Merhaba canlar.'));
    expect(askedFor(1)).toEqual(['Merhaba canlar.']);
    // Put back, it is the sentence that was paid for already.
    view.rerender(<Strip clock={clock} />);
    expect(line()?.textContent).toBe('UK Merhaba sevgili dostlar.');
    expect(mocks.ask).toHaveBeenCalledTimes(2);
  });

  it('keeps the price in its place while a corrected phrase is looked up', async () => {
    const clock = clockAt();
    const view = render(<Strip clock={clock} />);
    fireEvent.click(toggle());
    await offer();
    const place = document.querySelector('.montage-shadow-offer');
    view.rerender(
      <Strip clock={clock} fixes={[{ startMs: 0, endMs: 2_000, text: 'Merhaba canlar' }]} />
    );
    expect(document.querySelector('.montage-shadow-offer')).toBe(place);
    expect(place?.querySelector('button')?.disabled).toBe(true);
    await waitFor(() => expect(place?.querySelector('button')?.disabled).toBe(false));
  });

  it('says so when one press is not all of it', async () => {
    const long = Array.from({ length: 80 }, (_, at) => ({
      text: `${at}${'a'.repeat(199)}`,
      startMs: at * 2_000,
      endMs: at * 2_000 + 1_900,
      after: '.'
    }));
    render(<Strip clock={clockAt()} words={long} />);
    fireEvent.click(toggle());
    fireEvent.click(await screen.findByRole('button', { name: /^Translate a part · /u }));
    // The second press takes what is left.
    fireEvent.click(await screen.findByRole('button', { name: /^Translate the rest · /u }));
    await waitFor(() => expect(mocks.ask).toHaveBeenCalledTimes(2));
    expect([...askedFor(0), ...askedFor(1)]).toHaveLength(80);
  });

  it('keeps a translation that came after it was switched off', async () => {
    let answer = () => {};
    mocks.ask.mockImplementation(async (fn: string, body: Record<string, unknown>) => {
      await new Promise<void>(done => (answer = done));
      return answers(fn, body);
    });
    render(<Strip clock={clockAt()} />);
    fireEvent.click(toggle());
    (await offer()).focus();
    fireEvent.click(await offer());
    await waitFor(() => expect(told('status')).toBe('Translating: Ukrainian'));
    // The button went away under the keyboard; the line has it now.
    expect(document.activeElement).toBe(document.querySelector('.montage-shadow'));
    // Another language waits for this one, and it is said which.
    act(() => chooseShadow({ language: 'es' }));
    await settle();
    expect(told('status')).toBe('Translating: Ukrainian');
    expect(screen.queryByRole('button', { name: /^Translate/u })).toBeNull();
    act(() => chooseShadow({ language: 'uk' }));
    await waitFor(() => expect(mocks.ask).toHaveBeenCalled());
    fireEvent.click(toggle());
    expect(document.querySelector('.montage-shadow')).toBeNull();
    answer();
    await settle();
    fireEvent.click(toggle());
    await waitFor(() => expect(line()?.textContent).toBe('UK Merhaba sevgili dostlar.'));
    expect(mocks.ask).toHaveBeenCalledTimes(1);
  });

  it('says what went wrong and offers the same again', async () => {
    mocks.ask.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    render(<Strip clock={clockAt()} />);
    fireEvent.click(toggle());
    fireEvent.click(await offer());
    await waitFor(() => expect(told('alert')).not.toBe(''));
    expect(line()?.textContent).toBe(told('alert'));
    // It is about the language it was asked in.
    act(() => chooseShadow({ language: 'es' }));
    expect(told('alert')).toBe('');
    act(() => chooseShadow({ language: 'uk' }));
    fireEvent.click(await offer());
    await waitFor(() => expect(line()?.textContent).toBe('UK Merhaba sevgili dostlar.'));
    expect(told('alert')).toBe('');
  });

  it('shows no price when its storage failed once and has it after all', async () => {
    const { view } = await translated();
    view.unmount();
    forgetTranslations();
    vi.spyOn(database, 'get').mockRejectedValueOnce(new Error('STUDIO_STORAGE'));
    render(<Strip clock={clockAt()} />);
    await waitFor(() => expect(line()?.textContent).toBe('UK Merhaba sevgili dostlar.'));
    expect(screen.queryByRole('button', { name: /^Translate/u })).toBeNull();
  });

  it('is kept for the person who paid, not for the one who signed in meanwhile', async () => {
    let answer = () => {};
    mocks.ask.mockImplementation(async (fn: string, body: Record<string, unknown>) => {
      await new Promise<void>(done => (answer = done));
      return answers(fn, body);
    });
    setPrivateCacheScope('payer', '');
    render(<Strip clock={clockAt()} />);
    fireEvent.click(toggle());
    fireEvent.click(await offer());
    await waitFor(() => expect(mocks.ask).toHaveBeenCalled());
    setPrivateCacheScope('other', '');
    answer();
    await settle();
    expect(translationOf('uk', 'Merhaba sevgili dostlar.')).toBeUndefined();
    setPrivateCacheScope('payer', '');
    expect(translationOf('uk', 'Merhaba sevgili dostlar.')).toBe('UK Merhaba sevgili dostlar.');
  });

  it('cannot be asked for what there are no credits for', async () => {
    mocks.available = 0;
    render(<Strip clock={clockAt()} />);
    fireEvent.click(toggle());
    expect(((await offer()) as HTMLButtonElement).disabled).toBe(true);
  });

  it.each([
    ['was not listened to', { words: null }, 'The video has not been listened to yet'],
    ['has no speech', { words: [] }, 'No speech found'],
    ['is in this language already', { language: 'uk' }, 'The video is already in this language']
  ])('says in short when the video %s, and offers nothing', async (_, props, said) => {
    chooseShadow({ on: true });
    render(<Strip clock={clockAt()} {...props} />);
    await waitFor(() => expect(told('status')).toBe(said));
    expect(line()?.textContent).toBe(said);
    await settle();
    expect(screen.queryByRole('button', { name: /^Translate/u })).toBeNull();
  });
});

describe('where it is kept', () => {
  it('is its own store alone: no project and nothing that is copied or exported', async () => {
    const wrote = vi.spyOn(database, 'update');
    await translated();
    await settle();
    expect(await database.list('translations', '')).toHaveLength(3);
    expect(new Set(wrote.mock.calls.map(([store]) => store))).toEqual(new Set(['translations']));
    expect(JSON.stringify({ ...localStorage })).not.toContain('UK ');
  });
});
