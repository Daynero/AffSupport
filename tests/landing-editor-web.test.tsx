// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  applyAnalysis,
  applyTranslation,
  editBlock,
  emptyLandingState,
  landingAnalyzeAsk,
  landingAskPrice,
  landingTranslateAsks,
  type LandingBlock,
  type LandingEditState,
  type LandingMedia,
  type LandingPageMessage,
  type LandingProjectView,
  type LandingSaveRequest,
  type LandingTranslateAsk
} from '@video-compressor/shared';

const mocks = vi.hoisted(() => ({
  save: vi.fn(),
  upload: vi.fn(),
  read: vi.fn(),
  ask: vi.fn(),
  available: 1000
}));

vi.mock('../apps/web/src/landing-editor/api', async importOriginal => ({
  ...(await importOriginal<typeof import('../apps/web/src/landing-editor/api')>()),
  saveProject: (id: string, body: unknown) => mocks.save(id, body),
  uploadMedia: (...args: unknown[]) => mocks.upload(...args),
  readProject: (id: string) => mocks.read(id),
  closeProject: async () => ({ ok: true })
}));
vi.mock('../apps/web/src/credits/store', () => ({
  useCredits: () => ({ status: { available: mocks.available } }),
  refreshCredits: async () => undefined
}));
vi.mock('../apps/web/src/studio/ai/paidStep', async importOriginal => ({
  ...(await importOriginal<typeof import('../apps/web/src/studio/ai/paidStep')>()),
  askPaid: (...args: unknown[]) => mocks.ask(...args)
}));

import { LandingEditor } from '../apps/web/src/landing-editor/LandingEditor';
import { FrameDiff, pageUrl, takeFrameMessage } from '../apps/web/src/landing-editor/frame';
import { LandingSaver } from '../apps/web/src/landing-editor/saver';
import { loadLanguage } from '../apps/web/src/dictionaries';
import { creditsCountKey, translate } from '../apps/web/src/i18n';

const bold = { n: 1, tag: 'b', atom: false };
const block = (id: string, source: string, marks: LandingBlock['marks'] = []): LandingBlock => ({
  id,
  page: 'index.html',
  source,
  marks
});
const blocks = [
  block('b1', 'Лікарка <1>Олена Вигадана</1> радить', [bold]),
  block('b2', 'Засіб Вигадин за 499 грн'),
  block('b3', 'Лише сьогодні')
];
const picture = (id: string, extra: Partial<LandingMedia> = {}): LandingMedia => ({
  id,
  kind: 'image',
  page: 'index.html',
  file: `img/${id}.jpg`,
  sprite: false,
  ...extra
});
const media = [picture('m1'), picture('m2', { kind: 'embed', file: null })];

const analysis = {
  language: 'uk',
  person: {
    value: 'Олена Вигадана',
    forms: { n: 'Олена Вигадана' },
    short: { n: 'Олена' }
  },
  product: { value: 'Вигадин', forms: { n: 'Вигадин' } },
  price: { value: '499 грн', forms: {} },
  oldPrice: null
};
const analysed = () => applyAnalysis(emptyLandingState(), blocks, analysis);

const projectView = (state: LandingEditState): LandingProjectView => ({
  id: 'p1',
  revision: 1,
  name: 'landing.zip',
  previewUrl: 'http://127.0.0.1:4999/secret/',
  pages: ['index.html'],
  blocks,
  media,
  boxes: { m1: [{ v: 1440, w: 800, h: 400, x: 400 }] },
  files: {},
  state
});

const word = (key: Parameters<typeof translate>[1]) => translate('en', key);
const cost = (count: number) => translate('en', creditsCountKey('en', count), { count });

function open(state = analysed(), onReload = vi.fn()) {
  render(
    <LandingEditor
      view={projectView(state)}
      flow="11111111-1111-4111-8111-111111111111"
      connected
      onLeave={vi.fn()}
      onReload={onReload}
    />
  );
  const frame = screen.getByTitle(word('landingEditorFrame')) as HTMLIFrameElement;
  const channel = new URL(frame.src).searchParams.get('soty-channel')!;
  const sent: LandingPageMessage[] = [];
  vi.spyOn(frame.contentWindow!, 'postMessage').mockImplementation(((message: never) => {
    sent.push(message);
  }) as never);
  const say = (data: object, from: { channel?: string; source?: Window | null } = {}) =>
    act(() => {
      window.dispatchEvent(
        new MessageEvent('message', {
          data: { v: 1, channel: from.channel ?? channel, ...data },
          source: from.source === undefined ? frame.contentWindow : from.source
        })
      );
    });
  const renders = () => sent.flatMap(message => (message.type === 'render' ? [message] : []));
  const load = async () => {
    say({ type: 'ready' });
    await waitFor(() => expect(renders()).toHaveLength(1));
    say({
      type: 'rects',
      rects: [
        { id: 'm1', x: 0, y: 0, w: 800, h: 400, visible: true },
        { id: 'm2', x: 0, y: 420, w: 800, h: 400, visible: true }
      ]
    });
    await screen.findByRole('group', { name: word('landingEditorPicture') });
  };
  const type = (blockId: string, text: string) => {
    act(() => frame.focus());
    say({ type: 'focus', blockId, mediaId: null });
    say({ type: 'edit', blockId, text });
  };
  return { frame, channel, sent, renders, say, load, type, onReload };
}

const saves = () => mocks.save.mock.calls.map(call => call[1] as LandingSaveRequest);
const undoButton = () => screen.getByRole('button', { name: word('landingEditorUndo') });

beforeEach(async () => {
  await loadLanguage('en');
  localStorage.setItem('language', 'en');
  mocks.available = 1000;
  let revision = 1;
  mocks.save.mockImplementation(async () => ({ revision: ++revision }));
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1440);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(900);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  mocks.save.mockReset();
  mocks.upload.mockReset();
  mocks.ask.mockReset();
  localStorage.clear();
});

describe('the frame', () => {
  it('is isolated, and its address carries nothing but the page and the channel', () => {
    const { frame, channel } = open();
    expect(frame.getAttribute('sandbox')).toBe('allow-scripts');
    expect(frame.getAttribute('allow')).toBe('');
    expect(frame.getAttribute('referrerpolicy')).toBe('no-referrer');
    expect(frame.src).toBe(pageUrl('http://127.0.0.1:4999/secret/', 'index.html', channel));
  });

  it('listens only to its own window and channel', async () => {
    const { say, renders, frame, channel } = open();
    say({ type: 'ready' }, { source: window });
    say({ type: 'ready' }, { source: null });
    say({ type: 'ready' }, { channel: 'another' });
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(renders()).toHaveLength(0);

    const event = (data: unknown, source: Window | null) =>
      new MessageEvent('message', { data, source });
    const good = { v: 1, channel, type: 'ready' };
    expect(takeFrameMessage(event(good, frame.contentWindow), frame, channel)).toEqual({
      type: 'ready'
    });
    expect(takeFrameMessage(event(good, window), frame, channel)).toBeNull();
    expect(takeFrameMessage(event(good, null), null, channel)).toBeNull();
  });

  it('takes no edit the person did not make', async () => {
    const { say, load } = open();
    await load();
    // Focus is not in the frame: a script of the landing is talking to itself.
    say({ type: 'focus', blockId: 'b3', mediaId: null });
    say({ type: 'edit', blockId: 'b3', text: 'Підміна' });
    expect(undoButton()).toHaveProperty('disabled', true);
  });
});

describe('edits', () => {
  it('sends everything once, then only what changed, and saves one after another', async () => {
    const { load, renders, type } = open();
    await load();
    expect(Object.keys(renders()[0]!.blocks)).toEqual(['b1', 'b2', 'b3']);

    type('b3', 'Лише завтра');
    await waitFor(() => expect(renders()).toHaveLength(2));
    expect(Object.keys(renders()[1]!.blocks)).toEqual(['b3']);
    await waitFor(() => expect(saves()).toHaveLength(1), { timeout: 3000 });
    expect(saves()[0]!.revision).toBe(1);
    expect(JSON.stringify(saves()[0]!.state)).toContain('Лише завтра');

    fireEvent.keyDown(window, { key: 'z', metaKey: true });
    await waitFor(() => expect(renders()).toHaveLength(3));
    expect(Object.keys(renders()[2]!.blocks)).toEqual(['b3']);
    await waitFor(() => expect(saves()).toHaveLength(2), { timeout: 3000 });
    expect(saves()[1]!.revision).toBe(2);
    expect(JSON.stringify(saves()[1]!.state)).not.toContain('Лише завтра');
  });

  it('replaces a price in the whole landing as one step', async () => {
    const { load, renders } = open();
    await load();
    fireEvent.change(screen.getByLabelText(word('landingEditorNewPrice')), {
      target: { value: '777 грн' }
    });
    fireEvent.submit(screen.getByLabelText(word('landingEditorNewPrice')).closest('form')!);
    await waitFor(() => expect(renders()).toHaveLength(2));
    expect(JSON.stringify(renders()[1]!.blocks)).toContain('777 грн');
    fireEvent.click(undoButton());
    expect(undoButton()).toHaveProperty('disabled', true);
  });

  it('says when the landing was changed elsewhere, and offers the fresh one', async () => {
    mocks.save.mockRejectedValue(new Error('REVISION_CONFLICT'));
    const { load, type, onReload } = open();
    await load();
    type('b3', 'Лише завтра');
    expect(
      await screen.findByText(word('landingEditorConflict'), {}, { timeout: 3000 })
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: word('landingEditorReload') }));
    expect(onReload).toHaveBeenCalledOnce();
  });

  it('writes the newest state only, never two at a time', async () => {
    vi.useFakeTimers();
    try {
      const answers: (() => void)[] = [];
      let revision = 5;
      const send = vi.fn(
        (_: LandingSaveRequest) =>
          new Promise<{ revision: number }>(resolve =>
            answers.push(() => resolve({ revision: ++revision }))
          )
      );
      const saver = new LandingSaver(5, send, () => {});
      const state = (language: string) => ({ ...emptyLandingState(), languages: [language] });
      saver.change({ state: state('uk') });
      await vi.advanceTimersByTimeAsync(700);
      saver.change({ state: state('de') });
      saver.change({ state: state('pl') });
      await vi.advanceTimersByTimeAsync(700);
      expect(send).toHaveBeenCalledTimes(1);
      answers[0]!();
      await vi.advanceTimersByTimeAsync(10);
      expect(send).toHaveBeenCalledTimes(2);
      expect(send.mock.calls[1]![0]).toMatchObject({ revision: 6, state: { languages: ['pl'] } });
      expect(saver.dirty).toBe(true);
      answers[1]!();
      await vi.advanceTimersByTimeAsync(10);
      expect(saver.dirty).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('pictures', () => {
  const tools = () => screen.getByRole('group', { name: word('landingEditorPicture') });
  const slider = () => within(tools()).getByRole('slider');

  it('changes the size as one step, and a double click gives the original back', async () => {
    const { load, renders } = open();
    await load();
    expect(within(tools()).queryByRole('button', { name: word('landingEditorReset') })).toBeNull();

    for (let press = 0; press < 5; press += 1) fireEvent.keyDown(slider(), { key: 'ArrowRight' });
    await waitFor(() => expect(renders().at(-1)!.css).toContain('m1'));
    fireEvent.click(undoButton());
    expect(undoButton()).toHaveProperty('disabled', true);
    await waitFor(() => expect(renders().at(-1)!.css).toBe(''));

    fireEvent.keyDown(slider(), { key: 'End' });
    expect(within(tools()).getByText('300 %')).toBeTruthy();
    fireEvent.doubleClick(slider());
    expect(within(tools()).getByText('100 %')).toBeTruthy();
  });

  it('gives a player no download and no size until a video takes its place', async () => {
    const { load } = open();
    await load();
    const player = screen.getByRole('group', { name: word('landingEditorPlayer') });
    expect(
      within(player).queryByRole('button', { name: word('landingEditorDownload') })
    ).toBeNull();
    expect(within(player).queryByRole('slider')).toBeNull();
    expect(within(player).getByRole('button', { name: word('landingEditorReplace') })).toBeTruthy();
  });

  it('shows a dropped picture and resets it', async () => {
    mocks.upload.mockResolvedValue({ file: 'new.png', kind: 'image', poster: null, size: 10 });
    const { load, renders } = open();
    await load();
    const file = new File(['x'], 'new.png', { type: 'image/png' });
    const drop = new Event('drop', { bubbles: true, cancelable: true });
    Object.assign(drop, {
      clientX: 50,
      clientY: 50,
      dataTransfer: { types: ['Files'], files: [file] }
    });
    act(() => void window.dispatchEvent(drop));
    await waitFor(() =>
      expect(renders().at(-1)!.media).toEqual({
        m1: { url: 'http://127.0.0.1:4999/secret/m/new.png', poster: null }
      })
    );
    expect(mocks.upload).toHaveBeenCalledWith('p1', 'm1', file);
    fireEvent.click(within(tools()).getByRole('button', { name: word('landingEditorReset') }));
    await waitFor(() => expect(renders().at(-1)!.media).toEqual({ m1: null }));
    expect(within(tools()).queryByRole('button', { name: word('landingEditorReset') })).toBeNull();
  });

  it('puts nothing over the landing without the outlines', async () => {
    const { load } = open();
    await load();
    fireEvent.click(screen.getByRole('button', { name: word('landingEditorOutline') }));
    expect(screen.queryByRole('group', { name: word('landingEditorPicture') })).toBeNull();
  });
});

describe('paid steps', () => {
  it('names the price of the analysis on its button, before the press', async () => {
    open(emptyLandingState());
    const price = landingAskPrice(landingAnalyzeAsk(blocks)!)!;
    const button = screen.getByRole('button', {
      name: `${word('landingEditorAnalyze')} · ${cost(price)}`
    });
    expect(mocks.ask).not.toHaveBeenCalled();
    mocks.ask.mockResolvedValue({ analysis });
    fireEvent.click(button);
    expect(await screen.findByText(word('landingEditorPerson'))).toBeTruthy();
    expect(mocks.ask.mock.calls[0]![0]).toMatchObject({ fn: 'landing-text', price });
  });

  it('does not ask when there is not enough to pay with', () => {
    mocks.available = 0;
    open(emptyLandingState());
    const button = screen.getByRole('button', {
      name: new RegExp(word('landingEditorAnalyze'), 'u')
    });
    expect(button).toHaveProperty('disabled', true);
  });

  it('names the price of a language in the menu, and opens the language once it is there', async () => {
    open();
    fireEvent.click(screen.getByRole('button', { name: word('landingEditorTranslate') }));
    const price = landingTranslateAsks(analysed(), blocks, 'de').reduce(
      (sum, ask) => sum + landingAskPrice(ask)!,
      0
    );
    // By its text: asking a menu of a hundred languages for roles takes jsdom seconds.
    const german = (await screen.findByText('German')).closest<HTMLElement>('[role="menuitem"]')!;
    expect(german.textContent).toContain(cost(price));

    mocks.ask.mockImplementation(
      async ({ body }: { body: Pick<LandingTranslateAsk, 'blocks'> }) => ({
        translation: {
          blocks: Object.fromEntries(body.blocks.map(({ id, text }) => [id, text])),
          forms: {}
        }
      })
    );
    fireEvent.click(german);
    expect(await screen.findByRole('radio', { name: 'German' })).toBeTruthy();
  }, 20_000);

  it('keeps what a person typed over a translation, and asks only for what is missing', () => {
    const translation = { language: 'de', blocks: { b3: 'Nur heute' }, forms: {} };
    const translated = applyTranslation(analysed(), blocks, translation).state;
    const left = landingTranslateAsks(translated, blocks, 'de');
    expect(left.length).toBeGreaterThan(0);
    expect(JSON.stringify(left)).not.toContain('"b3"');

    const typed = editBlock(translated, blocks[2]!, 'de', 'Nur morgen');
    const again = applyTranslation(typed, blocks, translation).state;
    const diff = new FrameDiff();
    const content = {
      state: again,
      blocks,
      boxes: {},
      files: {},
      language: 'de',
      query: '',
      previewUrl: 'http://127.0.0.1:4999/secret/'
    };
    expect(JSON.stringify(diff.next(content)!.blocks.b3)).toContain('Nur morgen');
    expect(diff.next(content)).toBeNull();
  });
});
