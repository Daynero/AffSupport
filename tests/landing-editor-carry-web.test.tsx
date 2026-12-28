// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  addPlace,
  alignPlace,
  applyAnalysis,
  changeMedia,
  emptyLandingState,
  movePlace,
  readFrameMessage,
  removeMedia,
  replaceEntity,
  type LandingEditState,
  type LandingMedia,
  type LandingPageMessage,
  type LandingProjectView,
  type LandingSaveRequest,
  type LandingSpot
} from '@video-compressor/shared';

const mocks = vi.hoisted(() => ({
  save: vi.fn(),
  upload: vi.fn(),
  openRecent: vi.fn(),
  capabilities: [] as string[]
}));

vi.mock('../apps/web/src/landing-editor/api', async importOriginal => ({
  ...(await importOriginal<typeof import('../apps/web/src/landing-editor/api')>()),
  saveProject: (id: string, body: unknown) => mocks.save(id, body),
  uploadMedia: (...args: unknown[]) => mocks.upload(...args),
  openRecent: (id: string) => mocks.openRecent(id),
  readThumbnail: async () => null,
  readExport: async () => {
    throw new Error('LANDING_NOT_FOUND');
  }
}));
vi.mock('../apps/web/src/AgentContext', () => ({
  useAgent: () => ({
    connection: 'connected',
    connectedOnce: true,
    capabilities: mocks.capabilities,
    releaseBlocked: false
  }),
  useOptionalAgent: () => null
}));
vi.mock('../apps/web/src/credits/store', () => ({
  useCredits: () => ({ status: { available: 0 } }),
  refreshCredits: async () => undefined
}));

import { ToastProvider } from '../apps/web/src/components/toast';
import { loadLanguage } from '../apps/web/src/dictionaries';
import { translate } from '../apps/web/src/i18n';
import { LandingEditor } from '../apps/web/src/landing-editor/LandingEditor';
import LandingEditorPage from '../apps/web/src/landing-editor/LandingEditorPage';
import { FrameDiff, frameLayout, pageUrl } from '../apps/web/src/landing-editor/frame';
import { fits, isSameKind, kindNow, putBackMedia } from '../apps/web/src/landing-editor/media';

const picture = (id: string, extra: Partial<LandingMedia> = {}): LandingMedia => ({
  id,
  kind: 'image',
  page: 'index.html',
  file: `img/${id}.jpg`,
  sprite: false,
  ...extra
});
const media = [
  picture('m1'),
  picture('m2'),
  picture('m3', { kind: 'background' }),
  picture('m4', { sprite: true })
];
const spots: LandingSpot[] = [
  { page: 'index.html', at: 10, sides: ['before', 'after'] },
  { page: 'index.html', at: 50, sides: ['before', 'after', 'left', 'right'] },
  { page: 'two.html', at: 70, sides: ['before', 'after'] }
];
const BASE = 'http://127.0.0.1:4999/secret/';
const projectView = (state: LandingEditState): LandingProjectView => ({
  id: 'p1',
  revision: 1,
  name: 'landing.zip',
  previewUrl: BASE,
  pages: [{ path: 'index.html', title: 'Вигаданий ленд' }],
  links: [{ id: 'l1', page: 'index.html', via: 'link', href: '#form', to: null, broken: false }],
  blocks: ['b1', 'b2'].map(id => ({ id, page: 'index.html', source: 'Слова', marks: [] })),
  media,
  boxes: Object.fromEntries(
    media.map(({ id }) => [id, [{ v: 1440, w: 800, h: 400, x: 400, m: 2400, a: 0 as const }]])
  ),
  files: {},
  state,
  spots
});

const word = (key: Parameters<typeof translate>[1]) => translate('en', key);
const frames = () =>
  [...document.querySelectorAll('iframe')].filter(one => !one.closest('.landing-editor-measure'));

/** One opening of the page in its frame: what the editor tells it, and a voice for it. */
function stand(frame: HTMLIFrameElement) {
  const channel = new URL(frame.src).searchParams.get('soty-channel')!;
  const sent: LandingPageMessage[] = [];
  vi.spyOn(frame.contentWindow!, 'postMessage').mockImplementation(((message: never) => {
    sent.push(message);
  }) as never);
  const say = (data: object) =>
    act(() => {
      window.dispatchEvent(
        new MessageEvent('message', {
          data: { v: 1, channel, ...data },
          source: frame.contentWindow
        })
      );
    });
  const load = async () => {
    say({ type: 'ready' });
    await waitFor(() => expect(sent.some(({ type }) => type === 'render')).toBe(true));
    say({
      type: 'rects',
      rects: media.map(({ id }, i) => ({ id, x: 0, y: i * 200, w: 800, h: 180, visible: true }))
    });
  };
  /** Carried there by a hand in the frame, and let go. */
  const carry = (id: string, at: number, side: string) => {
    act(() => frame.focus());
    say({ type: 'spot', id, to: { at, side }, near: 'Слова' });
    say({ type: 'move', id, to: { at, side } });
    say({ type: 'spot', id: null, to: null, near: '' });
  };
  return { frame, sent, say, load, carry };
}

async function open(state = emptyLandingState(), renewal?: React.ReactNode) {
  const view = projectView(state);
  render(
    <LandingEditor
      teamId="space-1"
      view={view}
      flow="11111111-1111-4111-8111-111111111111"
      connected
      renewal={renewal}
      onLeave={vi.fn()}
      onReload={vi.fn()}
    />,
    { wrapper: ToastProvider }
  );
  const page = stand(frames()[0]!);
  await page.load();
  await tools('m1');
  return page;
}
const tools = async (id: string) =>
  waitFor(() => {
    const found = document.querySelector<HTMLElement>(
      `.landing-editor-stage:not([aria-hidden]) .landing-editor-tools[data-media="${id}"]`
    );
    expect(found).toBeTruthy();
    return found!;
  });
const press = (inside: HTMLElement, key: Parameters<typeof translate>[1]) =>
  fireEvent.click(within(inside).getByRole('button', { name: word(key) }));
const saves = () => mocks.save.mock.calls.map(call => call[1] as LandingSaveRequest);
const lastState = () => saves().at(-1)!.state;
const dropFile = (y: number, file: File) => {
  const drop = new Event('drop', { bubbles: true, cancelable: true });
  Object.assign(drop, {
    clientX: 50,
    clientY: y,
    dataTransfer: { types: ['Files'], files: [file] }
  });
  act(() => void window.dispatchEvent(drop));
};

beforeEach(async () => {
  await loadLanguage('en');
  localStorage.setItem('language', 'en');
  let revision = 1;
  mocks.save.mockImplementation(async () => ({ revision: ++revision }));
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1440);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(900);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  for (const mock of [mocks.save, mocks.upload, mocks.openRecent]) mock.mockReset();
  localStorage.clear();
});

describe('what the frame says of a picture on its way', () => {
  const head = { v: 1, channel: 'c' };
  const to = { at: 50, side: 'left' };

  it('is read field by field', () => {
    expect(readFrameMessage({ ...head, type: 'move', id: 'm1', to, more: 1 }, 'c')).toEqual({
      type: 'move',
      id: 'm1',
      to
    });
    expect(
      readFrameMessage({ ...head, type: 'spot', id: 'n1', to, near: 'x'.repeat(500) }, 'c')
    ).toEqual({ type: 'spot', id: 'n1', to, near: 'x'.repeat(60) });
    expect(readFrameMessage({ ...head, type: 'spot', id: null, to, near: 1 }, 'c')).toEqual({
      type: 'spot',
      id: null,
      to: null,
      near: ''
    });
    expect(readFrameMessage({ ...head, type: 'scrolled', y: 5 }, 'c')).toEqual({
      type: 'scrolled',
      y: 5,
      asked: false
    });
    const scrolled = { ...head, type: 'scrolled', y: 5, asked: true };
    const near = { at: 50, top: -12.5 };
    expect(readFrameMessage({ ...scrolled, near: { ...near, more: 1 } }, 'c')).toEqual({
      type: 'scrolled',
      y: 5,
      asked: true,
      near
    });
    for (const bad of [null, 7, { at: -1, top: 0 }, { at: 1.5, top: 0 }, { at: 5, top: NaN }])
      expect(readFrameMessage({ ...scrolled, near: bad }, 'c')).not.toHaveProperty('near');
  });

  it.each([
    { type: 'move', id: 'm1', to: null },
    { type: 'move', id: '__proto__', to },
    { type: 'move', id: 'm1', to: { at: -1, side: 'left' } },
    { type: 'move', id: 'm1', to: { at: 1.5, side: 'left' } },
    { type: 'move', id: 'm1', to: { at: '50', side: 'left' } },
    { type: 'move', id: 'm1', to: { at: 50, side: 'inside' } },
    { type: 'spot', id: 7, to, near: '' },
    { type: 'spot', id: 'm1', to: { at: 50 }, near: '' },
    { type: 'scrolled', y: NaN },
    { type: 'scrolled', y: -4 }
  ])('is refused: %j', message => {
    expect(readFrameMessage({ ...head, ...message }, 'c')).toBeNull();
  });
});

describe('a picture carried by hand', () => {
  it('goes to its place, is written at once and stays in a frame that opens under the old one', async () => {
    const page = await open();
    page.say({ type: 'scrolled', y: 340, asked: false });
    page.carry('m1', 50, 'after');
    const { sent } = page;
    // In the frame it stands there already, before anything is opened.
    await waitFor(() =>
      expect(sent.filter(one => one.type === 'render').at(-1)).toMatchObject({
        places: { m1: { at: 50, side: 'after' } }
      })
    );
    await waitFor(
      () => expect(lastState().places).toEqual({ m1: { to: { at: 50, side: 'after' } } }),
      {
        timeout: 400
      }
    );
    await waitFor(() => expect(frames()).toHaveLength(2));
    expect(page.frame.isConnected).toBe(true);
    expect(page.frame.closest('[aria-hidden]')).toBeNull();
    const next = stand(frames().find(one => one !== page.frame)!);
    expect(next.frame.closest('[aria-hidden]')).toBeTruthy();
    expect(next.frame.getAttribute('sandbox')).toBe('allow-scripts');
    await next.load();
    await waitFor(() =>
      expect(next.sent).toContainEqual(expect.objectContaining({ type: 'scroll', y: 340 }))
    );
    expect(page.frame.closest('[aria-hidden]')).toBeNull();
    next.say({ type: 'scrolled', y: 340, asked: true });
    await waitFor(() => expect(next.frame.closest('[aria-hidden]')).toBeNull());
    // The old one has not been moved in the document: it would have loaded anew.
    expect(frames()[0]).toBe(page.frame);
    await waitFor(() => expect(frames()).toEqual([next.frame]), { timeout: 1500 });

    fireEvent.click(screen.getByRole('button', { name: word('landingEditorUndo') }));
    await waitFor(() => expect(lastState().places).toEqual({}));
  });

  it('takes nothing from the frame that a hand did not do', async () => {
    const { say, carry, frame } = await open();
    const undo = screen.getByRole<HTMLButtonElement>('button', { name: word('landingEditorUndo') });
    const to = { at: 50, side: 'after' };
    // No hand is in the frame.
    act(() => document.body.focus());
    say({ type: 'spot', id: 'm1', to, near: '' });
    say({ type: 'move', id: 'm1', to });
    expect(undo.disabled).toBe(true);
    act(() => frame.focus());
    // Never shown where it would stand, or shown elsewhere.
    say({ type: 'move', id: 'm1', to });
    say({ type: 'spot', id: 'm1', to: { at: 10, side: 'after' }, near: '' });
    say({ type: 'move', id: 'm1', to });
    say({ type: 'spot', id: null, to: null, near: '' });
    // A place of another page, a side it has not, no place at all.
    carry('m1', 70, 'after');
    carry('m1', 10, 'left');
    carry('m1', 51, 'after');
    // A background, a piece of a common picture, a picture the page has not.
    carry('m3', 50, 'after');
    carry('m4', 50, 'after');
    carry('m9', 50, 'after');
    expect(undo.disabled).toBe(true);
    // The page moves it by a script while no key or button was pressed.
    Object.defineProperty(navigator, 'userActivation', {
      value: { isActive: false },
      configurable: true
    });
    carry('m1', 50, 'after');
    expect(undo.disabled).toBe(true);
    Reflect.deleteProperty(navigator, 'userActivation');
    carry('m1', 50, 'after');
    expect(undo.disabled).toBe(false);
  });

  it('is not carried faster than a hand can', async () => {
    const { carry } = await open();
    const undo = screen.getByRole<HTMLButtonElement>('button', { name: word('landingEditorUndo') });
    // All within one second, however slow the machine is.
    const now = performance.now();
    vi.spyOn(performance, 'now').mockReturnValue(now);
    for (let i = 0; i < 20; i += 1) carry('m1', i % 2 ? 10 : 50, 'after');
    let steps = 0;
    for (; !undo.disabled && steps < 30; steps += 1) fireEvent.click(undo);
    expect(steps).toBe(5);
  });

  it('goes once for one hold: the next one needs a hand again', async () => {
    const { say, carry, frame } = await open();
    const undo = screen.getByRole<HTMLButtonElement>('button', { name: word('landingEditorUndo') });
    carry('m1', 50, 'after');
    // The page has its shortcuts back.
    expect(document.activeElement).not.toBe(frame);
    say({ type: 'spot', id: 'm1', to: { at: 10, side: 'after' }, near: '' });
    say({ type: 'move', id: 'm1', to: { at: 10, side: 'after' } });
    fireEvent.click(undo);
    expect(undo.disabled).toBe(true);
  });

  it('stands over the page when that is chosen, and is told where by the frame', async () => {
    const { sent, say } = await open();
    const over = { type: 'free', id: 'm1', x: 25, y: -40 };
    // Nobody asked.
    say(over);
    press(await tools('m1'), 'landingEditorAlign');
    fireEvent.click(await screen.findByRole('menuitemradio', { name: word('landingEditorFree') }));
    await waitFor(() => expect(sent.at(-1)).toMatchObject({ type: 'free', id: 'm1' }));
    expect(saves()).toHaveLength(0);
    say(over);
    say({ ...over, x: 99 });
    await waitFor(() => expect(lastState().places).toEqual({ m1: { free: { x: 25, y: -40 } } }));
    // Sideways it goes back into the flow, in one step.
    press(await tools('m1'), 'landingEditorAlign');
    fireEvent.click(
      await screen.findByRole('menuitemradio', { name: word('landingEditorAlignLeft') })
    );
    await waitFor(() => expect(lastState().places).toEqual({ m1: { align: 'left' } }));
  });

  it('keeps the size it is pulled to while the corner is past the edge of the stage', async () => {
    const { say } = await open();
    await tools('m1');
    const corner = document.querySelector<HTMLElement>('.landing-editor-corner')!;
    fireEvent.pointerDown(corner, { button: 0, clientX: 800, clientY: 180 });
    fireEvent.pointerMove(corner, { clientX: 700, clientY: 180 });
    say({
      type: 'rects',
      rects: [{ id: 'm1', x: 0, y: 0, w: 700, h: 1200, visible: true }]
    });
    await act(async () => void (await new Promise(resolve => setTimeout(resolve, 50))));
    expect(corner.isConnected).toBe(true);
    fireEvent.pointerUp(corner);
    await waitFor(() => expect(lastState().media.m1!.scale).toBeLessThan(100));
  });

  it('holds nothing back when undo takes away the field on its way', async () => {
    const { say, sent } = await open();
    fireEvent.click(screen.getByRole('button', { name: word('landingEditorAdd') }));
    await waitFor(() => expect(sent.at(-1)).toMatchObject({ type: 'middle' }));
    say({ type: 'middle', to: { at: 10, side: 'after' } });
    await waitFor(() => expect(frames()).toHaveLength(2));
    const next = stand(frames()[1]!);
    next.say({ type: 'ready' });
    next.say({
      type: 'rects',
      rects: [{ id: 'n1', x: 0, y: 0, w: 800, h: 180, visible: true }]
    });
    await waitFor(() => expect(frames()).toHaveLength(1));
    const grip = within(await tools('n1')).getByRole('button', { name: word('landingEditorMove') });
    act(() => grip.focus());
    fireEvent.keyDown(grip, { key: 'ArrowDown' });
    next.say({ type: 'spot', id: 'n1', to: { at: 50, side: 'left' }, near: '' });
    fireEvent.click(screen.getByRole('button', { name: word('landingEditorUndo') }));
    await waitFor(() =>
      expect(next.sent.some(one => one.type === 'step' && one.key === 'cancel')).toBe(true)
    );
    next.say({ type: 'spot', id: null, to: null, near: '' });
    // The page without the field is opened: no hand is on the old one.
    await waitFor(() => expect(frames()).toHaveLength(2), { timeout: 3000 });
  });

  /** A picture was moved and the next frame is ready: it only has to say that it looks the same. */
  const almostOpen = async () => {
    const page = await open();
    page.carry('m1', 50, 'after');
    await waitFor(() => expect(frames()).toHaveLength(2));
    const next = stand(frames().find(one => one !== page.frame)!);
    await next.load();
    await waitFor(() => expect(next.sent.some(one => one.type === 'scroll')).toBe(true));
    return { page, next, come: () => next.say({ type: 'scrolled', y: 0, asked: true }) };
  };
  const isLive = ({ frame }: { frame: HTMLIFrameElement }) =>
    frame.isConnected && !frame.closest('[aria-hidden]');
  const gripOf = async (id: string) =>
    (await tools(id)).querySelector<HTMLElement>('.landing-editor-grip')!;

  it('keeps the frame under a hand from the press on, and opens the new one after it', async () => {
    const { page, come } = await almostOpen();
    const grip = await gripOf('m2');
    fireEvent.pointerDown(grip, { button: 0, buttons: 1, clientX: 100, clientY: 300 });
    come();
    await act(async () => void (await new Promise(resolve => setTimeout(resolve, 50))));
    expect(isLive(page)).toBe(true);
    expect(grip.isConnected).toBe(true);
    fireEvent.pointerMove(grip, { buttons: 1, clientX: 100, clientY: 340 });
    page.say({ type: 'spot', id: 'm2', to: { at: 10, side: 'before' }, near: '' });
    fireEvent.pointerUp(grip, { clientX: 100, clientY: 340 });
    expect(page.sent.at(-1)).toMatchObject({ type: 'drag', id: 'm2', phase: 'drop' });
    page.say({ type: 'move', id: 'm2', to: { at: 10, side: 'before' } });
    page.say({ type: 'spot', id: null, to: null, near: '' });
    await waitFor(() => expect(lastState().places.m2).toEqual({ to: { at: 10, side: 'before' } }));
    await waitFor(() => expect(frames().some(one => one !== page.frame)).toBe(true), {
      timeout: 3000
    });
  });

  it('opens the new frame by the piece that was seen, not by the number alone', async () => {
    const page = await open();
    const near = { at: 50, top: 120 };
    page.say({ type: 'scrolled', y: 900, asked: false, near });
    page.carry('m1', 50, 'after');
    await waitFor(() => expect(frames()).toHaveLength(2));
    const next = stand(frames().find(one => one !== page.frame)!);
    await next.load();
    await waitFor(() =>
      expect(next.sent.find(one => one.type === 'scroll')).toMatchObject({ y: 900, near })
    );
  });

  it('has its handle free of the buttons of the link it is in', async () => {
    const page = await open();
    // Higher than the window; the link around it is as low as a line of words.
    const picture = { id: 'm1', x: 400, y: 50, w: 640, h: 840, visible: true };
    page.say({ type: 'rects', rects: [picture] });
    page.say({ type: 'link', rect: { id: 'l1', x: 400, y: 876, w: 640, h: 18, visible: true } });
    // The row of the picture is the last 56 px of it, and these stand right above.
    await waitFor(() => {
      const link = document.querySelector<HTMLElement>('.landing-editor-link');
      expect(link?.style.top).toBe(`${890 - 56 - 48}px`);
    });
  });

  it('keeps the frame while a picture is pressed in it', async () => {
    const { page, come } = await almostOpen();
    page.say({ type: 'hold', on: true });
    come();
    await act(async () => void (await new Promise(resolve => setTimeout(resolve, 50))));
    expect(isLive(page)).toBe(true);
    page.say({ type: 'hold', on: false });
    // Another one is opened in place of the one that was not let in.
    await waitFor(() => expect(frames().some(one => one !== page.frame)).toBe(true), {
      timeout: 3000
    });
  });

  it.each(['lostPointerCapture', 'pointerMove'] as const)(
    'is let go where it was seen last when the end of the press is only told by %s',
    async name => {
      const { sent } = await open();
      const grip = await gripOf('m1');
      fireEvent.pointerDown(grip, { button: 0, buttons: 1, clientX: 100, clientY: 100 });
      fireEvent.pointerMove(grip, { buttons: 1, clientX: 100, clientY: 340 });
      expect(sent.at(-1)).toMatchObject({ type: 'drag', phase: 'move', y: 340 });
      fireEvent[name](grip, { buttons: 0, clientX: 500, clientY: 20 });
      expect(sent.at(-1)).toMatchObject({ type: 'drag', phase: 'drop', x: 100, y: 340 });
      const told = sent.length;
      fireEvent.pointerMove(grip, { buttons: 0, clientX: 300, clientY: 300 });
      expect(sent).toHaveLength(told);
    }
  );

  it('lets the buttons go when the page never took it', async () => {
    await open();
    const button = () =>
      document.querySelector<HTMLElement>('.landing-editor-tools[data-media="m1"]')!;
    const grip = within(await tools('m1')).getByRole('button', { name: word('landingEditorMove') });
    act(() => grip.focus());
    fireEvent.keyDown(grip, { key: 'ArrowDown' });
    // Another change of the places is to be opened, and it is when nobody holds the page.
    press(await tools('m2'), 'landingEditorRemove');
    expect(button()).toBeTruthy();
    await act(async () => void (await new Promise(resolve => setTimeout(resolve, 300))));
    expect(frames()).toHaveLength(1);
    await waitFor(() => expect(frames()).toHaveLength(2), { timeout: 3000 });
  });

  it('is carried by the handle with the keys, and says where to', async () => {
    const { sent, say } = await open();
    const grip = within(await tools('m1')).getByRole('button', { name: word('landingEditorMove') });
    act(() => grip.focus());
    fireEvent.keyDown(grip, { key: 'ArrowDown' });
    say({ type: 'spot', id: 'm1', to: { at: 50, side: 'left' }, near: 'Слова' });
    expect(sent.at(-1)).toMatchObject({ type: 'step', id: 'm1', key: 'down' });
    expect(
      await screen.findByText(translate('en', 'landingEditorSpotLeft', { near: 'Слова' }))
    ).toBeTruthy();
    fireEvent.keyDown(grip, { key: 'Escape' });
    expect(sent.some(one => one.type === 'step' && one.key === 'cancel')).toBe(true);
    say({ type: 'spot', id: null, to: null, near: '' });
    expect(saves()).toHaveLength(0);
  });
});

describe('an added and a removed picture', () => {
  it('stands in the middle of what is seen, and is chosen', async () => {
    const { sent, say } = await open();
    fireEvent.click(screen.getByRole('button', { name: word('landingEditorAdd') }));
    await waitFor(() => expect(sent.at(-1)).toMatchObject({ type: 'middle' }));
    say({ type: 'middle', to: { at: 10, side: 'after' } });
    await waitFor(() => expect(lastState().added).toEqual({ n1: { page: 'index.html' } }));
    expect(lastState().places.n1).toEqual({ to: { at: 10, side: 'after' } });
  });

  it('is put at the end when the frame names a place the page has not', async () => {
    const { sent, say } = await open();
    fireEvent.click(screen.getByRole('button', { name: word('landingEditorAdd') }));
    await waitFor(() => expect(sent.at(-1)).toMatchObject({ type: 'middle' }));
    say({ type: 'middle', to: { at: 999, side: 'after' } });
    await waitFor(() => expect(lastState().places.n1).toEqual({ to: { at: 50, side: 'after' } }));
  });

  it('comes back by the toast, alone when more was done since', async () => {
    await open();
    press(await tools('m1'), 'landingEditorRemove');
    await waitFor(() => expect(lastState().places).toEqual({ m1: { gone: true } }));
    press(await tools('m2'), 'landingEditorRemove');
    await waitFor(() => expect(lastState().places.m2).toEqual({ gone: true }));
    await screen.findAllByText(word('landingEditorRemoved'));
    const back = document.querySelector<HTMLElement>('.ui-toast-action')!;
    expect(back.textContent).toBe(word('landingEditorUndo'));
    fireEvent.click(back);
    await waitFor(() => expect(Object.keys(lastState().places)).toHaveLength(1));
  });

  it('leaves the focus on the page when it goes', async () => {
    await open();
    const button = within(await tools('m1')).getByRole('button', {
      name: word('landingEditorRemove')
    });
    act(() => button.focus());
    fireEvent.click(button);
    expect(document.activeElement?.className).toBe('landing-editor-stage');
  });

  it('opens no frame while a file is being chosen', async () => {
    const page = await open();
    press(await tools('m2'), 'landingEditorReplace');
    page.carry('m1', 50, 'after');
    await waitFor(() => expect(saves()).not.toHaveLength(0));
    await act(async () => void (await new Promise(resolve => setTimeout(resolve, 80))));
    expect(frames()).toHaveLength(1);
    const input = document.querySelector<HTMLElement>(
      '.landing-editor-stage:not([aria-hidden]) input[type="file"]'
    )!;
    act(() => void input.dispatchEvent(new Event('cancel')));
    await waitFor(() => expect(frames()).toHaveLength(2));
  });

  it('stops the file on its way to it', async () => {
    let done = (_: unknown) => {};
    mocks.upload.mockImplementation(() => new Promise(resolve => (done = resolve)));
    await open();
    dropFile(50, new File(['x'], 'new.mp4', { type: 'video/mp4' }));
    await waitFor(() => expect(mocks.upload).toHaveBeenCalled());
    press(await tools('m1'), 'landingEditorRemove');
    await act(async () => done({ file: 'new.mp4', kind: 'video', poster: null, size: 1 }));
    await waitFor(() => expect(lastState().places.m1).toEqual({ gone: true }));
    expect(lastState().media).toEqual({});
  });
});

describe('a file of another kind', () => {
  it('takes the place of a picture', async () => {
    mocks.upload.mockResolvedValue({ file: 'new.mp4', kind: 'video', poster: null, size: 1 });
    const { sent } = await open();
    dropFile(50, new File(['x'], 'new.mp4', { type: 'video/mp4' }));
    await waitFor(() =>
      expect(sent.filter(one => one.type === 'render').at(-1)).toMatchObject({
        media: { m1: { url: `${BASE}m/new.mp4`, kind: 'video' } }
      })
    );
  });

  it('is told by the file that stands there', () => {
    const video = new File([], 'a.mp4', { type: 'video/mp4' });
    const gif = new File([], 'a.gif', { type: 'image/gif' });
    expect([fits(media[0]!, video), fits(media[0]!, gif)]).toEqual([true, true]);
    expect([fits(media[2]!, video), fits(media[2]!, gif)]).toEqual([false, true]);
    expect([isSameKind(media[0]!, video), isSameKind(media[0]!, gif)]).toEqual([false, true]);
    const files = { 'n.mp4': { file: 'n.mp4', kind: 'video' as const, poster: null, size: 1 } };
    expect(kindNow(media[0]!, { file: 'n.mp4' }, files)).toBe('video');
    expect(kindNow(media[0]!, undefined, files)).toBe('image');
  });
});

describe('a Soty that cannot lay out a page yet', () => {
  it('is asked to be updated, and nothing changes', async () => {
    // As it opens a landing: it knows nothing of places and added fields.
    const { places, added, ...old } = emptyLandingState();
    expect([places, added]).toEqual([{}, {}]);
    await open(old as LandingEditState, <button>Newer Soty</button>);
    const asked = () => screen.queryByRole('button', { name: 'Newer Soty' });
    const close = () =>
      fireEvent.click(screen.getAllByRole('button', { name: word('toastDismiss') })[0]!);
    expect(asked()).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: word('landingEditorAdd') }));
    expect(asked()).toBeTruthy();
    close();
    expect(asked()).toBeNull();
    press(await tools('m1'), 'landingEditorRemove');
    expect(asked()).toBeTruthy();
    close();
    const grip = within(await tools('m1')).getByRole('button', { name: word('landingEditorMove') });
    fireEvent.keyDown(grip, { key: 'ArrowDown' });
    expect(asked()).toBeTruthy();
    close();
    dropFile(50, new File(['x'], 'new.mp4', { type: 'video/mp4' }));
    expect(asked()).toBeTruthy();
    expect(mocks.upload).not.toHaveBeenCalled();
    expect(frames()).toHaveLength(1);
    expect(
      screen.getByRole<HTMLButtonElement>('button', { name: word('landingEditorUndo') }).disabled
    ).toBe(true);
    // What it could do before, it does.
    mocks.upload.mockResolvedValue({ file: 'new.png', kind: 'image', poster: null, size: 1 });
    dropFile(50, new File(['x'], 'new.png', { type: 'image/png' }));
    await waitFor(() => expect(lastState().media).toEqual({ m1: { file: 'new.png' } }), {
      timeout: 2000
    });
  });

  it('is asked for as well when a video is put from the list of pictures to replace', async () => {
    const words = { text: 'ВИГАДИН лікує', language: 'uk' };
    const analysed = applyAnalysis(emptyLandingState(), [], {
      language: 'uk',
      product: { value: 'Вигадин', forms: { n: 'Вигадин' } }
    } as Parameters<typeof applyAnalysis>[2]);
    const state = {
      ...replaceEntity(analysed, 'product', 'Казкин'),
      pictures: { m1: true },
      drawn: { m1: words }
    };
    const put = () => {
      const row = screen.getByText(words.text).closest('li')!;
      fireEvent.change(row.querySelector('input[type=file]')!, {
        target: { files: [new File(['x'], 'clip.mp4', { type: 'video/mp4' })] }
      });
    };
    await open(state, <button>Newer Soty</button>);
    put();
    expect(screen.queryByRole('button', { name: 'Newer Soty' })).toBeTruthy();
    expect(mocks.upload).not.toHaveBeenCalled();
    cleanup();
    mocks.upload.mockResolvedValue({ file: 'clip.mp4', kind: 'video', poster: null, size: 1 });
    await open(state);
    put();
    await waitFor(() => expect(screen.queryByText(words.text)).toBeNull());
    expect(mocks.upload).toHaveBeenCalledTimes(1);
  });
});

describe('the page of the editor', () => {
  it.each([
    [['landing-editor-v1'], true],
    [['landing-editor-v1', 'landing-layout-v1'], false]
  ])('with a Soty that can do %j', async (capabilities, asks) => {
    mocks.capabilities = capabilities;
    mocks.openRecent.mockResolvedValue(projectView(emptyLandingState()));
    render(<LandingEditorPage teamId="space-1" project="p1" onOpen={vi.fn()} onLeave={vi.fn()} />, {
      wrapper: ToastProvider
    });
    await waitFor(() => expect(frames()).toHaveLength(1));
    const page = stand(frames()[0]!);
    await page.load();
    press(await tools('m1'), 'landingEditorRemove');
    if (asks) expect(screen.getByRole('button', { name: word('agentLockUpdate') })).toBeTruthy();
    else {
      expect(screen.queryByRole('button', { name: word('agentLockUpdate') })).toBeNull();
      await waitFor(() => expect(lastState().places).toEqual({ m1: { gone: true } }));
    }
  });
});

describe('what is laid out in a frame', () => {
  const base = emptyLandingState();
  const contentOf = (state: LandingEditState) => ({
    state,
    blocks: [],
    boxes: projectView(state).boxes,
    files: {},
    language: '',
    query: '',
    previewUrl: BASE,
    layout: frameLayout(state, media, spots, 'index.html')
  });

  it('is only what may be carried on this page', () => {
    const { state } = addPlace(movePlace(base, 'm2', { at: 50, side: 'left' }), 'index.html', {
      at: 50,
      side: 'left'
    });
    const layout = frameLayout(removeMedia(state, 'm1'), media, spots, 'index.html');
    expect(layout.media).toEqual(['m2', 'n1']);
    expect(layout.spots.map(({ at }) => at)).toEqual([10, 50]);
    expect(Object.keys(layout.placed)).toEqual(['m2', 'n1']);
    // An older Soty names no places: nothing may be carried.
    expect(frameLayout(base, media, [], 'index.html').media).toEqual([]);
  });

  it('is told apart from what was moved since the frame opened', () => {
    const moved = movePlace(base, 'm1', { at: 50, side: 'after' });
    const since = new FrameDiff(base);
    since.reset();
    expect(since.next(contentOf(moved))!.places).toEqual({ m1: { at: 50, side: 'after' } });
    const already = new FrameDiff(moved);
    already.reset();
    expect(already.next(contentOf(moved))!.places).toBeUndefined();
  });

  it('has the rules of a place for what was moved, and those of a size for the rest', () => {
    const state = changeMedia(alignPlace(base, 'm1', 'right'), 'm2', { scale: 50 });
    const { css } = new FrameDiff(state).next(contentOf(state))!;
    expect(css).toContain('margin-left:auto');
    expect(css).toMatch(/m2/u);
  });

  it('asks for the page as it came only to measure it', () => {
    expect(pageUrl(BASE, 'index.html', 'c', { original: true })).toContain('original=1');
    expect(pageUrl(BASE, 'index.html', 'c')).not.toContain('original');
  });

  it('puts a removed field back with all it had', () => {
    const { state } = addPlace(base, 'index.html', { at: 10, side: 'after' });
    const full = changeMedia(state, 'n1', { file: 'a.png' });
    expect(putBackMedia(removeMedia(full, 'n1'), full, 'n1')).toEqual(full);
    // Its number went to another one meanwhile.
    const other = addPlace(removeMedia(full, 'n1'), 'index.html', { at: 50, side: 'after' }).state;
    const back = putBackMedia(other, full, 'n1');
    expect(back.added).toEqual({ n1: { page: 'index.html' }, n2: { page: 'index.html' } });
    expect(back.places.n2).toEqual({ to: { at: 10, side: 'after' } });
    expect(back.media).toEqual({ n2: { file: 'a.png' } });
    const hidden = removeMedia(base, 'm1');
    expect(putBackMedia(hidden, base, 'm1')).toEqual(base);
  });
});
