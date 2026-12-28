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

/** As sales pages are made: a link takes the presses of its picture, a header sticks, a script counts. */
const linked = `<!doctype html><html><head><script>${LANDING_BRIDGE_SOURCE}</script>
  <style>body{margin:0}.img a img{pointer-events:none;display:block}p{height:100px;margin:0}
  header{position:sticky;top:0;height:40px;background:#222;color:#fff;z-index:5}</style></head><body>
  <header><b id="online">200</b> online</header>
  <p data-soty-at="10">First</p>
  <div class="img" data-soty-at="20"><a href="#order"><img data-soty-media="m1" src="/a.svg"></a></div>
  <p data-soty-at="30">Second</p>
  <div class="img"><a href="#order"><img data-soty-media="m2" src="/a.svg"></a></div>
  <p data-soty-at="40">Third</p>
  <script>setInterval(()=>{online.textContent=200+Math.floor(Math.random()*50)},20)</script>
  </body></html>`;

interface Stand {
  page: Page;
  frame: Frame;
  /** What the editor would read of what the frame said, the newest last. */
  said: (type: string) => Promise<ReturnType<typeof readFrameMessage>[]>;
  tell: (message: object) => Promise<void>;
}

async function inFrame(
  run: (stand: Stand) => Promise<void>,
  body = html,
  media = ['m1']
): Promise<void> {
  const chrome = await chromium.launch();
  try {
    const page = await chrome.newPage();
    await page.route('**/*', route =>
      route.request().url().includes('.svg')
        ? route.fulfill({ contentType: 'image/svg+xml', body: svg })
        : route.fulfill({
            contentType: 'text/html',
            body: route.request().url().includes('/frame')
              ? body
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
    await tell({ type: 'spots', spots, media, placed: {}, free: { free: [], phone: [] } });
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

  itRequiring(
    browser,
    'is taken and chosen through the link that hides it from the mouse',
    () =>
      inFrame(
        async ({ page, said }) => {
          await page.mouse.click(100, 190);
          await waitFor(async () => (await said('focus')).length > 0, { describe: 'the choice' });
          expect((await said('focus')).at(-1)).toMatchObject({ mediaId: 'm1' });

          await page.mouse.move(100, 190);
          await page.mouse.down();
          expect(await said('spot')).toEqual([]);
          await page.mouse.move(110, 300, { steps: 3 });
          await page.mouse.move(100, 520, { steps: 5 });
          await waitFor(async () => (await said('spot')).length > 1, { describe: 'the line' });
          await page.mouse.up();
          await waitFor(async () => (await said('move')).length > 0, { describe: 'the drop' });
          expect(await said('move')).toEqual([
            { type: 'move', id: 'm1', to: { at: 40, side: 'after' } }
          ]);
          // The words beside it are no part of it.
          await page.mouse.click(100, 90);
          await waitFor(
            async () => ((await said('focus')).at(-1) as { mediaId: unknown }).mediaId === null,
            { describe: 'the words' }
          );
        },
        linked,
        ['m1', 'm2']
      ),
    60_000
  );

  itRequiring(
    browser,
    'does not stay in the air when nobody told the page that it was let go',
    () =>
      inFrame(async ({ page, frame, said }) => {
        const inAir = () =>
          frame.evaluate(
            () => document.querySelectorAll('soty-ghost,soty-line,[data-soty-carried]').length
          );
        const carry = async () => {
          await page.mouse.move(100, 150);
          await page.mouse.down();
          await page.mouse.move(110, 200, { steps: 3 });
          await page.mouse.move(100, 385, { steps: 5 });
          await waitFor(async () => (await inAir()) === 3, { describe: 'the picture in the air' });
        };
        /** What the browser would say of the end of the press never comes to Soty. */
        const deaf = (names: string[]) =>
          frame.evaluate(list => {
            const proto = PointerEvent.prototype;
            const real = Object.getOwnPropertyDescriptor(proto, 'pointerId')!;
            Object.defineProperty(proto, 'pointerId', {
              configurable: true,
              get(this: PointerEvent) {
                return list.includes(this.type) ? -1 : real.get!.call(this);
              }
            });
          }, names);

        await carry();
        await deaf(['pointerup']);
        await page.mouse.up();
        // The browser takes its capture back, and that is heard.
        await waitFor(async () => (await inAir()) === 0, { describe: 'the end by the capture' });
        await waitFor(async () => (await said('move')).length === 1, { describe: 'the drop' });

        await deaf(['pointerup', 'lostpointercapture']);
        await carry();
        await page.mouse.up();
        expect(await inAir()).toBe(3);
        await page.mouse.move(120, 50);
        await waitFor(async () => (await inAir()) === 0, { describe: 'the end by a free hand' });
        await waitFor(async () => (await said('move')).length === 2, { describe: 'the second' });
        // Where its line was, not where the hand has come since.
        expect((await said('move')).at(-1)).toEqual({
          type: 'move',
          id: 'm1',
          to: { at: 40, side: 'after' }
        });
        expect((await said('hold')).at(-1)).toEqual({ type: 'hold', on: false });
      }),
    60_000
  );

  itRequiring(
    browser,
    'is let go when the handle has lost the pointer and a free one comes over the page',
    () =>
      inFrame(async ({ page, tell, said }) => {
        await page.mouse.move(300, 20);
        await tell({ type: 'drag', id: 'm1', phase: 'move', x: 100, y: 150 });
        await tell({ type: 'drag', id: 'm1', phase: 'move', x: 100, y: 385 });
        await waitFor(
          async () => ((await said('spot')).at(-1) as { to: unknown } | undefined)?.to != null,
          { describe: 'the line' }
        );
        expect(await said('move')).toEqual([]);
        await page.mouse.move(310, 30);
        await waitFor(async () => (await said('move')).length > 0, { describe: 'the drop' });
        expect(await said('move')).toEqual([
          { type: 'move', id: 'm1', to: { at: 40, side: 'after' } }
        ]);
      }),
    60_000
  );
});
