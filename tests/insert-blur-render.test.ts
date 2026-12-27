import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import {
  AGENT_TOOL_CONTRACTS,
  insertBlurSupported,
  parseInsertsRunOptions,
  runBlurs,
  type InsertPlacement
} from '@video-compressor/shared';
import {
  buildInsertsFilterGraph,
  type InsertRenderOptions
} from '../apps/agent/src/inserts/render-args.js';

/* The blur of an insert in the finished file, and what the run lets in. */

const FFMPEG = process.env.FFMPEG_PATH ?? 'ffmpeg';
const hasFfmpeg = spawnSync(FFMPEG, ['-version']).status === 0;

const placement = (extra: Partial<InsertPlacement> = {}): InsertPlacement => ({
  slotIndex: 0,
  startMs: 0,
  endMs: 1000,
  folder: 'a',
  kind: 'fill',
  clipKey: 'a',
  clipOffsetMs: 0,
  loop: false,
  reused: false,
  zoom: 'none',
  ...extra
});
const options = (
  extra: Partial<InsertPlacement>,
  rest: Partial<InsertRenderOptions> = {}
): InsertRenderOptions => ({
  mainPath: '/v/main.mp4',
  outputPath: '/v/out.mp4',
  width: 1080,
  height: 1920,
  frameRate: 30,
  hasAudio: false,
  crf: 23,
  inserts: [{ ...placement(extra), clipPath: '/c/1.mp4' }],
  ...rest
});
const graphOf = (...args: Parameters<typeof options>) =>
  buildInsertsFilterGraph(options(...args)).graph;

describe('the blur in the render', () => {
  it('leaves the graph as it was without one', () => {
    expect(graphOf({})).not.toContain('gblur');
    expect(graphOf({ blur: 0 })).toBe(graphOf({}));
  });

  it('comes after the zoom and the crop, and is measured by the box of the clip', () => {
    const graph = graphOf({ blur: 50, zoom: 'in', frame: { scale: 0.5, x: 0, y: 0 } });
    const [chain] = graph.split(';').filter(part => part.startsWith('[1:v]'));
    expect(chain!.indexOf('gblur')).toBeGreaterThan(chain!.indexOf('crop=540:960'));
    // The picture shown and its half are blurred by the same share of themselves.
    const sigma = (text: string) => Number(/gblur=sigma=([\d.]+)/u.exec(text)![1]);
    expect(sigma(graph)).toBeCloseTo(sigma(graphOf({ blur: 50 })), 1);
    expect(chain).toMatch(/scale=540:960:flags=bicubic,setsar=1,format=yuv420p/u);
  });

  it('blurs the hook too', () => {
    const hook = { path: '/c/h.mp4', durationMs: 900, offsetMs: 0 };
    expect(graphOf({}, { hook })).not.toContain('gblur');
    expect(graphOf({}, { hook: { ...hook, blur: 30 } })).toContain('gblur');
  });

  it.skipIf(!hasFfmpeg)(
    'hides more with every step, keeps the edges whole and the speaker sharp',
    () => {
      const size = 160;
      const render = (extra: Partial<InsertPlacement>) => {
        const { graph, videoLabel } = buildInsertsFilterGraph(
          options(extra, { width: size, height: size, frameRate: 10 })
        );
        // The clip: stripes of 8 px between grey and white, no darker than 128 anywhere.
        const clip = `color=c=white:s=${size}x${size}:r=10:d=2,format=gray,geq=lum='if(mod(floor(X/8),2),235,128)',format=yuv420p`;
        const made = spawnSync(
          FFMPEG,
          [
            ...['-v', 'error', '-f', 'lavfi', '-i', `testsrc=s=${size}x${size}:r=10:d=2`],
            ...[
              '-f',
              'lavfi',
              '-i',
              clip,
              '-filter_complex',
              graph,
              '-map',
              `[${videoLabel.replace(/[[\]]/gu, '')}]`
            ],
            ...['-pix_fmt', 'gray', '-f', 'rawvideo', '-']
          ],
          { maxBuffer: 1 << 24 }
        );
        expect(made.stderr.toString()).toBe('');
        return made.stdout;
      };
      const one = size * size;
      const plain = render({});
      let last = Infinity;
      for (const blur of [0, 25, 50, 75, 100]) {
        const film = render({ blur });
        expect(film.length).toBe(plain.length);
        const picture = [...film.subarray(5 * one, 6 * one)];
        const spread = Math.max(...picture) - Math.min(...picture);
        expect(spread).toBeLessThanOrEqual(last);
        last = spread;
        // No dark border: the edge is of the clip's own light.
        expect(Math.min(...picture)).toBeGreaterThan(105);
        // After the insert the speaker is what it was.
        expect(film.subarray(15 * one, 16 * one).equals(plain.subarray(15 * one, 16 * one))).toBe(
          true
        );
      }
      // Of 107 levels nothing but the lean of the outermost stripes, a true Gaussian's own, is left.
      expect(last).toBeLessThan(12);
    }
  );
});

describe('the run', () => {
  const clip = (key: string) => ({
    key,
    transfer: {
      transferUrl: 'https://x.test/functions/v1/space-storage/agent/source',
      grant: {
        ticket: 't'.repeat(32),
        purpose: 'download_range',
        expiresAt: '2027-01-01T00:00:00Z',
        maxRangeBytes: 8 * 1024 * 1024,
        maxUses: 100
      }
    }
  });
  const parsed = (blur: unknown, hookBlur?: unknown) =>
    parseInsertsRunOptions({
      placements: [{ ...placement(), ...(blur === undefined ? {} : { blur }) }],
      clips: [clip('a'), clip('h')],
      hook: {
        clipKey: 'h',
        durationMs: 3000,
        offsetMs: 0,
        ...(hookBlur === undefined ? {} : { blur: hookBlur })
      },
      music: null,
      voiceVolume: 1,
      musicVolume: 0.2,
      crf: 23,
      captionsId: null
    });

  it('takes the blur of an insert and of the hook, and none as no field', () => {
    const run = parsed(40, 100);
    expect(run?.placements[0]?.blur).toBe(40);
    expect(run?.hook?.blur).toBe(100);
    expect(runBlurs(run!)).toBe(true);
    const plain = parsed(undefined, 0);
    expect(plain?.placements[0]).not.toHaveProperty('blur');
    expect(plain?.hook).not.toHaveProperty('blur');
    expect(runBlurs(plain!)).toBe(false);
  });

  it('refuses a blur it cannot read, and never renders the clip plain for it', () => {
    for (const bad of [-1, 101, '50', null, Number.NaN, {}]) {
      expect(parsed(bad)).toBeNull();
      expect(parsed(undefined, bad)).toBeNull();
    }
  });

  it('is asked of an agent by a contract of its own', () => {
    expect(insertBlurSupported(AGENT_TOOL_CONTRACTS)).toBe(true);
    expect(insertBlurSupported({ inserts: AGENT_TOOL_CONTRACTS.inserts })).toBe(false);
    expect(insertBlurSupported(null)).toBe(false);
  });
});
