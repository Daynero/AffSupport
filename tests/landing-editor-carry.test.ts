import { chromium, type Frame, type Page } from 'playwright-core';
import { describe, expect } from 'vitest';
import { LANDING_BRIDGE_VERSION, readFrameMessage } from '../packages/shared/src/index.js';
import { LANDING_BRIDGE_SOURCE } from '../apps/agent/src/landing-editor/bridge.js';
import { itRequiring, requirePath } from './support/requires.js';
import { waitFor } from './support/wait.js';

const browser = { ...requirePath(chromium.executablePath()), names: ['chromium'] };
const channel = 'c'.repeat(16);

const svg =
  '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100"><rect width="200" height="100"/></svg>';
/** Two words with a picture between them, as the agent marks a page for its frame. */
const html = `<!doctype html><html><head><script>${LANDING_BRIDGE_SOURCE}</script></head>
  <body style="margin:0">
  <p data-soty-at="10" style="height:100px;margin:0">First</p>
  <img data-soty-at="20" data-soty-media="m1" src="/a.svg" style="display:block">
  <p data-soty-at="30" style="height:100px;margin:0">Second</p>
  <p data-soty-at="40" style="height:100px;margin:0"><span style="display:block">Third</span>w<b>ord</b></p></body></html>`;
const spots = [10, 20, 30, 40].map(at => ({ at, sides: ['before', 'after'] }));

interface Stand {
  page: Page;
  frame: Frame;
  /** What the editor would read of what the frame said, the newest last. */
  said: (type: string) => Promise<ReturnType<typeof readFrameMessage>[]>;
  tell: (message: object) => Promise<void>;
}

async function inFrame(run: (stand: Stand) => Promise<void>): Promise<void> {
  const chrome = await chromium.launch();
  try {
    const page = await chrome.newPage();
    await page.route('**/*', route =>
      route.request().url().includes('.svg')
        ? route.fulfill({ contentType: 'image/svg+xml', body: svg })
        : route.fulfill({
            contentType: 'text/html',
            body: route.request().url().includes('/frame')
              ? html
              : `<body style="margin:0"><script>window.said=[];addEventListener('message',e=>said.push(e.data))</script>
                <iframe sandbox="allow-scripts" style="border:0" width="600" height="600" src="/frame?soty-channel=${channel}"></iframe>`
          })
    );
    await page.goto('http://preview.test/');
    const said: Stand['said'] = async type =>
      (await page.evaluate(() => (window as unknown as { said: unknown[] }).said))
        .map(one => readFrameMessage(one, channel))
        .filter(one => one?.type === type);
    const tell: Stand['tell'] = message =>
      page.evaluate(
        data => document.querySelector('iframe')!.contentWindow!.postMessage(data, '*'),
        { v: LANDING_BRIDGE_VERSION, channel, ...message }
      );
    await waitFor(async () => (await said('ready')).length > 0, { describe: 'the page' });
    await tell({ type: 'spots', spots, media: ['m1'], placed: {}, free: { free: [], phone: [] } });
    await run({ page, frame: page.frames()[1]!, said, tell });
  } finally {
    await chrome.close();
  }
}

describe('a picture carried in the frame', () => {
  itRequiring(
    browser,
    'is dropped where the line is, and stays when Escape is pressed or it is only clicked',
    () =>
      inFrame(async ({ page, said }) => {
        const pressAndCarry = async () => {
          await page.mouse.move(100, 150);
          await page.mouse.down();
          await page.mouse.move(110, 200, { steps: 3 });
          await page.mouse.move(100, 385, { steps: 5 });
          await waitFor(async () => (await said('spot')).length > 0, { describe: 'the line' });
        };
        await page.mouse.click(100, 150);
        expect(await said('spot')).toEqual([]);

        await pressAndCarry();
        expect((await said('spot')).at(-1)).toMatchObject({ id: 'm1', to: { at: 40 } });
        await page.keyboard.press('Escape');
        await waitFor(
          async () => ((await said('spot')).at(-1) as { id: string | null }).id === null,
          { describe: 'the end of it' }
        );
        await page.mouse.up();
        expect(await said('move')).toEqual([]);

        await pressAndCarry();
        await page.mouse.up();
        await waitFor(async () => (await said('move')).length > 0, { describe: 'the drop' });
        expect(await said('move')).toEqual([
          { type: 'move', id: 'm1', to: { at: 40, side: 'after' } }
        ]);
      }),
    60_000
  );

  itRequiring(
    browser,
    'goes from place to place by the keys, and only what the editor allows',
    () =>
      inFrame(async ({ said, tell }) => {
        await tell({ type: 'step', id: 'm7', key: 'down' });
        await tell({ type: 'step', id: 'm1', key: 'down' });
        // It is taken first, then stands somewhere.
        type Spot = { id: string; to: { at: number } | null; near: string };
        const stands = async () => ((await said('spot')) as Spot[]).find(({ to }) => to);
        await waitFor(async () => Boolean(await stands()), { describe: 'a place' });
        // Before the second words it stands already: the next place is past them.
        const next = { at: 40, side: 'before' };
        expect(await stands()).toEqual({ type: 'spot', id: 'm1', to: next, near: 'Third word' });
        await tell({ type: 'step', id: 'm1', key: 'drop' });
        await waitFor(async () => (await said('move')).length > 0, { describe: 'the drop' });
        expect(await said('move')).toEqual([{ type: 'move', id: 'm1', to: next }]);
      }),
    60_000
  );

  itRequiring(
    browser,
    'stands there at once when the page is told so, and the middle is a place of the page',
    () =>
      inFrame(async ({ frame, said, tell }) => {
        await tell({
          type: 'render',
          blocks: {},
          media: {},
          css: '',
          language: 'en',
          places: { m1: { at: 40, side: 'after' } }
        });
        const order = () =>
          frame.evaluate(() => {
            const last = [...document.querySelectorAll('p')].at(-1)!;
            const seen = document.querySelector('img')!.getBoundingClientRect();
            return seen.top >= last.getBoundingClientRect().bottom - 1 && seen.height === 100;
          });
        await waitFor(order, { describe: 'the picture under the words' });
        await tell({ type: 'middle' });
        await waitFor(async () => (await said('middle')).length > 0, { describe: 'the middle' });
        const [middle] = (await said('middle')) as { to: { at: number } }[];
        expect(spots.map(({ at }) => at)).toContain(middle!.to.at);
      }),
    60_000
  );

  itRequiring(
    browser,
    'stands over the page where it is let go, and at once stays where it was',
    () =>
      inFrame(async ({ page, frame, said, tell }) => {
        const free = 'img{position:absolute;inset:auto;translate:0% 0px}';
        type Free = { x: number; y: number };
        const told = async () => (await said('free')) as unknown as Free[];
        await tell({ type: 'free', id: 'm1', css: free });
        await waitFor(async () => (await told()).length > 0, { describe: 'its place' });
        expect((await told())[0]).toEqual({ type: 'free', id: 'm1', x: 0, y: 0 });

        // A phone: between it and a computer everything is in the flow.
        await page.evaluate(() => void (document.querySelector('iframe')!.width = '500'));
        const screen = { free: ['m1'], phone: ['m1'] };
        await tell({ type: 'spots', spots, media: ['m1'], placed: {}, free: screen });
        await tell({ type: 'render', blocks: {}, media: {}, css: free, language: 'en' });
        const left = () =>
          frame.evaluate(() => {
            const { left: x, top: y } = document.querySelector('img')!.getBoundingClientRect();
            return { x, y };
          });
        await waitFor(async () => (await left()).y === 100, { describe: 'the picture' });
        await page.mouse.move(50, 150);
        await page.mouse.down();
        await page.mouse.move(70, 170, { steps: 3 });
        await page.mouse.move(150, 200, { steps: 5 });
        await waitFor(async () => (await left()).x === 100, { describe: 'the hand' });
        await page.keyboard.press('Escape');
        await page.mouse.up();
        await waitFor(async () => (await left()).x === 0, { describe: 'its old place' });
        expect(await told()).toHaveLength(1);

        await page.mouse.move(50, 150);
        await page.mouse.down();
        await page.mouse.move(150, 200, { steps: 5 });
        await page.mouse.up();
        await waitFor(async () => (await told()).length > 1, { describe: 'the drop' });
        // A picture 200 px wide: half of itself to the right.
        expect((await told())[1]).toEqual({ type: 'free', id: 'm1', x: 50, y: 50 });
        // No further than the edge of the page.
        await tell({ type: 'drag', id: 'm1', phase: 'move', x: 100, y: 200 });
        await tell({ type: 'drag', id: 'm1', phase: 'move', x: -900, y: 200 });
        await tell({ type: 'drag', id: 'm1', phase: 'drop', x: -900, y: 200 });
        await waitFor(async () => (await told()).length > 2, { describe: 'the edge' });
        expect((await told())[2]!.x).toBe(0);
      }),
    60_000
  );
});
