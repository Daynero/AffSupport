// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ShareSlider,
  shareTone,
  type ShareSliderProps
} from '../apps/web/src/components/ui/ShareSlider';

/* The track is 1000px for 100 GB, so ten pixels are one gigabyte. */
beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    left: 0,
    width: 1000
  } as DOMRect);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const base = {
  value: 45,
  min: 31,
  max: 60,
  scale: 100,
  taken: 30.4,
  place: 0,
  label: 'Частка: Олена',
  valueText: (value: number) => `${value} ГБ`
};

function setup(props: Partial<ShareSliderProps> = {}) {
  const onCommit = vi.fn<ShareSliderProps['onCommit']>();
  const onDrag = vi.fn<(value: number | null) => void>();
  const onLimit = vi.fn<(edge: 'min' | 'max' | null) => void>();
  const all = { ...base, onCommit, onDrag, onLimit, ...props };
  const view = render(<ShareSlider {...all} />);
  return {
    ...view,
    onCommit,
    onDrag,
    onLimit,
    thumb: screen.getByRole('slider'),
    root: view.container.querySelector<HTMLElement>('.ui-share-slider')!,
    update: (next: Partial<ShareSliderProps>) => view.rerender(<ShareSlider {...all} {...next} />)
  };
}

const START = 450;
function pointer(type: string, target: EventTarget, dx = 0, init: PointerEventInit = {}) {
  const event = new PointerEvent(type, {
    bubbles: true,
    cancelable: true,
    pointerId: 1,
    pointerType: 'mouse',
    clientX: START + dx,
    clientY: 100,
    ...init
  });
  act(() => void target.dispatchEvent(event));
  return event;
}
const HELD = { button: 0, buttons: 1 };
const FINGER = { ...HELD, pointerType: 'touch', pointerId: 5 };
const down = (thumb: Element, init: PointerEventInit = HELD) =>
  pointer('pointerdown', thumb, 0, init);
const pull = (dx: number, init: PointerEventInit = HELD) => {
  for (let i = 1; i <= 6; i++) pointer('pointermove', document.body, (dx * i) / 6, init);
};
const up = (dx = 0, init: PointerEventInit = {}) =>
  pointer('pointerup', document.body, dx, { button: 0, buttons: 0, ...init });
const swipe = (thumb: Element, dx: number) => {
  down(thumb, FINGER);
  for (let i = 1; i <= 8; i++) pointer('pointermove', thumb, (dx * i) / 8, FINGER);
};
const now = (thumb: Element) => Number(thumb.getAttribute('aria-valuenow'));
const fire = (target: EventTarget, event: Event) => act(() => void target.dispatchEvent(event));

describe('the thumb moves only while the button that took it is down', () => {
  type Case = [
    name: string,
    run: (at: ReturnType<typeof setup>) => void,
    left: number,
    commits: [number, number][]
  ];
  const cases: Case[] = [
    ['only hovered', () => {}, 45, []],
    [
      'pressed and let go',
      ({ thumb }) => {
        down(thumb);
        up();
      },
      45,
      []
    ],
    ['right button', ({ thumb }) => void down(thumb, { button: 2, buttons: 2 }), 45, []],
    ['middle button', ({ thumb }) => void down(thumb, { button: 1, buttons: 4 }), 45, []],
    ['Ctrl and click', ({ thumb }) => void down(thumb, { ...HELD, ctrlKey: true }), 45, []],
    ['the release never came, nothing dragged', ({ thumb }) => void down(thumb), 45, []],
    [
      'the release never came after a drag',
      ({ thumb }) => {
        down(thumb);
        pull(-50);
      },
      40,
      [[40, 45]]
    ],
    [
      'dragged and let go',
      ({ thumb }) => {
        down(thumb);
        pull(-50);
        up(-50);
      },
      40,
      [[40, 45]]
    ],
    [
      'let go far from the row',
      ({ thumb }) => {
        down(thumb);
        pull(-50);
        pointer('pointerup', window, -50, { clientY: -300 });
      },
      40,
      [[40, 45]]
    ],
    [
      'pressed on the track beside the thumb',
      ({ root }) => {
        down(root);
        pull(-120);
        up(-120);
      },
      45,
      []
    ],
    [
      'the window lost focus',
      ({ thumb }) => {
        down(thumb);
        pull(-50);
        fire(window, new Event('blur'));
      },
      40,
      [[40, 45]]
    ],
    [
      'the tab was hidden',
      ({ thumb }) => {
        down(thumb);
        pull(-50);
        fire(document, new Event('visibilitychange'));
      },
      40,
      [[40, 45]]
    ],
    [
      'a menu opened',
      ({ thumb }) => {
        down(thumb);
        pull(-50);
        fire(document.body, new MouseEvent('contextmenu', { bubbles: true }));
      },
      40,
      [[40, 45]]
    ],
    [
      'the capture was lost',
      ({ thumb }) => {
        down(thumb);
        pull(-50);
        pointer('lostpointercapture', thumb, -50, HELD);
      },
      40,
      [[40, 45]]
    ],
    [
      'the system cancelled the mouse',
      ({ thumb }) => {
        down(thumb);
        pull(-50);
        pointer('pointercancel', document.body, -50);
      },
      45,
      []
    ],
    [
      'a finger aside: ten pixels go to finding the direction',
      ({ thumb }) => {
        swipe(thumb, -80);
        up(-80, FINGER);
      },
      38,
      [[38, 45]]
    ],
    [
      'a finger the system cancelled',
      ({ thumb }) => {
        swipe(thumb, -80);
        pointer('pointercancel', thumb, -80, FINGER);
      },
      45,
      []
    ],
    [
      'a second finger does not take over',
      ({ thumb }) => {
        const second = { ...FINGER, pointerId: 6 };
        swipe(thumb, -80);
        down(thumb, second);
        pointer('pointermove', thumb, 100, second);
        up(100, second);
        expect(now(thumb)).toBe(38);
        up(-80, FINGER);
      },
      38,
      [[38, 45]]
    ]
  ];
  it.each(cases)('%s', (_name, run, left, commits) => {
    const at = setup();
    run(at);
    // The mouse goes on without a button, as it does after every one of these.
    for (let i = 1; i <= 8; i++) pointer('pointermove', document.body, -15 * i, { buttons: 0 });
    expect(now(at.thumb)).toBe(left);
    expect(at.root.className).not.toContain('is-held');
    expect(at.onCommit.mock.calls).toEqual(commits);
  });

  it('a finger up or down scrolls the page and leaves the share', () => {
    const { thumb, onCommit, onDrag } = setup();
    down(thumb, FINGER);
    pointer('pointermove', thumb, 3, { ...FINGER, clientY: 108 });
    pointer('pointermove', thumb, 80, { ...FINGER, clientY: 160 });
    up(80, FINGER);
    expect(now(thumb)).toBe(45);
    expect(onDrag).not.toHaveBeenCalled();
    expect(onCommit).not.toHaveBeenCalled();
  });

  it('a long press asks for no menu and does not end the drag of a finger', () => {
    const { thumb } = setup();
    swipe(thumb, -80);
    const menu = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
    fire(thumb, menu);
    expect(menu.defaultPrevented).toBe(true);
    pointer('pointermove', thumb, -90, FINGER);
    expect(now(thumb)).toBe(37);
  });

  it('two thumbs are never held at once', () => {
    render(<ShareSlider {...base} label="Рома" onCommit={vi.fn()} />);
    const thumb = screen.getByRole('slider', { name: 'Рома' });
    const onCommit = vi.fn();
    render(<ShareSlider {...base} label="Жека" onCommit={onCommit} />);
    const other = screen.getByRole('slider', { name: 'Жека' });
    swipe(thumb, -80);
    down(other, { ...FINGER, pointerId: 6 });
    pointer('pointermove', other, 90, { ...FINGER, pointerId: 6 });
    pointer('pointermove', other, 120, { ...FINGER, pointerId: 6 });
    expect(now(other)).toBe(45);
    up(-80, FINGER);
    down(other);
    pull(20);
    up(20);
    expect(onCommit.mock.calls).toEqual([[47, 45]]);
  });
});

describe('what the screen is told', () => {
  it('every whole step once, and the end once', () => {
    const { thumb, root, onDrag, onCommit } = setup();
    down(thumb);
    expect(root.className).toContain('is-held');
    for (const dx of [2, 4, 9, 12, 21, 19]) pointer('pointermove', document.body, dx, HELD);
    expect(onDrag.mock.calls).toEqual([[46], [47]]);
    expect(onCommit).not.toHaveBeenCalled();
    up(19);
    expect(onCommit.mock.calls).toEqual([[47, 45]]);
    expect(onDrag).toHaveBeenCalledTimes(2);
  });

  it('null when it came back or was cancelled', () => {
    const { thumb, onDrag, onCommit } = setup();
    down(thumb);
    pull(-50);
    pointer('pointermove', document.body, 0, HELD);
    up();
    expect(onDrag).toHaveBeenLastCalledWith(null);
    down(thumb);
    pull(-50);
    pointer('pointercancel', document.body, -50);
    expect(onDrag).toHaveBeenLastCalledWith(null);
    expect(onCommit).not.toHaveBeenCalled();
  });

  it('Escape brings the share back and does not reach the dialog around it', () => {
    const { thumb, onCommit } = setup();
    const outside = vi.fn();
    document.body.addEventListener('keydown', outside);
    down(thumb);
    pull(-50);
    fireEvent.keyDown(thumb, { key: 'Escape' });
    expect(now(thumb)).toBe(45);
    expect(outside).not.toHaveBeenCalled();
    up(-50);
    expect(onCommit).not.toHaveBeenCalled();
    fireEvent.keyDown(thumb, { key: 'Escape' });
    expect(outside).toHaveBeenCalledOnce();
    document.body.removeEventListener('keydown', outside);
  });
});

describe('the ends', () => {
  const at = (root: HTMLElement) => Number.parseFloat(root.style.getPropertyValue('--share-at'));

  it('yields a little past what is taken, says so, and springs back', () => {
    const { thumb, root, onLimit, onCommit } = setup();
    down(thumb);
    pull(-400);
    expect(now(thumb)).toBe(31);
    expect(at(root)).toBeLessThan(31);
    expect(at(root)).toBeGreaterThanOrEqual(30);
    expect(onLimit.mock.calls).toEqual([['min']]);
    up(-400);
    expect(at(root)).toBe(31);
    expect(root.className).toContain('is-springing');
    expect(onLimit).toHaveBeenLastCalledWith(null);
    expect(onCommit.mock.calls).toEqual([[31, 45]]);
    fireEvent.transitionEnd(root.querySelector('.ui-share-slider-carrier')!);
    expect(root.className).not.toContain('is-springing');
  });

  it('stops where the pool ends, and stops saying so on the way back', () => {
    const { thumb, root, onLimit, onCommit } = setup();
    down(thumb);
    expect(root.style.getPropertyValue('--share-limit')).toBe('60%');
    pull(400);
    expect(now(thumb)).toBe(60);
    expect(at(root)).toBeGreaterThan(60);
    expect(at(root)).toBeLessThanOrEqual(60.5);
    expect(onLimit.mock.calls).toEqual([['max']]);
    pointer('pointermove', document.body, 100, HELD);
    expect(onLimit.mock.calls).toEqual([['max'], [null]]);
    up(100);
    expect(root.className).not.toContain('is-springing');
    expect(onCommit.mock.calls).toEqual([[55, 45]]);
  });

  it('an empty pool is no fault until the thumb is pushed up', () => {
    const { thumb, onLimit, onCommit } = setup({ max: 45 });
    down(thumb);
    expect(onLimit).not.toHaveBeenCalled();
    pull(30);
    expect(onLimit).toHaveBeenLastCalledWith('max');
    up(30);
    expect(now(thumb)).toBe(45);
    expect(onCommit).not.toHaveBeenCalled();
  });

  it('a share smaller than what is taken never lands between the two', () => {
    const { thumb, onCommit } = setup({ value: 25 });
    down(thumb);
    pull(20);
    up(20);
    expect(onCommit.mock.calls).toEqual([[31, 25]]);
    cleanup();
    const stuck = setup({ value: 25, max: 25 });
    down(stuck.thumb);
    pull(80);
    up(80);
    expect(now(stuck.thumb)).toBe(25);
    expect(stuck.onCommit).not.toHaveBeenCalled();
  });
});

describe('the keyboard', () => {
  /** A press meant alone: what it came to is sent once the keys rest, or the focus leaves. */
  const press = (thumb: Element, key: string) => {
    fireEvent.keyDown(thumb, { key });
    fireEvent.keyUp(thumb, { key });
    fireEvent.blur(thumb);
  };
  it('presses in a row are one change, sent when the keys rest', () => {
    vi.useFakeTimers();
    try {
      const { thumb, onCommit } = setup();
      for (let i = 0; i < 3; i++) {
        fireEvent.keyDown(thumb, { key: 'ArrowRight' });
        fireEvent.keyUp(thumb, { key: 'ArrowRight' });
        act(() => void vi.advanceTimersByTime(200));
      }
      expect(now(thumb)).toBe(48);
      expect(onCommit).not.toHaveBeenCalled();
      act(() => void vi.advanceTimersByTime(500));
      expect(onCommit.mock.calls).toEqual([[48, 45]]);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    ['ArrowRight', 46],
    ['ArrowUp', 46],
    ['ArrowLeft', 44],
    ['ArrowDown', 44],
    ['PageUp', 55],
    ['PageDown', 35],
    ['Home', 31],
    ['End', 60]
  ])('%s', (key, next) => {
    const { thumb, onCommit } = setup();
    press(thumb, key);
    expect(now(thumb)).toBe(next);
    expect(onCommit.mock.calls).toEqual([[next, 45]]);
  });

  it('a key held down is one change, also when the focus leaves first', () => {
    const { thumb, onDrag, onCommit } = setup();
    for (let i = 0; i < 4; i++) fireEvent.keyDown(thumb, { key: 'ArrowRight' });
    expect(onDrag.mock.calls).toEqual([[46], [47], [48], [49]]);
    expect(onCommit).not.toHaveBeenCalled();
    fireEvent.blur(thumb);
    fireEvent.keyUp(thumb, { key: 'ArrowRight' });
    expect(onCommit.mock.calls).toEqual([[49, 45]]);
  });

  it('stops at the ends, and leaves other keys and shortcuts alone', () => {
    const { thumb, onCommit } = setup({ value: 60 });
    press(thumb, 'ArrowRight');
    press(thumb, 'End');
    expect(onCommit).not.toHaveBeenCalled();
    expect(fireEvent.keyDown(thumb, { key: 'Tab' })).toBe(true);
    expect(fireEvent.keyDown(thumb, { key: 'ArrowLeft', altKey: true })).toBe(true);
    expect(now(thumb)).toBe(60);
  });

  it('is a slider with words', () => {
    const { thumb } = setup();
    expect(thumb.getAttribute('aria-label')).toBe('Частка: Олена');
    expect(thumb.getAttribute('aria-valuemin')).toBe('31');
    expect(thumb.getAttribute('aria-valuemax')).toBe('60');
    expect(thumb.getAttribute('aria-valuetext')).toBe('45 ГБ');
    expect(thumb.tabIndex).toBe(0);
  });
});

describe('news from outside', () => {
  it('does not take the thumb away, and shows once it is let go', () => {
    const { thumb, root, update } = setup();
    down(thumb);
    pull(-50);
    update({ value: 52, scale: 150 });
    expect(now(thumb)).toBe(40);
    expect(root.style.getPropertyValue('--share-at')).toBe('40%');
    pointer('pointermove', document.body, -60, HELD);
    expect(now(thumb)).toBe(39);
    pointer('pointercancel', document.body, -60);
    expect(now(thumb)).toBe(52);
    expect(Number.parseFloat(root.style.getPropertyValue('--share-at'))).toBeCloseTo(34.67, 1);
  });

  it('keeps what was let go until the answer, and a late answer does not undo the next one', () => {
    const { thumb, update } = setup();
    for (const key of ['ArrowRight', 'ArrowRight']) {
      fireEvent.keyDown(thumb, { key });
      fireEvent.keyUp(thumb, { key });
      fireEvent.blur(thumb);
    }
    expect(now(thumb)).toBe(47);
    update({ value: 46 });
    expect(now(thumb)).toBe(47);
    update({ value: 47 });
    update({ value: 20 });
    expect(now(thumb)).toBe(20);
  });

  it('goes back when the promise ends and the share is as it was', async () => {
    let settle = () => {};
    const { thumb } = setup({ onCommit: () => new Promise<void>(resolve => (settle = resolve)) });
    down(thumb);
    pull(-50);
    up(-50);
    expect(now(thumb)).toBe(40);
    await act(async () => settle());
    expect(now(thumb)).toBe(45);
  });

  it('goes back on a refusal, and leaves no rejection behind', async () => {
    const { thumb } = setup({ onCommit: () => Promise.reject(new Error('POOL_CHANGED')) });
    down(thumb);
    pull(-50);
    await act(async () => up(-50));
    expect(now(thumb)).toBe(45);
  });

  it('a disabled one is not taken, and one disabled in the hand lets go without a commit', () => {
    const { thumb, onCommit, update } = setup();
    down(thumb);
    pull(-50);
    update({ disabled: true });
    expect(now(thumb)).toBe(45);
    up(-50);
    down(thumb);
    pull(-50);
    fireEvent.keyDown(thumb, { key: 'ArrowLeft' });
    expect(now(thumb)).toBe(45);
    expect(thumb.getAttribute('aria-disabled')).toBe('true');
    expect(onCommit).not.toHaveBeenCalled();
  });

  it('taken away in the middle of a drag it leaves nothing listening', () => {
    const signals: AbortSignal[] = [];
    for (const target of [window, document, HTMLElement.prototype]) {
      const add = target.addEventListener;
      vi.spyOn(target, 'addEventListener').mockImplementation(function (
        this: EventTarget,
        ...args: Parameters<EventTarget['addEventListener']>
      ) {
        const options = args[2];
        if (typeof options === 'object' && options?.signal) signals.push(options.signal);
        return add.apply(this, args as never);
      });
    }
    const first = setup();
    down(first.thumb);
    pull(-50);
    first.unmount();
    expect(signals.length).toBeGreaterThanOrEqual(8);
    expect(signals.every(signal => signal.aborted)).toBe(true);
    const told = first.onDrag.mock.calls.length;
    pull(-90);
    up(-90);
    expect(first.onDrag).toHaveBeenCalledTimes(told);
    expect(first.onCommit).not.toHaveBeenCalled();
    const next = setup();
    down(next.thumb);
    pull(30);
    up(30);
    expect(next.onCommit.mock.calls).toEqual([[48, 45]]);
  });
});

describe('what is drawn', () => {
  const layer = (root: HTMLElement, name: string) => root.style.getPropertyValue(`--share-${name}`);

  it('taken in full, the share muted, the request past it; the goal stands while dragged', () => {
    const { thumb, root } = setup({ wants: 20, place: 7 });
    expect(root.dataset.tone).toBe('blue');
    expect([layer(root, 'taken'), layer(root, 'at'), layer(root, 'goal')]).toEqual([
      '30.4%',
      '45%',
      '65%'
    ]);
    down(thumb);
    pull(-50);
    expect([layer(root, 'at'), layer(root, 'goal')]).toEqual(['40%', '65%']);
    up(-50);
    expect([layer(root, 'at'), layer(root, 'goal')]).toEqual(['40%', '60%']);
  });

  it('gives a colour by the place, round and round', () => {
    expect([0, 1, 2, 3, 4, 5].map(shareTone)).toEqual([
      'teal',
      'orange',
      'blue',
      'green',
      'purple',
      'teal'
    ]);
  });
});
