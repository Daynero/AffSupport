// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { HIVE_CAPS } from '../apps/web/src/hive/caps';
import { createScene } from '../apps/web/src/hive/wall-scene';

/** A wall of one feature under every point: what matters here is whose press it is. */
vi.mock('../apps/web/src/hive/wall/create-wall', () => ({
  createWall: (_canvas: unknown, _labels: unknown, options: { caps: readonly unknown[] }) => ({
    REST: {},
    size: [1000, 800],
    cells: [],
    pending: 0,
    dpr: 1,
    resize() {},
    pick: () => [0, 0],
    cellAt: () => [0, 0],
    capAt: () => options.caps[0],
    dispose() {}
  })
}));

const travelled = vi.fn();
let scene: ReturnType<typeof createScene>;
const $ = (selector: string) => document.querySelector<HTMLElement>(selector)!;

beforeEach(() => {
  travelled.mockReset();
  document.body.innerHTML =
    '<div id="stage"><canvas></canvas><div id="labels"></div>' +
    '<div id="copy"><a>words</a></div>' +
    '<div id="shows"><button><span>a tab</span></button></div></div>';
  scene = createScene({
    stage: $('#stage'),
    canvas: $('canvas') as HTMLCanvasElement,
    labels: $('#labels'),
    copy: $('#copy'),
    caps: HIVE_CAPS,
    small: false,
    lang: () => 'uk',
    kind: () => '',
    tools: () => null,
    leads: () => true,
    onTravel: travelled,
    onWake() {},
    onFail() {},
    onSlow() {}
  });
});
afterEach(() => scene?.dispose());

const press = (selector: string) =>
  $(selector).dispatchEvent(new MouseEvent('click', { bubbles: true }));

it('goes to a feature when its cell is pressed', () => {
  press('canvas');
  expect(travelled).toHaveBeenCalledOnce();
  expect(travelled.mock.calls[0]![0]).toBe(HIVE_CAPS[0]!.id);
});

// A jump right into the shows leaves the wall undrawn, so it still believes nothing is open.
it('leaves the presses inside an opened show, and on the words, to them', () => {
  press('#shows span');
  press('#shows button');
  press('#shows');
  press('#copy a');
  expect(travelled).not.toHaveBeenCalled();
});
