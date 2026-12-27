// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  changeMedia,
  applyAnalysis,
  applyTranslation,
  editBlock,
  emptyLandingState,
  landingAnalyzeAsk,
  landingAskPrice,
  landingPicturesPrice,
  landingTranslateAsks,
  LANDING_MAX_LANGUAGES,
  LANDING_MEASURE_WIDTHS,
  linkTarget,
  replaceEntity,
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
  openRecent: vi.fn(),
  picture: vi.fn(),
  jpeg: vi.fn(),
  ask: vi.fn(),
  closeProject: vi.fn(),
  openings: vi.fn(() => 0),
  thumbnail: vi.fn(async (): Promise<Blob | null> => null),
  startExport: vi.fn(),
  available: 1000
}));

vi.mock('../apps/web/src/landing-editor/api', async importOriginal => ({
  ...(await importOriginal<typeof import('../apps/web/src/landing-editor/api')>()),
  saveProject: (id: string, body: unknown) => mocks.save(id, body),
  uploadMedia: (...args: unknown[]) => mocks.upload(...args),
  openRecent: (id: string) => mocks.openRecent(id),
  readPicture: (...args: unknown[]) => mocks.picture(...args),
  readThumbnail: () => mocks.thumbnail(),
  openings: () => mocks.openings(),
  startExport: (id: string, request: unknown) => mocks.startExport(id, request),
  readExport: async () => {
    throw new Error('LANDING_NOT_FOUND');
  },
  recentProjects: async () => [],
  closeProject: async (id: string) => {
    mocks.closeProject(id);
    return { ok: true };
  }
}));
// Only the page around the editor asks for the local app.
vi.mock('../apps/web/src/AgentContext', () => ({
  useAgent: () => ({
    connection: 'connected',
    connectedOnce: true,
    capabilities: ['landing-editor-v1'],
    releaseBlocked: false
  }),
  // The one «Reconnect» button asks for it.
  useOptionalAgent: () => ({
    attempt: null,
    connection: 'disconnected',
    reason: null,
    reconnect: vi.fn()
  })
}));
vi.mock('../apps/web/src/landing-editor/pictures', async importOriginal => ({
  ...(await importOriginal<typeof import('../apps/web/src/landing-editor/pictures')>()),
  pictureJpeg: (blob: unknown) => mocks.jpeg(blob)
}));
vi.mock('../apps/web/src/credits/store', () => ({
  useCredits: () => ({ status: { available: mocks.available } }),
  refreshCredits: async () => undefined
}));
vi.mock('../apps/web/src/studio/ai/paidStep', async importOriginal => ({
  ...(await importOriginal<typeof import('../apps/web/src/studio/ai/paidStep')>()),
  askPaid: (...args: unknown[]) => mocks.ask(...args)
}));

import { ToastProvider } from '../apps/web/src/components/toast';
import { LandingEditor } from '../apps/web/src/landing-editor/LandingEditor';
import LandingEditorPage from '../apps/web/src/landing-editor/LandingEditorPage';
import { FrameDiff, pageUrl, takeFrameMessage } from '../apps/web/src/landing-editor/frame';
import { picturesLeft } from '../apps/web/src/landing-editor/pictures';
import { excerpt } from '../apps/web/src/landing-editor/matches';
import { LandingSaver, type SaverCalls } from '../apps/web/src/landing-editor/saver';
import { teamErrorMessageFor } from '../apps/web/src/team/errors';
import { loadLanguage } from '../apps/web/src/dictionaries';
import { creditsCountKey, translate } from '../apps/web/src/i18n';
import { navigateTo } from '../apps/web/src/lib/navigation';
import { primeCellsVisible } from '../apps/web/src/credits/access';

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
/** Nothing of the page is moved. */
const layout = { own: media, spots: [], media: [], placed: {}, free: { free: [], phone: [] } };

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

const projectView = (state: LandingEditState, revision = 1): LandingProjectView => ({
  id: 'p1',
  revision,
  name: 'landing.zip',
  previewUrl: 'http://127.0.0.1:4999/secret/',
  pages: [{ path: 'index.html', title: 'Вигаданий ленд' }],
  links: [],
  blocks,
  media,
  boxes: { m1: [{ v: 1440, w: 800, h: 400, x: 400, m: 2400, a: 0 }] },
  files: {},
  state
});

const word = (key: Parameters<typeof translate>[1]) => translate('en', key);
const cost = (count: number) => translate('en', creditsCountKey('en', count), { count });

const places = (count: number) =>
  translate('en', count === 1 ? 'landingEditorReplaceOne' : 'landingEditorReplaceMany', { count });

/** The words of a page, however they are cut up to be highlighted. */
const readOut = (value: unknown): string =>
  typeof value !== 'object' || value === null
    ? ''
    : Object.entries(value)
        .map(([key, one]) => (key === 't' && typeof one === 'string' ? one : readOut(one)))
        .join('');

/** One page in its frame: what the editor tells it, and a voice for it. */
function stand(frame: HTMLIFrameElement) {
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
  const type = (blockId: string, text: string) => {
    act(() => frame.focus());
    say({ type: 'focus', blockId, mediaId: null });
    say({ type: 'edit', blockId, text });
  };
  return { frame, channel, sent, say, renders, type };
}

/** Text that has the names in a case, so another name needs the AI. */
const cased = [
  block('b1', 'Порада Олени Вигаданої'),
  block('b2', 'Засіб Вигадин за 499 грн'),
  block('b3', 'Лише сьогодні')
];
const casedState = (of = cased) =>
  applyAnalysis(emptyLandingState(), of, {
    ...analysis,
    person: {
      ...analysis.person,
      forms: { n: 'Олена Вигадана', g: 'Олени Вигаданої' }
    }
  });

function open(
  state = analysed(),
  onReload = vi.fn(),
  view = projectView(state),
  wrapper?: typeof ToastProvider
) {
  const onLeave = vi.fn();
  const { unmount } = render(
    <LandingEditor
      teamId="space-1"
      view={view}
      flow="11111111-1111-4111-8111-111111111111"
      connected
      onLeave={onLeave}
      onReload={onReload}
    />,
    { wrapper }
  );
  const frame = screen.getByLabelText(word('landingEditorFrame')) as HTMLIFrameElement;
  const { channel, sent, say, renders, type } = stand(frame);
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
  return { frame, channel, sent, renders, say, load, type, onReload, onLeave, unmount };
}

const saves = () => mocks.save.mock.calls.map(call => call[1] as LandingSaveRequest);
const undoButton = () => screen.getByRole('button', { name: word('landingEditorUndo') });

// A person with a bought space, who is shown the AI steps and their price.
beforeEach(() => primeCellsVisible(true));

beforeEach(async () => {
  await loadLanguage('en');
  localStorage.setItem('language', 'en');
  mocks.available = 1000;
  // jsdom has neither.
  Object.assign(URL, { createObjectURL: () => 'blob:picture', revokeObjectURL: () => undefined });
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
  for (const mock of [mocks.ask, mocks.openRecent, mocks.picture, mocks.jpeg]) mock.mockReset();
  localStorage.clear();
  sessionStorage.clear();
});

const saverCalls = (calls: Partial<SaverCalls>): SaverCalls => ({
  send: vi.fn(),
  read: vi.fn(),
  alone: () => true,
  status: vi.fn(),
  ...calls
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
    say({ type: 'ready' });
    await waitFor(() => expect(renders()).toHaveLength(1));
    const rects = (id: string) => ({
      type: 'rects',
      rects: [{ id, x: 0, y: 0, w: 800, h: 400, visible: true }]
    });
    say(rects('m2'));
    say(rects('m1'), { source: window });
    say(rects('m1'), { source: null });
    say(rects('m1'), { channel: 'another' });
    expect(await screen.findByRole('group', { name: word('landingEditorPlayer') })).toBeTruthy();
    expect(screen.queryByRole('group', { name: word('landingEditorPicture') })).toBeNull();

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
    const theirs = editBlock(analysed(), blocks[2]!, 'uk', 'Їхній текст');
    mocks.openRecent.mockResolvedValue(projectView(theirs, 2));
    const { load, type, onReload } = open();
    await load();
    type('b3', 'Лише завтра');
    expect(
      await screen.findByText(word('landingEditorConflict'), {}, { timeout: 3000 })
    ).toBeTruthy();
    // The landing is shut until it is read again.
    expect(document.querySelector('.landing-editor-work')!.hasAttribute('inert')).toBe(true);
    expect(undoButton()).toHaveProperty('disabled', true);
    // What was typed here has nowhere to go, and it is said before it is gone.
    fireEvent.click(screen.getByRole('button', { name: word('landingEditorReload') }));
    expect(onReload).not.toHaveBeenCalled();
    const question = (await screen.findByText(word('landingEditorReloadTitle'))).closest(
      '[role="alertdialog"], [role="dialog"]'
    ) as HTMLElement;
    fireEvent.click(within(question).getByRole('button', { name: word('landingEditorReload') }));
    expect(onReload).toHaveBeenCalledOnce();
  }, 20_000);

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
      const saver = new LandingSaver(5, saverCalls({ send }));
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

describe('the keys of Undo and Redo', () => {
  it('are the same ones on a layout with other letters', async () => {
    const { load, type } = open();
    await load();
    type('b3', 'Лише завтра');
    const redo = screen.getByRole('button', { name: word('landingEditorRedo') });
    // W of a French keyboard stands where Z does here.
    fireEvent.keyDown(window, { key: 'w', code: 'KeyZ', ctrlKey: true });
    expect(undoButton()).toHaveProperty('disabled', false);
    fireEvent.keyDown(window, { key: 'я', code: 'KeyZ', ctrlKey: true });
    expect(undoButton()).toHaveProperty('disabled', true);
    fireEvent.keyDown(window, { key: 'н', code: 'KeyY', ctrlKey: true });
    expect(redo).toHaveProperty('disabled', true);
    fireEvent.click(undoButton());
    fireEvent.keyDown(window, { key: 'Я', code: 'KeyZ', metaKey: true, shiftKey: true });
    expect(redo).toHaveProperty('disabled', true);
    expect(undoButton()).toHaveProperty('disabled', false);
  });

  it('are another tab’s while the editor is not on screen', async () => {
    const { frame, load, type } = open();
    await load();
    type('b3', 'Лише завтра');
    const panel = frame.closest('.landing-editor')!.parentElement!;
    panel.setAttribute('hidden', '');
    fireEvent.keyDown(window, { key: 'z', code: 'KeyZ', ctrlKey: true });
    panel.removeAttribute('hidden');
    expect(undoButton()).toHaveProperty('disabled', false);
  });
});

describe('saving that goes wrong', () => {
  it('is said until it works again, with a way to try at once', async () => {
    mocks.save.mockRejectedValueOnce(new Error('LANDING_SAVE_FAILED'));
    const { load, type } = open();
    await load();
    type('b3', 'Лише завтра');
    const alert = await screen.findByText(word('landingEditorNotSaved'), {}, { timeout: 3000 });
    fireEvent.click(
      within(alert.closest<HTMLElement>('.landing-editor-alert')!).getByRole('button', {
        name: word('retry')
      })
    );
    await waitFor(() => expect(screen.queryByText(word('landingEditorNotSaved'))).toBeNull());
    expect(saves()).toHaveLength(2);
  });

  const first = analysed();
  const second = editBlock(first, blocks[2]!, 'uk', 'Лише завтра');

  it('takes a lost answer to a save for what it is', async () => {
    const send = vi
      .fn()
      .mockRejectedValueOnce(new Error('REVISION_CONFLICT'))
      .mockResolvedValue({ revision: 9 });
    // The local app writes the fields in an order of its own.
    const stored = Object.fromEntries(
      Object.entries(second).reverse()
    ) as unknown as LandingEditState;
    const read = vi.fn().mockResolvedValue({ revision: 6, state: stored, boxes: {} });
    const saver = new LandingSaver(5, saverCalls({ send, read }));
    saver.change({ state: second });
    const written = saver.flush();
    const third = editBlock(second, blocks[2]!, 'uk', 'Лише зараз');
    saver.change({ state: third });
    expect(await written).toBe(true);
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[1]![0]).toEqual({ revision: 6, state: third });
  });

  it('takes no conflict from a Soty that keeps no words of the pictures', async () => {
    const drawn = { m1: { text: 'Вигадин', language: null } };
    const stored = { ...second, drawn: undefined };
    const send = vi
      .fn()
      .mockRejectedValueOnce(new Error('REVISION_CONFLICT'))
      .mockResolvedValue({ revision: 9 });
    const read = vi.fn().mockResolvedValue({ revision: 6, state: stored, boxes: {} });
    const saver = new LandingSaver(5, saverCalls({ send, read }));
    saver.change({ state: { ...second, drawn } });
    expect(await saver.flush()).toBe(true);
  });

  it('opens a closed landing again and writes there', async () => {
    const send = vi
      .fn()
      .mockRejectedValueOnce(new Error('LANDING_NOT_FOUND'))
      .mockResolvedValue({ revision: 6 });
    const read = vi.fn().mockResolvedValue({ revision: 5, state: first, boxes: {} });
    const saver = new LandingSaver(5, saverCalls({ send, read }));
    saver.change({ state: second });
    expect(await saver.flush()).toBe(true);
    expect(read).toHaveBeenCalledOnce();
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('does not knock for ever at a landing that is gone', async () => {
    vi.useFakeTimers();
    try {
      const send = vi.fn().mockRejectedValue(new Error('LANDING_NOT_FOUND'));
      const read = vi.fn().mockRejectedValue(new Error('LANDING_NOT_FOUND'));
      const status = vi.fn();
      const saver = new LandingSaver(5, saverCalls({ send, read, status }));
      saver.change({ state: second });
      await vi.advanceTimersByTimeAsync(30_000);
      expect(send).toHaveBeenCalledTimes(1);
      expect(status).toHaveBeenLastCalledWith('failed', 'LANDING_NOT_FOUND');
      expect(saver.dirty).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('boxes the local app refuses', () => {
  it('are thrown away, and the edits are saved without them', async () => {
    const send = vi.fn(async (request: LandingSaveRequest) => {
      if (request.boxes) throw new Error('LANDING_STATE_INVALID');
      return { revision: 6 };
    });
    const saver = new LandingSaver(5, saverCalls({ send }));
    saver.change({ state: analysed(), boxes: { m1: [] } });
    expect(await saver.flush()).toBe(true);
    expect(saver.dirty).toBe(false);
    expect(send).toHaveBeenCalledTimes(2);
  });
});

describe('typing that is not finished', () => {
  it('leaves the landing alone when nothing was changed', async () => {
    const { load, type } = open();
    await load();
    type('b1', 'Лікарка <1>Олена Вигадана</1> радить');
    expect(undoButton()).toHaveProperty('disabled', true);
  });

  it('is not lost on the way out of the page or out of the editor', async () => {
    const { frame, load, say, onLeave } = open();
    await load();
    const closing = () => {
      const event = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect(closing()).toBe(false);
    act(() => frame.focus());
    say({ type: 'focus', blockId: 'b3', mediaId: null });
    expect(closing()).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: word('landingEditorLeave') }));
    // The frame lost the focus, and says what was typed.
    say({ type: 'edit', blockId: 'b3', text: 'Лише завтра' });
    await waitFor(() => expect(onLeave).toHaveBeenCalledOnce());
    expect(JSON.stringify(saves().at(-1)!.state)).toContain('Лише завтра');
  });

  it('stops a link of Soty until the landing is saved', async () => {
    const { load, type } = open();
    await load();
    type('b3', 'Лише завтра');
    act(() => navigateTo('/elsewhere'));
    expect(window.location.pathname).not.toBe('/elsewhere');
    await waitFor(() => expect(window.location.pathname).toBe('/elsewhere'));
    expect(saves()).toHaveLength(1);
    window.history.replaceState(null, '', '/');
  });

  it('lets another tab of its space through, and stops on the way to another space', async () => {
    const { load, type } = open();
    await load();
    type('b3', 'Лише завтра');
    // The editor stays mounted under the other tab: there is nothing to ask and nothing to wait.
    act(() => navigateTo('/team/space-1/tasks'));
    expect(window.location.pathname).toBe('/team/space-1/tasks');
    act(() => navigateTo('/team/space-2'));
    expect(window.location.pathname).toBe('/team/space-1/tasks');
    await waitFor(() => expect(window.location.pathname).toBe('/team/space-2'));
    window.history.replaceState(null, '', '/');
  });
});

describe('pictures', () => {
  const tools = () => screen.getByRole('group', { name: word('landingEditorPicture') });
  const slider = () => within(tools()).getByRole('slider');
  /** The frame has drawn the picture this wide. */
  const drawn = (say: (data: object) => void, w: number) =>
    say({ type: 'rects', rects: [{ id: 'm1', x: 0, y: 0, w, h: w / 2, visible: true, own: w }] });

  it('changes the size as one step, and only its button gives the original back', async () => {
    const { load, renders, say } = open();
    await load();
    expect(within(tools()).queryByRole('button', { name: word('landingEditorReset') })).toBeNull();

    for (let press = 0; press < 5; press += 1) fireEvent.keyDown(slider(), { key: 'ArrowRight' });
    await waitFor(() => expect(renders().at(-1)!.css).toContain('m1'));
    fireEvent.click(undoButton());
    expect(undoButton()).toHaveProperty('disabled', true);
    await waitFor(() => expect(renders().at(-1)!.css).toBe(''));

    fireEvent.keyDown(slider(), { key: 'End' });
    drawn(say, 2400);
    expect(await within(tools()).findByText('300 %')).toBeTruthy();
    // Two quick presses are two presses: they once threw the size away.
    fireEvent.doubleClick(slider());
    expect(within(tools()).getByText('300 %')).toBeTruthy();
    const reset = { name: word('landingEditorResetSize') };
    fireEvent.click(within(tools()).getByRole('button', reset));
    drawn(say, 800);
    expect(await within(tools()).findByText('100 %')).toBeTruthy();
    expect(within(tools()).queryByRole('button', reset)).toBeNull();
  });

  it('says the per cent that is seen, not the one that was asked for', async () => {
    const { load, say } = open();
    await load();
    act(() => slider().focus());
    fireEvent.keyDown(slider(), { key: 'Home' });
    // The landing's own rules held the picture at its full width.
    drawn(say, 800);
    expect(await within(tools()).findByText('100 %')).toBeTruthy();
    drawn(say, 80);
    expect(await within(tools()).findByText('10 %')).toBeTruthy();
  });

  it('ends the slider where the picture has no more room', async () => {
    const own = analysed();
    const boxes = { m1: [{ v: 1440, w: 800, h: 400, x: 400, m: 1248, a: 0 }] };
    const { load, say } = open(own, vi.fn(), { ...projectView(own), boxes });
    await load();
    fireEvent.keyDown(slider(), { key: 'End' });
    drawn(say, 1248);
    expect(await within(tools()).findByText('156 %')).toBeTruthy();
    fireEvent.keyDown(slider(), { key: 'ArrowRight' });
    expect(await within(tools()).findByText('156 %')).toBeTruthy();
    expect(Number(slider().getAttribute('max'))).toBeCloseTo(0.28);
  });

  it('keeps the larger size of another screen where this one has no room for it', async () => {
    const own = changeMedia(analysed(), 'm1', { scale: 200 });
    const boxes = { m1: [{ v: 1440, w: 800, h: 400, x: 400, m: 880, a: 0 }] };
    const { load, say } = open(own, vi.fn(), { ...projectView(own), boxes });
    await load();
    drawn(say, 880);
    const undo = () => screen.getByRole('button', { name: word('landingEditorUndo') });
    for (const key of ['ArrowRight', 'End']) fireEvent.keyDown(slider(), { key });
    expect((undo() as HTMLButtonElement).disabled).toBe(true);
    fireEvent.keyDown(slider(), { key: 'ArrowLeft' });
    expect((undo() as HTMLButtonElement).disabled).toBe(false);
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
        m1: { url: 'http://127.0.0.1:4999/secret/m/new.png', poster: null, kind: 'image' }
      })
    );
    expect(mocks.upload).toHaveBeenCalledWith('p1', 'm1', file);
    fireEvent.click(within(tools()).getByRole('button', { name: word('landingEditorReset') }));
    await waitFor(() => expect(renders().at(-1)!.media).toEqual({ m1: null }));
    expect(within(tools()).queryByRole('button', { name: word('landingEditorReset') })).toBeNull();
  });

  it('makes every move of the slider a step of its own, also by Page Up', async () => {
    const { load, say } = open();
    await load();
    fireEvent.keyDown(slider(), { key: 'PageUp' });
    drawn(say, 1000);
    expect(await within(tools()).findByText('125 %')).toBeTruthy();
    // The buttons are drawn anew: a move after that is another step.
    const outline = screen.getByRole('button', { name: word('landingEditorOutline') });
    fireEvent.click(outline);
    fireEvent.click(outline);
    fireEvent.keyDown(slider(), { key: 'PageUp' });
    drawn(say, 1200);
    expect(await within(tools()).findByText('150 %')).toBeTruthy();
    // From the slider itself, which is an input too.
    fireEvent.keyDown(slider(), { key: 'z', metaKey: true });
    drawn(say, 1000);
    expect(await within(tools()).findByText('125 %')).toBeTruthy();
  });

  it.each([
    ['not measured yet', {}],
    ['measured before it was loaded', { m1: [{ v: 1440, w: 0, h: 0, x: 0 }] }]
  ])('sizes a picture %s by what is in sight', async (_, boxes) => {
    const own = analysed();
    const { load, renders, say } = open(own, vi.fn(), { ...projectView(own), boxes });
    await load();
    expect(slider()).toHaveProperty('disabled', false);
    fireEvent.keyDown(slider(), { key: 'PageDown' });
    fireEvent.keyDown(slider(), { key: 'PageDown' });
    drawn(say, 400);
    expect(await within(tools()).findByText('50 %')).toBeTruthy();
    await waitFor(() => expect(renders().at(-1)!.css).toContain('width:min(400px, '));
    await waitFor(() => expect(saves().at(-1)?.boxes).toBeTruthy(), { timeout: 3000 });
    expect(saves().at(-1)!.boxes).toEqual({ m1: [{ v: 1440, w: 800, h: 400, x: 400 }] });
  });

  it('gives a replaced picture the height of its own file', () => {
    const state = { ...analysed(), media: { m1: { file: 'new.png', scale: 50 } } };
    const content = {
      state,
      blocks,
      boxes: { m1: [360, 1440].map(v => ({ v, w: 300, h: 150, x: 150 })) },
      files: {},
      language: 'uk',
      query: '',
      previewUrl: 'http://127.0.0.1:4999/secret/',
      layout
    };
    expect(new FrameDiff().next(content)!.css).toContain('height:auto!important');
    const own = { ...content, state: { ...state, media: { m1: { scale: 50 } } } };
    expect(new FrameDiff().next(own)!.css).not.toContain('height:auto');
  });

  it('takes one file at a time, and Undo stops it without losing Redo', async () => {
    let answer = (_: unknown) => {};
    mocks.upload.mockImplementation(() => new Promise(resolve => (answer = resolve)));
    const { load, type, renders } = open();
    await load();
    type('b3', 'Лише завтра');
    fireEvent.click(undoButton());
    const drop = () => {
      const event = new Event('drop', { bubbles: true, cancelable: true });
      const file = new File(['x'], 'new.png', { type: 'image/png' });
      const dataTransfer = { types: ['Files'], files: [file] };
      Object.assign(event, { clientX: 50, clientY: 50, dataTransfer });
      act(() => void window.dispatchEvent(event));
    };
    drop();
    drop();
    expect(mocks.upload).toHaveBeenCalledOnce();

    fireEvent.click(undoButton());
    await act(async () => answer({ file: 'new.png', kind: 'image', poster: null, size: 10 }));
    expect(JSON.stringify(renders())).not.toContain('new.png');
    const redo = screen.getByRole('button', { name: word('landingEditorRedo') });
    expect(redo).toHaveProperty('disabled', false);
  });

  it('asks about each file once, never about players, sprites or replaced pictures', () => {
    const all = [
      ...media,
      picture('m3', { file: 'img/m1.jpg', kind: 'background' }),
      picture('m4', { sprite: true }),
      picture('m5', { file: null }),
      picture('m6', { kind: 'video' }),
      picture('m7'),
      picture('m8'),
      picture('m9'),
      picture('m10')
    ];
    const state = {
      ...analysed(),
      media: { m7: { file: 'new.png' } },
      // Of m10 it is known from before that it has words, but not which.
      pictures: { m8: false, m9: true, m10: true },
      drawn: { m9: { text: 'Вигадин', language: null } }
    };
    expect(picturesLeft(all, state, new Set())).toEqual([['m1', 'm3'], ['m10']]);
    expect(picturesLeft(all, state, new Set(['m1', 'm3', 'm10']))).toEqual([]);
  });

  const looks = () => `${word('landingEditorCheckPictures')} · ${cost(landingPicturesPrice(1))}`;
  const lookButton = () => screen.queryByRole('button', { name: looks() });
  const renamed = () => replaceEntity(analysed(), 'product', 'Казкин');

  it('offers to check pictures only once something was replaced', async () => {
    open(analysed());
    expect(screen.queryByText(word('landingEditorOldPictures'))).toBeNull();
    cleanup();
    open(renamed());
    expect(screen.getByText(word('landingEditorOldPictures'))).toBeTruthy();
    expect(lookButton()).toBeTruthy();
  });

  it('lists a picture with the old name until another file takes its place', async () => {
    mocks.picture.mockResolvedValue(new Blob(['x']));
    mocks.jpeg.mockResolvedValue('/9j/AAAA');
    const words = { text: 'ВИГАДИН лікує', language: 'uk' };
    mocks.ask.mockResolvedValue({ pictures: { m1: words } });
    mocks.upload.mockResolvedValue({ file: 'new.png', kind: 'image', poster: null, size: 10 });
    const { load, sent } = open(renamed());
    await load();
    expect(within(tools()).queryByText(word('landingEditorDrawnWords'))).toBeNull();
    fireEvent.click(lookButton()!);
    expect(await within(tools()).findByText(word('landingEditorDrawnWords'))).toBeTruthy();
    expect(mocks.ask.mock.calls[0]![0]).toMatchObject({
      price: landingPicturesPrice(1),
      body: { action: 'pictures', words: true, images: [{ id: 'm1', jpeg: '/9j/AAAA' }] }
    });
    expect(lookButton()).toBeNull();
    const row = () => screen.queryByText(words.text)?.closest('li') ?? null;
    const old = translate('en', 'landingEditorWasProduct', { was: 'ВИГАДИН' });
    expect(within(row()!).getByText(old)).toBeTruthy();
    fireEvent.click(within(row()!).getByRole('button', { name: /ВИГАДИН/u }));
    await waitFor(() =>
      expect(sent.some(message => message.type === 'scrollTo' && message.id === 'm1')).toBe(true)
    );
    // What was paid for is no step of its own: Undo cannot take it away.
    expect(undoButton()).toHaveProperty('disabled', true);

    const input = row()!.querySelector<HTMLInputElement>('input[type=file]')!;
    const put = (file: File) => fireEvent.change(input, { target: { files: [file] } });
    put(new File(['x'], 'terms.pdf', { type: 'application/pdf' }));
    expect(mocks.upload).not.toHaveBeenCalled();
    put(new File(['x'], 'new.png', { type: 'image/png' }));
    await waitFor(() => expect(row()).toBeNull());
    expect(within(tools()).queryByText(word('landingEditorDrawnWords'))).toBeNull();
    expect(screen.getByText(word('landingEditorPicturesFit'))).toBeTruthy();
  }, 20_000);

  it('sends pictures once: a second ask beside them would only slow both down', async () => {
    mocks.picture.mockResolvedValue(new Blob(['x']));
    mocks.jpeg.mockResolvedValue('/9j/AAAA');
    mocks.ask.mockReturnValue(new Promise(() => {}));
    const { load } = open(renamed());
    await load();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      fireEvent.click(lookButton()!);
      await waitFor(() => expect(mocks.ask).toHaveBeenCalledOnce());
      await act(() => vi.advanceTimersByTimeAsync(58_000));
      expect(mocks.ask).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  }, 20_000);

  it('lets Undo take back an edit while pictures are looked at, and goes on looking', async () => {
    mocks.picture.mockResolvedValue(new Blob(['x']));
    mocks.jpeg.mockResolvedValue('/9j/AAAA');
    let answer!: (value: unknown) => void;
    mocks.ask.mockReturnValue(new Promise(resolve => (answer = resolve)));
    const { load, type } = open(renamed());
    await load();
    fireEvent.click(lookButton()!);
    await waitFor(() => expect(mocks.ask).toHaveBeenCalledOnce());
    // Nothing of the person's own to take back.
    expect(undoButton()).toHaveProperty('disabled', true);
    type('b3', 'Лише завтра');
    await waitFor(() => expect(undoButton()).toHaveProperty('disabled', false));
    fireEvent.click(undoButton());
    await waitFor(() => expect(undoButton()).toHaveProperty('disabled', true));
    const signal = mocks.ask.mock.calls[0]![2] as AbortSignal;
    expect(signal.aborted).toBe(false);
    await act(async () => answer({ pictures: { m1: { text: 'ВИГАДИН', language: 'uk' } } }));
    expect(await screen.findByText('ВИГАДИН')).toBeTruthy();
  }, 20_000);

  it('opens with a Soty that says nothing of the words on pictures', async () => {
    const state = renamed();
    const { drawn, ...before } = state;
    expect(drawn).toEqual({});
    const { load } = open(state, vi.fn(), projectView(before as typeof state));
    await load();
    expect(lookButton()).toBeTruthy();
  });

  it('does not write an answer without words into the landing', async () => {
    mocks.picture.mockResolvedValue(new Blob(['x']));
    mocks.jpeg.mockResolvedValue('/9j/AAAA');
    // What a server of before says to the same question.
    mocks.ask.mockResolvedValue({ pictures: { m1: true } });
    const { load } = open(renamed());
    await load();
    fireEvent.click(lookButton()!);
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(saves()).toHaveLength(0);
  }, 20_000);

  it('keeps one measured box a width, and only for pictures the page has', async () => {
    const own = analysed();
    // Nothing but emptiness was measured before: that is not a size, and it is asked again.
    const nothing = { m1: [{ v: 360, w: 0, h: 0, x: 0 }] };
    const { load } = open(own, vi.fn(), { ...projectView(own), boxes: nothing });
    await load();
    const unseen = await waitFor(
      () => {
        const found = document.querySelector<HTMLIFrameElement>('.landing-editor-measure');
        expect(found).toBeTruthy();
        return found!;
      },
      { timeout: 5000 }
    );
    const { say, sent } = stand(unseen);
    say({ type: 'ready' });
    fireEvent.load(unseen);
    for (const [index, width] of LANDING_MEASURE_WIDTHS.entries()) {
      const asked = () => sent.filter(({ type }) => type === 'measure');
      await waitFor(() => expect(asked()).toHaveLength(index + 1), { timeout: 5000 });
      const box = (id: string, w: number) => ({ id, w, h: w && 100, x: 50 });
      // The first copy in a carousel is hidden.
      const all = [box('m1', 0), box('m1', 300), box('m1', 999), box('m9', 300)];
      say({ type: 'measured', width, boxes: all });
    }
    await waitFor(() => expect(saves().at(-1)?.boxes).toBeTruthy(), { timeout: 5000 });
    const { boxes } = saves().at(-1)!;
    expect(Object.keys(boxes!)).toEqual(['m1']);
    expect(boxes!.m1!.map(({ v, w }) => [v, w])).toEqual(
      LANDING_MEASURE_WIDTHS.map(width => [width, 300])
    );
  }, 20_000);

  /** The unseen frame, once it is there. */
  const twin = (but?: Element) =>
    waitFor(
      () => {
        const found = document.querySelector<HTMLIFrameElement>('.landing-editor-measure');
        expect(found && found !== but).toBeTruthy();
        return found!;
      },
      { timeout: 5000 }
    );
  /** A size set and the export asked for, both before anything has been measured. */
  const exportEarly = async () => {
    mocks.startExport.mockResolvedValue({ running: false, items: [], folder: null });
    const own = analysed();
    const { load, say, unmount } = open(
      own,
      vi.fn(),
      { ...projectView(own), boxes: {} },
      ToastProvider
    );
    await load();
    fireEvent.keyDown(slider(), { key: 'PageDown' });
    drawn(say, 600);
    fireEvent.click(screen.getByRole('button', { name: word('landingEditorExport') }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(
      within(dialog).getByRole('button', { name: `${word('landingEditorExport')} 1` })
    );
    return unmount;
  };

  it('exports a size only after the picture is measured on every screen', async () => {
    await exportEarly();
    const unseen = await twin();
    const { say, sent } = stand(unseen);
    say({ type: 'ready' });
    fireEvent.load(unseen);
    for (const [index, width] of LANDING_MEASURE_WIDTHS.entries()) {
      const asked = () => sent.filter(({ type }) => type === 'measure');
      await waitFor(() => expect(asked()).toHaveLength(index + 1), { timeout: 5000 });
      expect(mocks.startExport).not.toHaveBeenCalled();
      say({ type: 'measured', width, boxes: [{ id: 'm1', w: 300, h: 100, x: 50 }] });
    }
    await waitFor(() => expect(mocks.startExport).toHaveBeenCalledOnce(), { timeout: 5000 });
    // What was measured is on the disk by then: the export is made of it.
    expect(saves().at(-1)!.boxes!.m1).toHaveLength(LANDING_MEASURE_WIDTHS.length);
    expect(
      screen.queryByText(translate('en', 'landingEditorNotMeasured', { count: 1 }))
    ).toBeNull();
  }, 30_000);

  it('exports nothing once the editor is left while the export waits', async () => {
    const leave = await exportEarly();
    await twin();
    leave();
    // The wait ends with the editor: whatever follows it has run by the end of this.
    await act(async () => {});
    expect(mocks.startExport).not.toHaveBeenCalled();
  }, 20_000);

  it('moves a picture on a phone though its size is known on a computer only', () => {
    const own = { ...analysed(), media: { m1: { scale: 50 } } };
    const content = {
      state: own,
      blocks,
      boxes: { m1: [{ v: 1440, w: 800, h: 400, x: 720 }] },
      files: {},
      language: 'uk',
      query: '',
      previewUrl: 'http://127.0.0.1:4999/secret/',
      layout
    };
    const box = { v: 390, w: 300, h: 150, x: 195 };
    const css = new FrameDiff().next(content, { id: 'm1', scale: 50, box })!.css;
    expect(css.startsWith('@media')).toBe(false);
    expect(css).not.toBe(new FrameDiff().next(content)!.css);
  });

  it('says so when a picture could not be measured, and exports all the same', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      await exportEarly();
      // The page never answers, whichever try it is.
      for (let second = 0; second < 45; second += 1)
        await act(async () => void (await vi.advanceTimersByTimeAsync(1000)));
      await waitFor(() => expect(mocks.startExport).toHaveBeenCalledOnce());
      expect(
        await screen.findByText(translate('en', 'landingEditorNotMeasured', { count: 1 }))
      ).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  }, 30_000);

  it('puts nothing over the landing without the outlines', async () => {
    const { load } = open();
    await load();
    fireEvent.click(screen.getByRole('button', { name: word('landingEditorOutline') }));
    expect(screen.queryByRole('group', { name: word('landingEditorPicture') })).toBeNull();
  });
});

describe('a small picture and a narrow window', () => {
  const small = {
    type: 'rects',
    rects: [
      { id: 'm1', x: 0, y: 0, w: 200, h: 100, visible: true },
      { id: 'm2', x: 0, y: 420, w: 200, h: 100, visible: true }
    ]
  };
  const picture = () => screen.queryByRole('group', { name: word('landingEditorPicture') });
  const player = () => screen.queryByRole('group', { name: word('landingEditorPlayer') });

  it('keeps the buttons of a small player in sight, as nothing can choose it', async () => {
    const { load, say } = open();
    await load();
    say(small);
    await waitFor(() => expect(picture()).toBeNull());
    expect(
      within(player()!).getByRole('button', { name: word('landingEditorReplace') })
    ).toBeTruthy();
  });

  it('has a sign on a small picture that brings its buttons', async () => {
    const { load, say } = open();
    await load();
    say(small);
    await waitFor(() => expect(picture()).toBeNull());
    fireEvent.click(screen.getByRole('button', { name: word('landingEditorTune') }));
    expect(within(picture()!).getByRole('slider')).toBeTruthy();
  });

  it('keeps the slider under the keys when its picture gets small', async () => {
    const { load, say } = open();
    await load();
    act(() => within(picture()!).getByRole('slider').focus());
    say(small);
    await waitFor(() => expect(picture()!.getAttribute('data-place')).toBe('beside'));
  });

  it('folds the bar into a menu, shows a phone and has every tool of a picture there', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query === '(max-width: 640px)',
      media: query,
      addEventListener() {},
      removeEventListener() {},
      addListener() {},
      removeListener() {}
    }));
    try {
      const { frame, say, renders } = open();
      say({ type: 'ready' });
      await waitFor(() => expect(renders()).toHaveLength(1));
      say({ type: 'rects', rects: [{ id: 'm1', x: 0, y: 0, w: 390, h: 200, visible: true }] });
      expect(document.querySelector('.landing-editor-frame')!.getAttribute('data-device')).toBe(
        'phone'
      );
      expect(screen.queryByRole('button', { name: word('landingEditorRedo') })).toBeNull();
      // Nothing has to be pressed first, and the buttons stand under the picture, not over it.
      await waitFor(() => expect(picture()).toBeTruthy());
      expect(picture()!.getAttribute('data-place')).toBe('beside');
      expect(within(picture()!).getByRole('slider')).toBeTruthy();
      for (const name of ['landingEditorDownload', 'landingEditorReplace'] as const)
        expect(within(picture()!).getByRole('button', { name: word(name) })).toBeTruthy();
      act(() => frame.focus());
      say({ type: 'focus', blockId: null, mediaId: 'm1' });
      fireEvent.keyDown(within(picture()!).getByRole('slider'), { key: 'PageDown' });
      expect(
        within(picture()!).getByRole('button', { name: word('landingEditorResetSize') })
      ).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: word('landingEditorMore') }));
      expect(
        await screen.findByRole('menuitem', { name: word('landingEditorResetAll') })
      ).toBeTruthy();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('what of the person’s work found no place', () => {
  it('is said once when the landing opens', async () => {
    render(
      <ToastProvider>
        <LandingEditor
          teamId="space-1"
          view={{ ...projectView(analysed()), lost: true }}
          flow="11111111-1111-4111-8111-111111111111"
          connected
          onLeave={vi.fn()}
          onReload={vi.fn()}
        />
      </ToastProvider>
    );
    expect(await screen.findByText(word('landingEditorLost'))).toBeTruthy();
    expect(screen.getAllByText(word('landingEditorLost'))).toHaveLength(1);
  });
});

describe('Soty gone while a landing is open', () => {
  it('has the button to connect it again, where there is nothing to update', () => {
    render(
      <LandingEditor
        teamId="space-1"
        view={projectView(analysed())}
        flow="11111111-1111-4111-8111-111111111111"
        connected={false}
        update={false}
        onLeave={vi.fn()}
        onReload={vi.fn()}
      />
    );
    expect(screen.getByRole('button', { name: word('linkReconnect') })).toBeTruthy();
  });
});

describe('the address of an open landing', () => {
  it('opens the landing it names, and leaving it leads to the home', async () => {
    mocks.openRecent.mockResolvedValue(projectView(analysed()));
    const onLeave = vi.fn();
    render(
      <ToastProvider>
        <LandingEditorPage teamId="space-1" project="p1" onOpen={vi.fn()} onLeave={onLeave} />
      </ToastProvider>
    );
    expect(await screen.findByLabelText(word('landingEditorFrame'))).toBeTruthy();
    expect(mocks.openRecent).toHaveBeenCalledWith('p1');
    // The preview has no scripts of other sites, and that is said.
    expect(await screen.findByText(word('landingEditorScriptsOff'))).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: word('landingEditorLeave') }));
    await waitFor(() => expect(onLeave).toHaveBeenCalledWith('home'));
  });

  it('closes the landing when Soty’s own move takes it away, not when it stays', async () => {
    open();
    const { navigateTo } = await import('../apps/web/src/lib/navigation');
    mocks.closeProject.mockClear();
    // Another tab of the space and the landing's own address keep it.
    act(() => navigateTo('/team/space-1/tasks'));
    act(() => navigateTo('/team/space-1/studio/landing/p1'));
    expect(mocks.closeProject).not.toHaveBeenCalled();
    act(() => navigateTo('/team/space-1/studio'));
    expect(mocks.closeProject).toHaveBeenCalledWith('p1');
  });

  it.each([
    ['closes a landing left before its picture only once the picture is here', 0, 1],
    ['leaves it open when a landing was asked for meanwhile', 1, 0]
  ])('%s', async (_name, asked, closes) => {
    let arrive: (picture: Blob | null) => void = () => {};
    mocks.thumbnail.mockReturnValueOnce(new Promise(resolve => (arrive = resolve)));
    vi.stubGlobal('caches', {
      open: async () => ({ match: async () => undefined, put: async () => {} })
    });
    open();
    const { navigateTo } = await import('../apps/web/src/lib/navigation');
    const { noteLandingOpened } = await import('../apps/web/src/studio/landings');
    noteLandingOpened({ id: 'p1', name: 'one', pages: [{ path: 'index.html' }] } as never);
    await waitFor(() => expect(mocks.thumbnail).toHaveBeenCalled());
    mocks.closeProject.mockClear();
    act(() => navigateTo('/team/space-1/studio'));
    expect(mocks.closeProject).not.toHaveBeenCalled();
    mocks.openings.mockReturnValue(asked);
    await act(async () => arrive(null));
    expect(mocks.closeProject).toHaveBeenCalledTimes(closes);
    mocks.openings.mockReturnValue(0);
    vi.unstubAllGlobals();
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
    const job = mocks.ask.mock.calls[0]![0] as { body: object };
    expect(job).toMatchObject({ fn: 'landing-text', price, beside: { teamId: 'space-1' } });
    // The space is no part of the job's key: the same question is not paid for again elsewhere.
    expect(job.body).not.toHaveProperty('teamId');
  });

  it('does not ask when there is not enough to pay with', () => {
    mocks.available = 0;
    open(emptyLandingState());
    const button = screen.getByRole('button', {
      name: new RegExp(word('landingEditorAnalyze'), 'u')
    });
    expect(button).toHaveProperty('disabled', true);
  });

  it('brings a landing that went away by itself back without its scripts, then says so', async () => {
    const { frame, say } = open();
    say({ type: 'ready' });
    fireEvent.load(frame);
    vi.useFakeTimers();
    try {
      fireEvent.load(frame);
      act(() => void vi.advanceTimersByTime(5_000));
      expect(new URL(frame.src).searchParams.has('soty-still')).toBe(true);
      expect(screen.queryByText(word('landingEditorNoPage'))).toBeNull();
      fireEvent.load(frame);
      act(() => void vi.advanceTimersByTime(5_000));
      expect(screen.getByText(word('landingEditorNoPage'))).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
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

  it('offers no language more than a landing can keep, before anything is paid', async () => {
    const languages = 'pl de fr es it pt ro cs sk hu bg hr sl et lv lt fi sv da nl'.split(' ');
    const full = { ...analysed(), languages: languages.slice(0, LANDING_MAX_LANGUAGES) };
    open(full);
    fireEvent.click(screen.getByRole('button', { name: word('landingEditorTranslate') }));
    const greek = (await screen.findByText('Greek')).closest<HTMLElement>('[role="menuitem"]')!;
    // Named without a price, and a press does nothing.
    expect(greek.textContent).toBe('Greek');
    const most = translate('en', 'landingEditorMostLanguages', { count: LANDING_MAX_LANGUAGES });
    expect(screen.getByText(most)).toBeTruthy();
    fireEvent.click(greek);
    expect(mocks.ask).not.toHaveBeenCalled();
  }, 20_000);

  const typeName = (value: string) => {
    const field = screen.getByLabelText(word('landingEditorNewPerson'));
    fireEvent.change(field, { target: { value } });
    return field.closest('form')!;
  };
  const openCased = () => {
    const state = casedState();
    return open(state, vi.fn(), { ...projectView(state), blocks: cased });
  };
  const forms = (n: string, g: string) => ({
    forms: { uk: { person: { forms: { n, g }, short: {} } } }
  });
  const shows = (editor: ReturnType<typeof open>, text: string) =>
    waitFor(() => expect(readOut(editor.renders().at(-1)!.blocks)).toContain(text));
  const oncePaid = `${word('landingEditorReplace')} · ${cost(1)}`;
  const again = () =>
    screen.findByRole('button', { name: `${word('landingEditorAgain')} · ${cost(1)}` });

  it('puts a name in at once, and its cases when they come, as one step of Undo', async () => {
    let answer!: (value: unknown) => void;
    mocks.ask.mockReturnValue(new Promise(resolve => (answer = resolve)));
    const editor = openCased();
    await editor.load();
    const form = typeName('Марія Казкова');
    expect(within(form).getByRole('button', { name: oncePaid })).toBeTruthy();
    fireEvent.submit(form);
    await shows(editor, 'Порада Марія Казкова');
    expect(screen.getByText(word('landingEditorMakingForms'))).toBeTruthy();
    expect(
      screen.getByText(translate('en', 'landingEditorReplacedOne', { count: 1 }))
    ).toBeTruthy();
    await act(async () => answer(forms('Марія Казкова', 'Марії Казкової')));
    await shows(editor, 'Порада Марії Казкової');
    expect(screen.queryByText(word('landingEditorMakingForms'))).toBeNull();
    fireEvent.click(undoButton());
    await shows(editor, 'Порада Олени Вигаданої');
    expect(undoButton()).toHaveProperty('disabled', true);
    // It is no longer so, and is not said.
    expect(
      screen.queryByText(translate('en', 'landingEditorReplacedOne', { count: 1 }))
    ).toBeNull();
  });

  it('asks and charges nothing for a name that needs no other forms', async () => {
    const editor = open();
    await editor.load();
    const field = screen.getByLabelText(word('landingEditorNewProduct'));
    fireEvent.change(field, { target: { value: 'Kazkin' } });
    const form = field.closest('form')!;
    expect(within(form).getByRole('button', { name: word('landingEditorReplace') })).toBeTruthy();
    fireEvent.submit(form);
    await shows(editor, 'Kazkin');
    expect(mocks.ask).not.toHaveBeenCalled();
    expect(field).toHaveProperty('value', '');
  });

  it('keeps the name when the connection stays lost, says so, and repeats the same question', async () => {
    const editor = openCased();
    await editor.load();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      mocks.ask.mockImplementation(async () => {
        throw new Error('TEAM_TRANSPORT_UNAVAILABLE');
      });
      fireEvent.submit(typeName('Марія Казкова'));
      await act(() => vi.advanceTimersByTimeAsync(20_000));
      // Asked again three times by itself, and only then is the person told.
      expect(mocks.ask).toHaveBeenCalledTimes(4);
      expect(screen.getByRole('alert').textContent).toContain(word('teamTransportUnavailable'));
      await shows(editor, 'Порада Марія Казкова');
      mocks.ask.mockResolvedValueOnce(forms('Марія Казкова', 'Марії Казкової'));
      fireEvent.click(await again());
      await shows(editor, 'Порада Марії Казкової');
      expect(screen.queryByRole('alert')).toBeNull();
      // The same job under the same key all five times: the server charges it once.
      expect(mocks.ask).toHaveBeenCalledTimes(5);
      const [first, ...others] = mocks.ask.mock.calls.map(([job, salt]) => ({ job, salt }));
      for (const other of others) expect(other).toEqual(first);
    } finally {
      vi.useRealTimers();
    }
  }, 20_000);

  it('keeps the name after a refusal, says so, and repeats the same question', async () => {
    mocks.ask.mockRejectedValueOnce(new Error('MODEL_UNAVAILABLE'));
    const editor = openCased();
    await editor.load();
    fireEvent.submit(typeName('Марія Казкова'));
    expect((await screen.findByRole('alert')).textContent).toBeTruthy();
    await shows(editor, 'Порада Марія Казкова');
    mocks.ask.mockResolvedValueOnce(forms('Марія Казкова', 'Марії Казкової'));
    fireEvent.click(await again());
    await shows(editor, 'Порада Марії Казкової');
    expect(screen.queryByRole('alert')).toBeNull();
    const [first, second] = mocks.ask.mock.calls;
    // The same job under the same key: the server charges it once.
    expect(second![0]).toEqual(first![0]);
    expect(second![1]).toBe(first![1]);
  });

  it('charges nothing when no price was named, though the other work has ended since', async () => {
    const twice = [...cased, block('b4', 'Слово Олени Вигаданої')];
    const state = casedState(twice);
    const editor = open(state, vi.fn(), { ...projectView(state), blocks: twice });
    await editor.load();
    const answers = await translating();
    const form = typeName('Марія Казкова');
    expect(within(form).getByRole('button', { name: word('landingEditorReplace') })).toBeTruthy();
    // The list of places is opened while the translation is on its way, and agreed to after it.
    fireEvent.submit(form);
    const dialog = await screen.findByRole('dialog');
    await answers[0]!();
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: word('landingEditorStop') })).toBeNull()
    );
    const agree = within(dialog).getAllByRole('button', {
      name: new RegExp(`^${word('landingEditorReplace')} \\d`, 'u')
    });
    fireEvent.click(agree[0]!);
    await shows(editor, 'Марія Казкова');
    expect(mocks.ask).toHaveBeenCalledOnce();
  }, 20_000);

  it('says so when the answer is empty, and keeps the name', async () => {
    mocks.ask.mockResolvedValue({});
    const editor = openCased();
    await editor.load();
    fireEvent.submit(typeName('Марія Казкова'));
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(await again()).toBeTruthy();
    await shows(editor, 'Порада Марія Казкова');
  });

  it('takes a new key by itself when the old one is spent', async () => {
    mocks.ask
      .mockRejectedValueOnce(new Error('KEY_REUSED'))
      .mockResolvedValueOnce(forms('Марія Нова', 'Марії Нової'));
    const editor = openCased();
    await editor.load();
    fireEvent.submit(typeName('Марія Нова'));
    await shows(editor, 'Порада Марії Нової');
    const [first, second] = mocks.ask.mock.calls;
    expect(second![1]).toBeTruthy();
    expect(second![1]).not.toBe(first![1]);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('waits no longer than it says, asks again while the server is busy, and can be stopped', async () => {
    const editor = openCased();
    await editor.load();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      mocks.ask.mockRejectedValueOnce(new Error('IDEMPOTENCY_CONFLICT'));
      mocks.ask.mockReturnValue(new Promise(() => {}));
      fireEvent.submit(typeName('Марія Казкова'));
      await waitFor(() => expect(mocks.ask).toHaveBeenCalledTimes(1));
      await act(() => vi.advanceTimersByTimeAsync(4_000));
      expect(mocks.ask).toHaveBeenCalledTimes(2);
      expect(screen.queryByRole('alert')).toBeNull();
      // One that is silent is asked again beside itself, under the same key.
      await act(() => vi.advanceTimersByTimeAsync(15_000));
      expect(mocks.ask).toHaveBeenCalledTimes(3);
      expect(mocks.ask.mock.calls[2]!.slice(0, 2)).toEqual(mocks.ask.mock.calls[1]!.slice(0, 2));
      await act(() => vi.advanceTimersByTimeAsync(30_000));
      expect(screen.getByRole('alert').textContent).toBe(word('landingEditorAiLate'));
      expect((mocks.ask.mock.calls[1]![2] as AbortSignal).aborted).toBe(true);
      const before = mocks.ask.mock.calls.length;

      fireEvent.click(await again());
      await waitFor(() => expect(mocks.ask).toHaveBeenCalledTimes(before + 1));
      fireEvent.click(screen.getByRole('button', { name: word('landingEditorStop') }));
      expect(screen.queryByText(word('landingEditorMakingForms'))).toBeNull();
      expect(screen.queryByRole('alert')).toBeNull();
      expect((mocks.ask.mock.calls[before]![2] as AbortSignal).aborted).toBe(true);
      // The name stays, and its forms are offered.
      expect(
        screen.getByRole('button', { name: `${word('landingEditorAddForms')} · ${cost(1)}` })
      ).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it('says no word of the AI or of cells to a person without them', async () => {
    primeCellsVisible(false);
    const editor = openCased();
    await editor.load();
    fireEvent.submit(typeName('Марія Казкова'));
    await shows(editor, 'Порада Марія Казкова');
    expect(mocks.ask).not.toHaveBeenCalled();
    expect(screen.queryByText(new RegExp(word('landingEditorAddForms'), 'u'))).toBeNull();
    expect(document.body.textContent).not.toMatch(/credit/iu);
  });

  /** Starts a translation whose parts are answered by hand. */
  const translating = async (parts = 1) => {
    const answers: (() => Promise<void>)[] = [];
    mocks.ask.mockImplementation(
      ({ body }: { body: Pick<LandingTranslateAsk, 'blocks'> }) =>
        new Promise(resolve =>
          answers.push(async () => {
            const words = body.blocks.map(({ id, text }) => [id, text]);
            await act(async () =>
              resolve({ translation: { blocks: Object.fromEntries(words), forms: {} } })
            );
          })
        )
    );
    fireEvent.click(screen.getByRole('button', { name: word('landingEditorTranslate') }));
    const german = (await screen.findByText('German')).closest<HTMLElement>('[role="menuitem"]')!;
    fireEvent.click(german);
    await waitFor(() => expect(answers).toHaveLength(parts));
    return answers;
  };

  it('does not change the language under a block being typed in', async () => {
    const { frame, load, say } = open();
    await load();
    const answers = await translating();
    act(() => frame.focus());
    say({ type: 'focus', blockId: 'b3', mediaId: null });
    await answers[0]!();
    const german = await screen.findByRole('radio', { name: 'German' });
    expect(
      german.getAttribute('aria-checked') ?? String((german as HTMLInputElement).checked)
    ).toBe('false');
    say({ type: 'edit', blockId: 'b3', text: 'Лише завтра' });
    await waitFor(() => expect(saves().length).toBeGreaterThan(0), { timeout: 3000 });
    await waitFor(() => expect(saves().at(-1)!.state.edits).toHaveProperty('uk'), {
      timeout: 3000
    });
    expect(saves().at(-1)!.state.edits.de).toBeUndefined();
  }, 20_000);

  it('is stopped by Undo, and its answer is not laid down', async () => {
    const { load } = open();
    await load();
    const answers = await translating();
    fireEvent.click(undoButton());
    await answers[0]!();
    expect(screen.queryByRole('radio', { name: 'German' })).toBeNull();
    expect(undoButton()).toHaveProperty('disabled', true);
  }, 20_000);

  /** A landing whose translation takes this many parts. */
  const openLong = (parts: number, wrapper?: typeof ToastProvider) => {
    const long = Array.from({ length: parts }, (_, index) =>
      block(`b${index + 1}`, `Рядок ${index + 1} `.repeat(400))
    );
    const own = applyAnalysis(emptyLandingState(), long, analysis);
    expect(landingTranslateAsks(own, long, 'de')).toHaveLength(parts);
    return open(own, vi.fn(), { ...projectView(own), blocks: long }, wrapper);
  };

  it('asks six parts at once, and stopped asks no more but keeps what is paid for', async () => {
    openLong(8);
    const answers = await translating(6);
    fireEvent.click(screen.getByRole('button', { name: word('landingEditorStop') }));
    for (const answer of answers) await answer();
    expect(await screen.findByRole('radio', { name: 'German' })).toBeTruthy();
    // What is left is offered again, with its price; nothing of it was asked.
    expect(
      await screen.findByRole('button', {
        name: new RegExp(word('landingEditorTranslateRest'), 'u')
      })
    ).toBeTruthy();
    expect(mocks.ask).toHaveBeenCalledTimes(6);
  }, 20_000);

  it('says once that parts failed, and asks again only for what is missing', async () => {
    openLong(3, ToastProvider);
    const asked: string[][] = [];
    mocks.ask.mockImplementation(
      async ({ body }: { body: Pick<LandingTranslateAsk, 'blocks'> }) => {
        const ids = body.blocks.map(({ id }) => id);
        asked.push(ids);
        if (asked.length <= 3 && !ids.includes('b1')) throw new Error('MODEL_UNAVAILABLE');
        const words = body.blocks.map(({ id, text }) => [id, text]);
        return { translation: { blocks: Object.fromEntries(words), forms: {} } };
      }
    );
    fireEvent.click(screen.getByRole('button', { name: word('landingEditorTranslate') }));
    fireEvent.click((await screen.findByText('German')).closest('[role="menuitem"]')!);
    const again = await screen.findAllByRole('button', { name: word('landingEditorAgain') });
    expect(again).toHaveLength(1);
    expect(await screen.findByRole('radio', { name: 'German' })).toBeTruthy();
    fireEvent.click(again[0]!);
    await waitFor(() => expect(asked).toHaveLength(5));
    expect(asked.slice(3).flat().sort()).toEqual(['b2', 'b3']);
  }, 20_000);

  type Asked = { body: Pick<LandingTranslateAsk, 'blocks'> };
  const translated = ({ body }: Asked) => ({
    translation: {
      blocks: Object.fromEntries(body.blocks.map(({ id, text }) => [id, text])),
      forms: {}
    }
  });
  /** A translation into German begun, with the clock in the test's hands. */
  const beginGerman = async (parts: number) => {
    fireEvent.click(screen.getByRole('button', { name: word('landingEditorTranslate') }));
    fireEvent.click((await screen.findByText('German')).closest('[role="menuitem"]')!);
    await waitFor(() => expect(mocks.ask).toHaveBeenCalledTimes(parts));
  };
  const progress = (done: number, total: number) =>
    translate('en', 'landingEditorTranslating', { language: 'German', done, total });

  const unfinished = (language: string, reason: string) =>
    translate('en', 'landingEditorTranslateFailed', { language, reason });

  // 27.12.2026 on the beta: the server could not start the function for one part and never
  // answered the other four. The bar said «1 of 5», went away, and so did the message.
  it('says that the translation is not finished when nothing answers, until it is repeated', async () => {
    openLong(5, ToastProvider);
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      mocks.ask.mockImplementation(({ body }: Asked) =>
        body.blocks.some(({ id }) => id === 'b1')
          ? Promise.reject(new Error('INVALID_RESPONSE'))
          : new Promise(() => {})
      );
      await beginGerman(5);
      await act(() => vi.advanceTimersByTimeAsync(20_000));
      // A part that failed is not a part that is translated.
      expect(screen.getByRole('button', { name: progress(0, 5) })).toBeTruthy();
      await act(() => vi.advanceTimersByTimeAsync(170_000));
      const said = unfinished('German', word('landingEditorAiLate'));
      expect(screen.getByRole('alert').textContent).toContain(said);
      await act(() => vi.advanceTimersByTimeAsync(600_000));
      expect(screen.getByRole('alert').textContent).toContain(said);

      const keys = new Set(mocks.ask.mock.calls.map(([job, salt]) => JSON.stringify([job, salt])));
      expect(keys.size).toBe(5);
      mocks.ask.mockReset();
      mocks.ask.mockImplementation(async (job: Asked) => translated(job));
      fireEvent.click(screen.getByRole('button', { name: word('landingEditorAgain') }));
      await waitFor(() => expect(mocks.ask).toHaveBeenCalledTimes(5));
      // The very same questions under the very same keys: what was paid for is not paid again.
      for (const [job, salt] of mocks.ask.mock.calls)
        expect(keys.has(JSON.stringify([job, salt]))).toBe(true);
      expect(await screen.findByRole('radio', { name: 'German' })).toBeTruthy();
      expect(screen.queryByRole('alert')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  }, 30_000);

  it.each(['INVALID_RESPONSE', 'TEAM_TRANSPORT_UNAVAILABLE', 'DRIVE_UNAVAILABLE'])(
    'asks again by itself, under the same key, when the server did not start: %s',
    async code => {
      openLong(1, ToastProvider);
      vi.useFakeTimers({ shouldAdvanceTime: true });
      try {
        mocks.ask
          .mockRejectedValueOnce(new Error(code))
          .mockRejectedValueOnce(new Error(code))
          .mockImplementation(async (job: Asked) => translated(job));
        await beginGerman(1);
        await act(() => vi.advanceTimersByTimeAsync(8_000));
        expect(await screen.findByRole('radio', { name: 'German' })).toBeTruthy();
        const [first, second, third] = mocks.ask.mock.calls;
        expect(second!.slice(0, 2)).toEqual(first!.slice(0, 2));
        expect(third!.slice(0, 2)).toEqual(first!.slice(0, 2));
        expect(screen.queryByRole('alert')).toBeNull();
      } finally {
        vi.useRealTimers();
      }
    },
    20_000
  );

  it('gives up on a server that stays away, and says so without a word of storage', async () => {
    openLong(1, ToastProvider);
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      mocks.ask.mockImplementation(async () => {
        throw new Error('DRIVE_UNAVAILABLE');
      });
      await beginGerman(1);
      await act(() => vi.advanceTimersByTimeAsync(20_000));
      expect(mocks.ask).toHaveBeenCalledTimes(4);
      expect(screen.getByRole('alert').textContent).toContain(word('landingEditorAiLate'));
    } finally {
      vi.useRealTimers();
    }
  }, 20_000);

  it('waits for an answer of a minute and a half, asking nothing new meanwhile', async () => {
    openLong(1, ToastProvider);
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      let answer = () => {};
      mocks.ask
        .mockImplementationOnce(
          (job: Asked) => new Promise(resolve => (answer = () => resolve(translated(job))))
        )
        .mockRejectedValue(new Error('IDEMPOTENCY_CONFLICT'));
      await beginGerman(1);
      await act(() => vi.advanceTimersByTimeAsync(95_000));
      // Beside the one on its way the server only says that it is at it; nobody is hurried.
      expect(mocks.ask).toHaveBeenCalledTimes(3);
      expect(screen.queryByRole('alert')).toBeNull();
      await act(async () => answer());
      expect(await screen.findByRole('radio', { name: 'German' })).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  }, 20_000);

  it('is not ended by a refusal of the ask beside the one being answered', async () => {
    openLong(1, ToastProvider);
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      let answer = () => {};
      mocks.ask
        .mockImplementationOnce(
          (job: Asked) => new Promise(resolve => (answer = () => resolve(translated(job))))
        )
        .mockRejectedValueOnce(new Error('MODEL_UNAVAILABLE'))
        .mockReturnValue(new Promise(() => {}));
      await beginGerman(1);
      await act(() => vi.advanceTimersByTimeAsync(45_000));
      expect(mocks.ask).toHaveBeenCalledTimes(2);
      expect(screen.queryByRole('alert')).toBeNull();
      await act(async () => answer());
      expect(await screen.findByRole('radio', { name: 'German' })).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  }, 20_000);

  it('says in the end what the ask beside the silent one was refused with', async () => {
    openLong(1, ToastProvider);
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      mocks.ask
        .mockReturnValueOnce(new Promise(() => {}))
        .mockRejectedValueOnce(new Error('AUTH_REQUIRED'))
        .mockReturnValue(new Promise(() => {}));
      await beginGerman(1);
      await act(() => vi.advanceTimersByTimeAsync(185_000));
      const said = screen.getByRole('alert').textContent;
      expect(said).not.toContain(word('landingEditorAiLate'));
      expect(said).toContain(teamErrorMessageFor(new Error('AUTH_REQUIRED'), word));
    } finally {
      vi.useRealTimers();
    }
  }, 20_000);

  it('does not wait on when the ask beside the silent one is refused for want of credits', async () => {
    openLong(1, ToastProvider);
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      mocks.ask
        .mockReturnValueOnce(new Promise(() => {}))
        .mockRejectedValueOnce(new Error('INSUFFICIENT_CREDITS'));
      await beginGerman(1);
      await act(() => vi.advanceTimersByTimeAsync(41_000));
      expect(mocks.ask).toHaveBeenCalledTimes(2);
      expect(screen.getByRole('alert')).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  }, 20_000);

  it('asks nothing anew once stopped, not even what nobody has heard', async () => {
    openLong(8, ToastProvider);
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const fail: (() => void)[] = [];
      mocks.ask.mockImplementation(
        () => new Promise((_, reject) => fail.push(() => reject(new Error('INVALID_RESPONSE'))))
      );
      await beginGerman(6);
      // One failed just before the press and waits to be asked again; another fails after it.
      await act(async () => fail[1]!());
      fireEvent.click(screen.getByRole('button', { name: word('landingEditorStop') }));
      await act(async () => fail[0]!());
      // Past the waits after a failure and past the silence of the other five.
      await act(() => vi.advanceTimersByTimeAsync(60_000));
      expect(mocks.ask).toHaveBeenCalledTimes(6);
    } finally {
      vi.useRealTimers();
    }
  }, 20_000);

  it('keeps the failure of one language while another is translated, and its button answers', async () => {
    openLong(1, ToastProvider);
    mocks.ask.mockRejectedValueOnce(new Error('MODEL_UNAVAILABLE'));
    mocks.ask.mockReturnValue(new Promise(() => {}));
    await beginGerman(1);
    await screen.findByRole('alert');
    fireEvent.click(screen.getByRole('button', { name: word('landingEditorTranslate') }));
    fireEvent.click((await screen.findByText('Polish')).closest('[role="menuitem"]')!);
    await waitFor(() => expect(mocks.ask).toHaveBeenCalledTimes(2));
    expect(screen.getByRole('alert').textContent).toContain('German');
    // Pressed in the middle of other work, it says why it waits and is still there.
    fireEvent.click(screen.getByRole('button', { name: word('landingEditorAgain') }));
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toContain(
        unfinished('German', word('landingEditorAiBusy'))
      )
    );
    expect(screen.getByRole('button', { name: word('landingEditorAgain') })).toBeTruthy();
    expect(mocks.ask).toHaveBeenCalledTimes(2);
  }, 20_000);

  it('takes the failure away when the same is asked for from the menu', async () => {
    openLong(1, ToastProvider);
    mocks.ask.mockRejectedValueOnce(new Error('MODEL_UNAVAILABLE'));
    mocks.ask.mockReturnValue(new Promise(() => {}));
    await beginGerman(1);
    expect(await screen.findByRole('alert')).toBeTruthy();
    await beginGerman(2);
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  }, 20_000);

  it('stops at once when every part is already asked', async () => {
    openLong(2);
    await translating(2);
    fireEvent.click(screen.getByRole('button', { name: word('landingEditorStop') }));
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: word('landingEditorStop') })).toBeNull()
    );
    expect(screen.queryByRole('radio', { name: 'German' })).toBeNull();
    expect(mocks.ask).toHaveBeenCalledTimes(2);
  }, 20_000);

  it('asks before leaving, and keeps an answer that came after', async () => {
    const { load, onLeave, unmount } = open();
    await load();
    const answers = await translating();
    fireEvent.click(screen.getByRole('button', { name: word('landingEditorLeave') }));
    expect(await screen.findByText(word('landingEditorWorkingTitle'))).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: word('landingEditorLeaveAnyway') }));
    expect(onLeave).toHaveBeenCalledOnce();
    unmount();
    await answers[0]!();
    await waitFor(() => expect(saves()).toHaveLength(1));
    expect(saves()[0]!.state.languages).toContain('de');
    expect(mocks.ask).toHaveBeenCalledOnce();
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
      previewUrl: 'http://127.0.0.1:4999/secret/',
      layout
    };
    expect(JSON.stringify(diff.next(content)!.blocks.b3)).toContain('Nur morgen');
    expect(diff.next(content)).toBeNull();
  });
});

describe('a landing of several pages', () => {
  const INDEX = 'index.html';
  const FORM = 'order/form.html';
  const THANKS = 'order/done/index.html';
  const at = (page: string, one: LandingBlock): LandingBlock => ({ ...one, page });
  const link = (id: string, page: string, href: string, to: string | null, broken = false) => ({
    id,
    page,
    via: 'link' as const,
    href,
    to,
    broken
  });
  const OFFER = 'https://offer.example/';
  const site = {
    pages: [
      { path: INDEX, title: 'Головна вигадана' },
      { path: FORM, title: 'Форма вигадана' },
      { path: THANKS, title: 'Дякуємо вигадане' }
    ],
    blocks: [
      at(INDEX, block('b1', 'Засіб Вигадин удома')),
      at(FORM, block('b2', 'Замовити Вигадин')),
      at(THANKS, block('b3', 'Вигадин уже їде'))
    ],
    media: [picture('m1'), picture('m2', { page: FORM, file: 'img/m1.jpg' })],
    links: [
      link('l1', INDEX, 'order/form.html', FORM),
      link('l2', FORM, 'done/', THANKS),
      link('l3', THANKS, '../../gone.html', null, true),
      link('l4', INDEX, OFFER, null),
      link('l5', FORM, OFFER, null)
    ]
  };
  const state = () => applyAnalysis(emptyLandingState(), site.blocks, analysis);
  const start = async () => {
    const own = state();
    const shown = open(own, vi.fn(), { ...projectView(own), ...site });
    shown.say({ type: 'ready' });
    await waitFor(() => expect(shown.renders()).toHaveLength(1));
    return shown;
  };
  const frames = () => [
    ...document.querySelectorAll<HTMLIFrameElement>('.landing-editor-frame > iframe')
  ];
  const frameOf = (page: string) => frames().find(({ src }) => src.includes(`/p/${page}?`));
  const arrive = async (page: string) => {
    await waitFor(() => expect(frameOf(page)).toBeTruthy());
    const there = stand(frameOf(page)!);
    there.say({ type: 'ready' });
    await waitFor(() => expect(there.renders()).toHaveLength(1));
    return there;
  };
  const over = (id: string) => ({
    type: 'link',
    rect: { id, x: 10, y: 100, w: 200, h: 40, visible: true }
  });
  const trail = () => screen.getByLabelText(word('landingEditorPath')).textContent;
  const linkTools = () => screen.findByRole('group', { name: word('landingEditorLink') });

  it('walks by a link, takes what is being typed along, and comes back', async () => {
    const first = await start();
    act(() => first.frame.focus());
    first.say({ type: 'focus', blockId: 'b1', mediaId: null });
    first.say(over('l1'));
    fireEvent.click(within(await linkTools()).getByRole('button', { name: 'Форма вигадана' }));
    first.say({ type: 'edit', blockId: 'b1', text: 'Засіб для дому' });

    const form = await arrive(FORM);
    expect(trail()).toContain('Головна вигадана');
    form.type('b2', 'Замовити зараз');
    act(() => form.frame.focus());
    form.say({ type: 'go', linkId: 'l2' });
    await arrive(THANKS);
    expect(trail()).toContain('Дякуємо вигадане');

    fireEvent.click(screen.getByRole('button', { name: word('landingEditorBack') }));
    await waitFor(() => expect(trail()).not.toContain('Дякуємо вигадане'));
    // The same frame, not a new load of the page.
    expect(frameOf(FORM)).toBe(form.frame);
    await waitFor(() => expect(saves().length).toBeGreaterThan(0), { timeout: 3000 });
    await waitFor(
      () => {
        const written = JSON.stringify(saves().at(-1)!.state.edits);
        expect(written).toContain('Засіб для дому');
        expect(written).toContain('Замовити зараз');
      },
      { timeout: 3000 }
    );
    const list = screen.getByRole('navigation', { name: word('landingEditorPages') });
    expect(within(list).getAllByText(word('landingEditorChanged'))).toHaveLength(2);
  }, 20_000);

  it('goes nowhere by a link the landing does not have, or one that leads away', async () => {
    const first = await start();
    // Nobody is in the frame: a script asks.
    first.say({ type: 'go', linkId: 'l1' });
    act(() => first.frame.focus());
    first.say({ type: 'go', linkId: 'l9' });
    first.say({ type: 'go', linkId: 'l4' });
    first.say(over('l4'));
    expect((await linkTools()).textContent).toContain(OFFER);
    expect(frames()).toHaveLength(1);
  });

  it('replaces everywhere but in the places left out, as one step', async () => {
    const first = await start();
    const query = screen.getByLabelText(word('landingEditorFind'));
    fireEvent.change(query, { target: { value: 'Вигадин' } });
    const field = screen.getByLabelText(word('landingEditorReplaceWith'));
    fireEvent.change(field, { target: { value: 'Казкин' } });
    const button = within(field.closest('form')!).getByRole('button');
    await waitFor(() => expect(button).toHaveProperty('disabled', false));
    fireEvent.click(button);
    const dialog = await screen.findByRole('dialog');
    // A page and its one place, three times.
    expect(within(dialog).getAllByRole('checkbox')).toHaveLength(6);
    fireEvent.click(within(dialog).getAllByRole('checkbox').at(-1)!);
    fireEvent.click(within(dialog).getByRole('button', { name: places(2) }));
    await waitFor(() => expect(JSON.stringify(first.renders().at(-1))).toContain('Казкин'));
    await waitFor(() => expect(saves()).toHaveLength(1), { timeout: 3000 });
    const { edits } = saves()[0]!.state;
    expect(JSON.stringify(edits)).toContain('b2');
    expect(JSON.stringify(edits)).not.toContain('b3');
    fireEvent.click(undoButton());
    expect(undoButton()).toHaveProperty('disabled', true);
  }, 20_000);

  it('refuses an address that runs a script, and offers the others with the same one', async () => {
    const first = await start();
    first.say(over('l4'));
    fireEvent.click(
      within(await linkTools()).getByRole('button', { name: word('landingEditorChangeAddress') })
    );
    const field = screen.getByLabelText(word('landingEditorAddress'));
    fireEvent.change(field, { target: { value: 'javascript:alert(1)' } });
    expect(field.getAttribute('aria-invalid')).toBe('true');
    fireEvent.submit(field.closest('form')!);
    expect(undoButton()).toHaveProperty('disabled', true);

    fireEvent.change(field, { target: { value: '{offer}' } });
    fireEvent.submit(field.closest('form')!);
    const dialog = await screen.findByRole('dialog');
    // The window took the pointer: the buttons of the link must not stay behind it.
    expect(document.querySelector('.landing-editor-link')).toBeNull();
    fireEvent.click(within(dialog).getByRole('button', { name: places(2) }));
    await waitFor(() => expect(saves()).toHaveLength(1), { timeout: 3000 });
    expect(saves()[0]!.state.links).toEqual({ l4: '{offer}', l5: '{offer}' });
  }, 20_000);

  const typeAddress = async (shown: Awaited<ReturnType<typeof start>>, id: string, to: string) => {
    shown.say(over(id));
    fireEvent.click(
      within(await linkTools()).getByRole('button', { name: word('landingEditorChangeAddress') })
    );
    const field = screen.getByLabelText(word('landingEditorAddress'));
    fireEvent.change(field, { target: { value: to } });
    return field;
  };

  it('keeps an address being typed while the page moves', async () => {
    const first = await start();
    const field = await typeAddress(first, 'l4', '{off');
    const rect = (y: number) => ({
      type: 'rects',
      rects: [{ id: 'm1', x: 0, y, w: 800, h: 400, visible: true }]
    });
    first.say(rect(0));
    first.say(rect(40));
    expect(field.isConnected).toBe(true);
    expect(field).toHaveProperty('value', '{off');
  });

  it('refuses an address out of the landing, and says why', async () => {
    const first = await start();
    const field = await typeAddress(first, 'l1', '../index.html');
    expect(field.getAttribute('aria-invalid')).toBe('true');
    expect((await linkTools()).textContent).toContain(word('landingEditorOutsideAddress'));
    fireEvent.submit(field.closest('form')!);
    expect(undoButton()).toHaveProperty('disabled', true);
  });

  it('shows the address a bare domain becomes, and writes that one', async () => {
    const first = await start();
    const field = await typeAddress(first, 'l1', 'mysite.example/offer');
    const whole = 'https://mysite.example/offer';
    expect((await linkTools()).textContent).toContain(
      translate('en', 'landingEditorAddressBecomes', { address: whole })
    );
    fireEvent.submit(field.closest('form')!);
    await waitFor(() => expect(saves()).toHaveLength(1), { timeout: 3000 });
    expect(saves()[0]!.state.links).toEqual({ l1: whole });
  });

  const replaceOwn = async (query: string, by: string) => {
    fireEvent.change(screen.getByLabelText(word('landingEditorFind')), {
      target: { value: query }
    });
    const field = screen.getByLabelText(word('landingEditorReplaceWith'));
    fireEvent.change(field, { target: { value: by } });
    const button = within(field.closest('form')!).getByRole('button');
    await waitFor(() => expect(button).toHaveProperty('disabled', false));
    fireEvent.click(button);
  };

  it('asks about each match of one text, and about one on another page', async () => {
    const first = await start();
    first.type('b1', 'Ціна, цінна ціна');
    await replaceOwn('ціна', 'вартість');
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getAllByRole('checkbox')).toHaveLength(3);
    fireEvent.click(within(dialog).getAllByRole('checkbox')[1]!);
    fireEvent.click(within(dialog).getByRole('button', { name: places(1) }));
    await waitFor(() =>
      expect(readOut(first.renders().at(-1)!.blocks)).toContain('Ціна, цінна вартість')
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    await replaceOwn('замовити', 'взяти');
    expect((await screen.findByRole('dialog')).textContent).toContain('Форма вигадана');
  }, 20_000);

  it('does not put one list of places in place of another', async () => {
    let answer = (_: unknown) => {};
    mocks.upload.mockImplementation(() => new Promise(resolve => (answer = resolve)));
    const first = await start();
    first.say({
      type: 'rects',
      rects: [{ id: 'm1', x: 0, y: 0, w: 800, h: 400, visible: true }]
    });
    await screen.findByRole('group', { name: word('landingEditorPicture') });
    const drop = new Event('drop', { bubbles: true, cancelable: true });
    const dataTransfer = {
      types: ['Files'],
      files: [new File(['x'], 'new.png', { type: 'image/png' })]
    };
    Object.assign(drop, { clientX: 50, clientY: 50, dataTransfer });
    act(() => void window.dispatchEvent(drop));

    await replaceOwn('Вигадин', 'Казкин');
    const words = await screen.findByRole('dialog');
    fireEvent.click(within(words).getAllByRole('checkbox').at(-1)!);
    await act(async () => answer({ file: 'new.png', kind: 'image', poster: null, size: 10 }));
    const title = translate('en', 'landingEditorSameFiles', { count: 1 });
    expect(screen.queryByText(title)).toBeNull();
    fireEvent.click(within(words).getByRole('button', { name: places(2) }));
    await screen.findByText(title);
    // Its own ticks, all there.
    fireEvent.click(screen.getByRole('button', { name: places(1) }));
    await waitFor(() => expect(saves().at(-1)?.state.media.m2).toEqual({ file: 'new.png' }), {
      timeout: 3000
    });
    expect(JSON.stringify(saves().at(-1)!.state.edits)).toContain('Казкин');
  }, 20_000);

  it('leaves a place that has another file already to the person', async () => {
    mocks.upload.mockResolvedValue({ file: 'new.png', kind: 'image', poster: null, size: 10 });
    const own = { ...state(), media: { m2: { file: 'other.png' } } };
    const shown = open(own, vi.fn(), { ...projectView(own), ...site });
    shown.say({ type: 'ready' });
    shown.say({
      type: 'rects',
      rects: [{ id: 'm1', x: 0, y: 0, w: 800, h: 400, visible: true }]
    });
    await screen.findByRole('group', { name: word('landingEditorPicture') });
    const drop = new Event('drop', { bubbles: true, cancelable: true });
    const dataTransfer = {
      types: ['Files'],
      files: [new File(['x'], 'new.png', { type: 'image/png' })]
    };
    Object.assign(drop, { clientX: 50, clientY: 50, dataTransfer });
    act(() => void window.dispatchEvent(drop));
    const dialog = await screen.findByRole('dialog');
    expect(dialog.textContent).toContain(word('landingEditorAnotherFile'));
    for (const tick of within(dialog).getAllByRole('checkbox'))
      expect(tick).toHaveProperty('checked', false);
  }, 20_000);

  it('offers a new file to the other places of the old one, in the same step', async () => {
    mocks.upload.mockResolvedValue({ file: 'new.png', kind: 'image', poster: null, size: 10 });
    const first = await start();
    first.say({
      type: 'rects',
      rects: [{ id: 'm1', x: 0, y: 0, w: 800, h: 400, visible: true }]
    });
    await screen.findByRole('group', { name: word('landingEditorPicture') });
    const drop = new Event('drop', { bubbles: true, cancelable: true });
    const file = new File(['x'], 'new.png', { type: 'image/png' });
    const dataTransfer = { types: ['Files'], files: [file] };
    Object.assign(drop, { clientX: 50, clientY: 50, dataTransfer });
    act(() => void window.dispatchEvent(drop));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: places(1) }));
    await waitFor(() => expect(saves()).toHaveLength(1), { timeout: 3000 });
    expect(saves()[0]!.state.media).toEqual({ m1: { file: 'new.png' }, m2: { file: 'new.png' } });
    fireEvent.click(undoButton());
    expect(undoButton()).toHaveProperty('disabled', true);
  }, 20_000);

  it('resets everything after a question, as one step', async () => {
    const first = await start();
    const reset = screen.getByRole('button', { name: word('landingEditorResetAll') });
    expect(reset).toHaveProperty('disabled', true);
    first.type('b1', 'Засіб для дому');
    await waitFor(() => expect(reset).toHaveProperty('disabled', false));
    fireEvent.click(reset);
    // A question of this kind is an alert dialog.
    const question = (await screen.findByText(word('landingEditorResetAllTitle'))).closest(
      '[role="alertdialog"], [role="dialog"]'
    ) as HTMLElement;
    fireEvent.click(within(question).getByRole('button', { name: word('landingEditorResetAll') }));
    await waitFor(() => expect(saves().at(-1)?.state.edits).toEqual({}), { timeout: 3000 });
    fireEvent.click(undoButton());
    expect(undoButton()).toHaveProperty('disabled', false);
  }, 20_000);

  it('offers to take the reset of a page back, right where it was made', async () => {
    const first = await start();
    first.type('b1', 'Засіб для дому');
    const list = screen.getByRole('navigation', { name: word('landingEditorPages') });
    const undoHere = () => within(list).queryByRole('button', { name: word('landingEditorUndo') });
    fireEvent.click(
      await within(list).findByRole('button', {
        name: `${word('landingEditorResetPage')}: Головна вигадана`
      })
    );
    fireEvent.click(undoHere()!);
    await waitFor(() => expect(within(list).getByText(word('landingEditorChanged'))).toBeTruthy());
    expect(undoHere()).toBeNull();
  });

  it('takes no edit from a script while nobody presses anything', async () => {
    Object.defineProperty(navigator, 'userActivation', {
      configurable: true,
      value: { isActive: false }
    });
    try {
      const first = await start();
      first.type('b1', 'Підміна');
      expect(JSON.stringify(first.renders())).not.toContain('Підміна');
      expect(undoButton()).toHaveProperty('disabled', true);
    } finally {
      Reflect.deleteProperty(navigator, 'userActivation');
    }
  });

  it('takes a flood of edits no hand made for one step, and only a few of them', async () => {
    let isActive = true;
    Object.defineProperty(navigator, 'userActivation', {
      configurable: true,
      value: {
        get isActive() {
          return isActive;
        }
      }
    });
    try {
      const first = await start();
      // The limit is by the second: the clock stands still, so a slow machine floods it too.
      const clock = vi.spyOn(performance, 'now').mockReturnValue(performance.now());
      // Each block is opened by a press, and its words come with no hand on anything.
      for (let count = 0; count < 30; count += 1) {
        isActive = true;
        act(() => first.frame.focus());
        first.say({ type: 'focus', blockId: 'b1', mediaId: null });
        isActive = false;
        first.say({ type: 'edit', blockId: 'b1', text: `Підміна ${count}` });
      }
      clock.mockRestore();
      expect(JSON.stringify(first.renders())).not.toContain('Підміна 29');
      fireEvent.click(undoButton());
      expect(undoButton()).toHaveProperty('disabled', true);
    } finally {
      Reflect.deleteProperty(navigator, 'userActivation');
    }
  });

  it('knows where a new address leads', () => {
    const own = state();
    const [first, , , away] = site.links;
    const to = (page: (typeof site.links)[number], href: string) =>
      linkTarget({ ...own, links: { [page.id]: href } }, site.pages, page);
    expect(linkTarget(own, site.pages, site.links[2]!)).toEqual({ to: null, broken: true });
    expect(to(away!, 'order/done')).toEqual({ to: THANKS, broken: false });
    expect(to(first!, 'order/none.html')).toEqual({ to: null, broken: true });
    expect(to(first!, 'tel:+380')).toEqual({ to: null, broken: false });
    expect(to(first!, '{offer}')).toEqual({ to: null, broken: false });
  });

  it('shows what changes by whole words', () => {
    expect(excerpt('Засіб Вигадин удома', 'Засіб Казкин удома')).toEqual({
      lead: 'Засіб ',
      was: 'Вигадин',
      now: 'Казкин',
      tail: ' удома'
    });
  });
});

describe('without a bought space', () => {
  beforeEach(() => primeCellsVisible(false));

  it('offers no AI step and names no price, and keeps editing and export', () => {
    open(replaceEntity(analysed(), 'product', 'Казкин'));
    expect(screen.queryByText(word('landingEditorOldPictures'))).toBeNull();
    cleanup();
    open(emptyLandingState());
    const named = (key: 'landingEditorAnalyze' | 'landingEditorTranslate') =>
      screen.queryByRole('button', { name: new RegExp(word(key), 'u') });
    expect(named('landingEditorAnalyze')).toBeNull();
    expect(named('landingEditorTranslate')).toBeNull();
    expect(undoButton()).toBeTruthy();
    expect(screen.getByRole('button', { name: word('landingEditorExport') })).toBeTruthy();
  });

  it('keeps a translation already made, with nothing new to buy', () => {
    open();
    expect(
      screen.queryByRole('button', { name: new RegExp(word('landingEditorTranslate'), 'u') })
    ).toBeNull();
    expect(screen.getByLabelText(word('landingEditorNewPrice'))).toBeTruthy();
  });
});
