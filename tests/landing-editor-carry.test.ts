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

/** A long page: a header that sticks, a picture on top, a block higher than the window. */
const long = `<!doctype html><html><head><script>${LANDING_BRIDGE_SOURCE}</script>
  <style>body{margin:0}img{display:block}p{height:100px;margin:0}
  header{position:sticky;top:0;height:40px;background:#222;z-index:5}</style></head><body>
  <header data-soty-at="10"><span data-soty-at="20" style="display:block;height:40px">Menu</span></header>
  <img data-soty-at="30" data-soty-media="m1" src="/a.svg">
  <div id="fold" style="height:200px"></div>
  <p data-soty-at="40">First</p>
  <div data-soty-at="50" style="height:3000px">High</div>
  <p data-soty-at="60">Second</p><p data-soty-at="70">Third</p><p data-soty-at="80">Fourth</p>
  <div id="rest" style="height:2000px"></div></body></html>`;
const longSpots = [10, 20, 30, 40, 50, 60, 70, 80].map(at => ({
  at,
  sides: at === 50 ? ['before', 'after', 'left', 'right'] : ['before', 'after']
}));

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
  media = ['m1'],
  places: object[] = spots,
  /** A picture above that has not come yet. */
  late: Promise<void> = Promise.resolve()
): Promise<void> {
  const chrome = await chromium.launch();
  try {
    const page = await chrome.newPage();
    await page.route('**/late.svg', async route => {
      await late;
      await route
        .fulfill({ contentType: 'image/svg+xml', body: svg.replaceAll('100"', '900"') })
        .catch(() => {});
    });
    await page.route(/^(?!.*late\.svg)/u, route =>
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
    // A picture that never comes would keep it from having loaded.
    await page.goto('http://preview.test/', { waitUntil: 'domcontentloaded' });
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
    await tell({
      type: 'spots',
      spots: places,
      media,
      placed: {},
      free: { free: [], phone: [] }
    });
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

  type Spot = { to: { at: number; side: string } | null };
  type Scrolled = { asked: boolean; near?: { at: number; top: number } };
  const topOf = (frame: Frame, at: number) =>
    frame.evaluate(
      n => document.querySelector(`[data-soty-at="${n}"]`)!.getBoundingClientRect().top,
      at
    );
  const goTo = (frame: Frame, y: number) =>
    frame.evaluate(top => scrollTo({ top, behavior: 'instant' }), y);
  const onLong = (run: (stand: Stand) => Promise<void>) => inFrame(run, long, ['m1'], longSpots);
  const lineTop = (frame: Frame) =>
    frame.evaluate(() => {
      const line = document.querySelector<HTMLElement>('soty-line');
      return line?.style.opacity === '1' ? line.getBoundingClientRect().top : null;
    });
  /** Over the page by the handle; the place that was told last. */
  const heldAt = async ({ tell, said, frame }: Stand, x: number, y: number) => {
    await tell({ type: 'drag', id: 'm1', phase: 'move', x: 300, y: 300 });
    await tell({ type: 'drag', id: 'm1', phase: 'move', x, y });
    await waitFor(async () => (await said('spot')).length > 0, { describe: 'the hand' });
    await frame.evaluate(
      () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    );
    return ((await said('spot')).at(-1) as unknown as Spot).to;
  };

  itRequiring(
    browser,
    'goes to no place whose line is out of sight',
    () =>
      onLong(async stand => {
        // Both ends of the high block are far from the window, and so is the middle of its side.
        await goTo(stand.frame, 1200);
        expect(await heldAt(stand, 300, 300)).toBeNull();
        expect(await heldAt(stand, 5, 300)).toBeNull();
        expect(await lineTop(stand.frame)).toBeNull();
        // Its top is seen, and beside it the picture would stand far below.
        await goTo(stand.frame, 300);
        expect(await heldAt(stand, 5, 300)).toEqual({ at: 50, side: 'before' });
      }),
    60_000
  );

  itRequiring(
    browser,
    'goes beside a paragraph that fills the window, from any point of it',
    () =>
      onLong(async stand => {
        // Higher than the window, but not so high that the middle of its side is out of sight.
        await stand.frame.evaluate(() => {
          document.querySelector<HTMLElement>('[data-soty-at="50"]')!.style.height = '900px';
        });
        const top = await topOf(stand.frame, 50);
        await goTo(stand.frame, top + 150);
        expect(await topOf(stand.frame, 50)).toBe(-150);
        expect(await heldAt(stand, 250, 300)).toEqual({ at: 50, side: 'left' });
        expect(await lineTop(stand.frame)).toBe(-150);
        expect(await heldAt(stand, 350, 300)).toEqual({ at: 50, side: 'right' });

        await stand.tell({ type: 'drag', id: 'm1', phase: 'drop', x: 350, y: 300 });
        await waitFor(async () => (await stand.said('move')).length > 0, { describe: 'the drop' });
        expect(await stand.said('move')).toEqual([
          { type: 'move', id: 'm1', to: { at: 50, side: 'right' } }
        ]);

        // While one of its ends is seen, the place is there as before.
        await goTo(stand.frame, top - 100);
        expect(await heldAt(stand, 250, 300)).toEqual({ at: 50, side: 'before' });
      }),
    60_000
  );

  itRequiring(
    browser,
    'stands beside a paragraph where its line was, though the text grows as it makes room',
    () =>
      onLong(async stand => {
        const { frame, tell, said } = stand;
        await frame.evaluate(() => {
          document.documentElement.style.overflowAnchor = 'none';
          const text = document.querySelector<HTMLElement>('[data-soty-at="50"]')!;
          text.style.cssText = 'height:auto;font:20px/30px monospace';
          text.textContent = 'word '.repeat(360);
        });
        const high = () =>
          frame.evaluate(() => {
            const { top, height } = document
              .querySelector('[data-soty-at="50"]')!
              .getBoundingClientRect();
            return { height, middle: top + height / 2 };
          });
        const before = await high();
        expect(before.height).toBeGreaterThan(800);
        await goTo(frame, (await topOf(frame, 50)) + 150);
        expect(await heldAt(stand, 350, 300)).toEqual({ at: 50, side: 'right' });
        const { middle } = await high();
        await tell({ type: 'drag', id: 'm1', phase: 'drop', x: 350, y: 300 });
        await waitFor(async () => (await said('move')).length > 0, { describe: 'the drop' });
        await tell({
          type: 'render',
          blocks: {},
          media: {},
          css: '',
          language: 'en',
          places: { m1: { at: 50, side: 'right' } }
        });
        const put = () =>
          frame.evaluate(() => {
            const box = document.querySelector('[data-soty-put]')?.getBoundingClientRect();
            return box && document.getAnimations().every(one => one.playState === 'finished')
              ? box.top + box.height / 2
              : null;
          });
        await waitFor(async () => (await put()) !== null, { describe: 'the picture there' });
        expect((await high()).height).toBeGreaterThan(before.height + 100);
        expect(Math.abs((await put())! - middle)).toBeLessThan(1);
      }),
    60_000
  );

  itRequiring(
    browser,
    'is seen after it was let go at a line at the very foot of the window',
    () =>
      onLong(async stand => {
        const { frame, tell, said } = stand;
        await frame.evaluate(() => {
          document.documentElement.style.overflowAnchor = 'none';
        });
        await goTo(frame, (await topOf(frame, 60)) - 595);
        expect(await heldAt(stand, 300, 300)).toEqual({ at: 50, side: 'after' });
        expect(await lineTop(frame)).toBe(593);
        await tell({ type: 'drag', id: 'm1', phase: 'drop', x: 300, y: 300 });
        await waitFor(async () => (await said('move')).length > 0, { describe: 'the drop' });
        await tell({
          type: 'render',
          blocks: {},
          media: {},
          css: '',
          language: 'en',
          places: { m1: { at: 50, side: 'after' } }
        });
        const seen = () =>
          frame.evaluate(() => {
            const box = document.querySelector('[data-soty-put]')?.getBoundingClientRect();
            return box && document.getAnimations().every(one => one.playState === 'finished')
              ? innerHeight - box.top
              : null;
          });
        await waitFor(async () => (await seen()) !== null, { describe: 'the picture there' });
        expect(Math.round((await seen())!)).toBe(48);
      }),
    60_000
  );

  itRequiring(
    browser,
    'goes neither by a header that sticks nor into it',
    () =>
      onLong(async stand => {
        // Near the edge the page goes up by itself: far enough from its top.
        await goTo(stand.frame, 3000);
        expect((await heldAt(stand, 300, 20))!.at).toBeGreaterThan(20);
      }),
    60_000
  );

  itRequiring(
    browser,
    'has its line by its place when the page moves by itself and says nothing',
    () =>
      onLong(async stand => {
        await goTo(stand.frame, 150);
        expect(await heldAt(stand, 300, 270)).toEqual({ at: 40, side: 'after' });
        // As much is added below: neither the height of the page nor its scroll changes, nor a mark.
        await stand.frame.evaluate(async () => {
          document.documentElement.style.overflowAnchor = 'none';
          // What is told of a page that has just been touched is told by then.
          await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          const grow = (id: string, from: number, to: number) =>
            document.querySelector(id)!.animate([{ height: `${from}px` }, { height: `${to}px` }], {
              duration: 150,
              // At once: halfway the two do not sum up to the very same height.
              easing: 'steps(1, end)',
              fill: 'forwards'
            }).finished;
          await Promise.all([grow('#fold', 200, 180), grow('#rest', 2000, 2020)]);
        });
        await waitFor(
          async () => {
            const { to } = (await stand.said('spot')).at(-1) as unknown as Spot;
            const seen = await lineTop(stand.frame);
            const edge = (await topOf(stand.frame, to!.at)) + (to!.side === 'after' ? 100 : 0) - 2;
            return seen !== null && Math.abs(seen - edge) < 1;
          },
          { describe: 'the line by its place' }
        );
      }),
    60_000
  );

  itRequiring(
    browser,
    'leaves the page where it was seen, and stands where its line was',
    () =>
      onLong(async stand => {
        const { frame, tell, said } = stand;
        await frame.evaluate(() => {
          document.documentElement.style.overflowAnchor = 'none';
        });
        const render = (at: number) =>
          tell({
            type: 'render',
            blocks: {},
            media: {},
            css: '',
            language: 'en',
            places: { m1: { at, side: 'after' } }
          });
        const still = () =>
          waitFor(
            () =>
              frame.evaluate(() =>
                document.getAnimations().every(one => !one.pending && one.playState === 'finished')
              ),
            { describe: 'the end of its way' }
          );
        const moved = (after: number) =>
          waitFor(
            () =>
              frame.evaluate(
                n =>
                  document
                    .querySelector('[data-soty-put]')
                    ?.previousElementSibling?.getAttribute('data-soty-at') === `${n}`,
                after
              ),
            { describe: 'the picture in its place' }
          );
        // Carried from above to a line that is seen: what it leaves closes up over the window.
        await goTo(frame, 3000);
        const to = await heldAt(stand, 300, 510);
        expect(to).toEqual({ at: 60, side: 'after' });
        await goTo(frame, 3100);
        await waitFor(async () => ((await said('spot')).at(-1) as unknown as Spot).to?.at === 70, {
          describe: 'the line after the scroll'
        });
        const line = (await lineTop(frame))! + 2;
        await tell({ type: 'drag', id: 'm1', phase: 'drop', x: 300, y: 510 });
        await waitFor(async () => (await said('move')).length > 0, { describe: 'the drop' });
        const { to: at } = (await said('move'))[0] as unknown as Spot;
        await tell({
          type: 'render',
          blocks: {},
          media: {},
          css: '',
          language: 'en',
          places: { m1: at }
        });
        const put = () =>
          frame.evaluate(
            () => document.querySelector('[data-soty-put]')?.getBoundingClientRect().top ?? null
          );
        await waitFor(async () => (await put()) !== null, { describe: 'the picture there' });
        await still();
        expect(Math.abs((await put())! - line)).toBeLessThan(1);

        // Moved by something else than a hand: what is seen does not stir.
        const seen = await topOf(frame, 60);
        await render(40);
        await moved(40);
        await still();
        expect(Math.abs((await topOf(frame, 60)) - seen)).toBeLessThan(1);
      }),
    60_000
  );

  itRequiring(
    browser,
    'opens anew where a piece was seen, and says by which one it can be found',
    () =>
      onLong(async ({ frame, said, tell }) => {
        await frame.evaluate(() => {
          document.documentElement.style.overflowAnchor = 'none';
        });
        const told = async () => (await said('scrolled')) as unknown as Scrolled[];
        // It has told of a piece already, as it does when it is slow to open.
        await goTo(frame, 60);
        await waitFor(async () => (await told()).some(({ near }) => near), {
          describe: 'a piece that was seen before'
        });
        // The number is of the page as it was: with all its pictures loaded.
        await tell({ type: 'scroll', y: 100, near: { at: 60, top: 120 } });
        await waitFor(async () => (await told()).some(({ asked }) => asked), {
          describe: 'the answer'
        });
        expect(Math.abs((await topOf(frame, 60)) - 120)).toBeLessThan(1);
        const found = async () => {
          const { near } = (await told()).filter(one => one.near).at(-1)!;
          return near!.at > 20 && Math.abs((await topOf(frame, near!.at)) - near!.top) < 1;
        };
        await waitFor(found, { describe: 'the piece told of to be where it was said to be' });
      }),
    60_000
  );

  /** Words, a picture that comes late, and more words; `m1` where it was or where it was put. */
  const lateBody = (put = 0) => {
    const own = '<img data-soty-media="m1" src="/a.svg">';
    const words = [30, 40, 50, 60].map(
      at =>
        (put === at ? `<media-put data-soty-put="m1">${own}</media-put>` : '') +
        `<p data-soty-at="${at}">Words ${at}</p>`
    );
    return `<!doctype html><html><head><script>${LANDING_BRIDGE_SOURCE}</script>
      <style>body{margin:0}img,media-put{display:block}p{height:100px;margin:0}</style></head><body>
      <p data-soty-at="10">First</p><div><img data-soty-media="m2" src="/late.svg"></div>
      ${words.join('')}<div style="height:900px"></div>
      ${put ? '' : `<div data-soty-at="70">${own}</div>`}<div style="height:3000px"></div></body></html>`;
  };
  const lateSpots = [10, 30, 40, 50, 60].map(at => ({ at, sides: ['before', 'after'] }));
  type Told = { y: number; asked: boolean; near?: { at: number; top: number } };
  const never = new Promise<void>(() => {});
  /** Put before these words by a hand, scrolled there first. */
  const putBefore = async ({ frame, tell, said }: Stand, y: number, at: number) => {
    await goTo(frame, y);
    await tell({ type: 'drag', id: 'm1', phase: 'move', x: 300, y: 590 });
    const by = (await topOf(frame, at)) + 10;
    await tell({ type: 'drag', id: 'm1', phase: 'move', x: 300, y: by });
    await waitFor(
      async () => ((await said('spot')).at(-1) as unknown as Spot | undefined)?.to?.at === at,
      { describe: 'the line' }
    );
    await tell({ type: 'drag', id: 'm1', phase: 'drop', x: 300, y: by });
    await waitFor(async () => (await said('move')).length > 0, { describe: 'the drop' });
    expect((await said('move'))[0]).toMatchObject({ to: { at, side: 'before' } });
    await tell({
      type: 'render',
      blocks: {},
      media: {},
      css: '',
      language: 'en',
      places: { m1: { at, side: 'before' } }
    });
    await waitFor(() => frame.evaluate(() => Boolean(document.querySelector('[data-soty-put]'))), {
      describe: 'the picture there'
    });
  };
  const atRest = (frame: Frame) =>
    waitFor(
      () =>
        frame.evaluate(() =>
          document.getAnimations().every(one => !one.pending && one.playState === 'finished')
        ),
      { describe: 'the end of its way' }
    );
  const putTop = (frame: Frame) =>
    frame.evaluate(() => document.querySelector('[data-soty-put]')!.getBoundingClientRect().top);
  /** Where the picture is seen in a page opened anew that is told this place. */
  const anew = async (place: Told, at: number, late?: Promise<void>) => {
    let top = NaN;
    await inFrame(
      async ({ frame, tell, said }) => {
        await tell({ type: 'scroll', y: place.y, ...(place.near && { near: place.near }) });
        await waitFor(
          async () => ((await said('scrolled')) as unknown as Told[]).some(({ asked }) => asked),
          { describe: 'the answer' }
        );
        top = await putTop(frame);
      },
      lateBody(at),
      ['m1', 'm2'],
      lateSpots,
      late
    );
    return top;
  };

  itRequiring(
    browser,
    'is found by the next page also when a picture above loads right after it was let go',
    async () => {
      let place: Told | undefined;
      let seen = NaN;
      let come = () => {};
      const late = new Promise<void>(resolve => (come = resolve));
      await inFrame(
        async stand => {
          const { frame, said } = stand;
          await putBefore(stand, 150, 50);
          await atRest(frame);
          const before = await frame.evaluate(() => scrollY);
          come();
          const told = async () =>
            ((await said('scrolled')) as unknown as Told[]).find(({ y }) => y > before + 500);
          await waitFor(async () => Boolean(await told()), { describe: 'the picture above' });
          // The first that is said of it: a page opened anew may ask for its place at any moment.
          place = await told();
          seen = await putTop(frame);
        },
        lateBody(),
        ['m1', 'm2'],
        lateSpots,
        late
      );
      expect(Math.abs((await anew(place!, 50, never)) - seen)).toBeLessThan(1);
    },
    60_000
  );

  itRequiring(
    browser,
    'is found by the next page where it was let go, though a picture next to it had no height yet',
    async () => {
      let place: Told | undefined;
      let seen = NaN;
      await inFrame(
        async stand => {
          await putBefore(stand, 40, 30);
          await atRest(stand.frame);
          place = ((await stand.said('scrolled')) as unknown as Told[]).at(-1);
          seen = await putTop(stand.frame);
        },
        lateBody(),
        ['m1', 'm2'],
        lateSpots,
        never
      );
      expect(Math.abs((await anew(place!, 30)) - seen)).toBeLessThan(1);
    },
    60_000
  );

  itRequiring(
    browser,
    'leaves no step of a scroll without a piece to find it by, on its way and in a high block too',
    () =>
      inFrame(
        async stand => {
          const { frame, said } = stand;
          await putBefore(stand, 150, 50);
          // While everything travels it is told of where it is going to stand.
          const y = await frame.evaluate(async () => {
            const onWay = () =>
              document
                .getAnimations()
                .some(
                  ({ playState, currentTime }) =>
                    playState === 'running' && Number(currentTime) > 30
                );
            while (!onWay()) await new Promise(requestAnimationFrame);
            scrollBy({ top: 7, behavior: 'instant' });
            return scrollY;
          });
          const told = async () => (await said('scrolled')) as unknown as Told[];
          await waitFor(async () => (await told()).some(one => one.y === y), {
            describe: 'the scroll'
          });
          await atRest(frame);
          const { near } = (await told()).find(one => one.y === y)!;
          expect(Math.abs((await topOf(frame, near!.at)) - near!.top)).toBeLessThan(1);
          await goTo(frame, 2500);
          await waitFor(async () => (await told()).some(one => one.y === 2500), {
            describe: 'the far end'
          });
          expect((await told()).filter(one => !one.near)).toEqual([]);
        },
        lateBody(),
        ['m1', 'm2'],
        lateSpots
      ),
    60_000
  );
});
