import { describe, expect, it } from 'vitest';
import {
  addPlace,
  alignPlace,
  changedPages,
  changeMedia,
  emptyLandingState,
  freePlace,
  homePlace,
  isLaid,
  isGone,
  isPlaced,
  landingChanged,
  LANDING_MAX_ADDED,
  LANDING_MAX_MEDIA,
  layoutKey,
  mediaNow,
  movePlace,
  placeCss,
  readLandingBoxes,
  readLandingState,
  removeMedia,
  resetLanding,
  resetPage,
  restoreMedia,
  sameMedia,
  type LandingEditState,
  type LandingMedia,
  type LandingSite
} from '@video-compressor/shared';

const item = (id: string, page: string, more: Partial<LandingMedia> = {}): LandingMedia => ({
  id,
  kind: 'image',
  page,
  file: 'a.png',
  sprite: false,
  ...more
});
const media = [
  item('m1', 'index.html'),
  item('m2', 'index.html', { kind: 'background', pages: ['index.html', 'two.html'] }),
  item('m3', 'two.html')
];
const site: LandingSite = {
  pages: [
    { path: 'index.html', title: 'One' },
    { path: 'two.html', title: 'Two' }
  ],
  blocks: [],
  media,
  links: []
};
const empty = emptyLandingState();
const to = { at: 40, side: 'before' } as const;

describe('where pictures stand', () => {
  it('gives the very same state back when nothing changes', () => {
    const moved = movePlace(empty, 'm1', to);
    const free = freePlace(moved, 'm1', { x: 5, y: -3 });
    const gone = removeMedia(moved, 'm1');
    const { state: added, id } = addPlace(empty, 'index.html', to);
    expect(movePlace(moved, 'm1', { ...to })).toBe(moved);
    expect(movePlace(empty, 'm1', null)).toBe(empty);
    expect(movePlace(added, id!, null)).toBe(added);
    expect(alignPlace(empty, 'm1', null)).toBe(empty);
    expect(freePlace(free, 'm1', { x: 5, y: -3 })).toBe(free);
    expect(removeMedia(gone, 'm1')).toBe(gone);
    expect(restoreMedia(moved, 'm1')).toBe(moved);
    // An id nobody has: a file or a click that came too late.
    for (const late of [
      changeMedia(empty, 'n1', { file: 'a.webp' }),
      movePlace(empty, 'n1', to),
      alignPlace(empty, 'n1', 'left'),
      freePlace(empty, 'n1', { x: 1, y: 1 }),
      removeMedia(empty, 'n1')
    ])
      expect(late).toBe(empty);
  });

  it('leaves nothing behind once everything is taken back', () => {
    let state = alignPlace(movePlace(empty, 'm1', to), 'm1', 'right');
    state = removeMedia(state, 'm1');
    expect(isGone(state, 'm1')).toBe(true);
    state = alignPlace(movePlace(restoreMedia(state, 'm1'), 'm1', null), 'm1', null);
    expect(state).toEqual(empty);
  });

  it('stands in the order things were put there, and other changes do not reorder them', () => {
    let state = movePlace(movePlace(empty, 'm1', to), 'm3', to);
    state = alignPlace(
      removeMedia(restoreMedia(removeMedia(state, 'm1'), 'm1'), 'm1'),
      'm1',
      'left'
    );
    expect(Object.keys(state.places)).toEqual(['m1', 'm3']);
    expect(Object.keys(movePlace(state, 'm1', to).places)).toEqual(['m3', 'm1']);
  });

  it('is free on a computer and on a phone apart, till it is put somewhere', () => {
    const wide = freePlace(empty, 'm1', { x: 1.23456, y: 1e9 });
    expect(wide.places.m1!.free!.y).toBe(100_000);
    expect(freePlace(wide, 'm1', { ...wide.places.m1!.free! })).toBe(wide);
    const both = freePlace(wide, 'm1', { x: 3, y: 4 }, 'phone');
    expect(both.places.m1).toEqual({ ...wide.places.m1, phone: { x: 3, y: 4 } });
    expect(freePlace(both, 'm1', null, 'phone')).toEqual(wide);
    expect([isLaid(both, 'm1'), isPlaced(both, 'm1'), isLaid(empty, 'm1')]).toEqual([
      true,
      false,
      false
    ]);
    // The frame has it already: nothing is opened anew for that.
    expect(layoutKey(both, 'index.html')).toBe(layoutKey(empty, 'index.html'));
    expect(movePlace(both, 'm1', to).places.m1).toEqual({ to });
    expect(freePlace(empty, 'n7', { x: 1, y: 1 })).toBe(empty);
  });

  it('goes home as it came, and an added field stays where it was put', () => {
    const far = freePlace(alignPlace(movePlace(empty, 'm1', to), 'm1', 'left'), 'm1', {
      x: 1,
      y: 1
    });
    expect(homePlace(far, 'm1')).toEqual(empty);
    expect(homePlace(empty, 'm1')).toBe(empty);
    const { state } = addPlace(empty, 'index.html', to);
    expect(homePlace(freePlace(state, 'n1', { x: 1, y: 1 }), 'n1')).toEqual(state);
  });

  it('adds a field, lists it, and removes it with all it had', () => {
    const { state, id } = addPlace(empty, 'two.html', to);
    expect([id, state.places.n1]).toEqual(['n1', { to }]);
    expect(mediaNow(media, state).at(-1)).toEqual(item('n1', 'two.html', { file: null }));
    const full = changeMedia(alignPlace(state, 'n1', 'full'), 'n1', { file: 'x.webp', scale: 50 });
    expect(addPlace(full, 'two.html', to).id).toBe('n2');
    expect(removeMedia(full, 'n1')).toEqual(empty);
    const added = Object.fromEntries(
      Array.from({ length: LANDING_MAX_ADDED }, (_, n) => [`n${n + 1}`, { page: 'index.html' }])
    );
    expect(addPlace({ ...empty, added }, 'index.html', to).id).toBeNull();
  });

  it('keeps the file and the size of a removed one', () => {
    const sized = changeMedia(empty, 'm1', { file: 'x.webp', scale: 50 });
    const gone = removeMedia(sized, 'm1');
    expect(mediaNow(media, gone)).toHaveLength(3);
    expect(restoreMedia(gone, 'm1')).toEqual(sized);
  });

  it('asks for the frame anew only when something stands elsewhere', () => {
    const key = (state: LandingEditState, page = 'index.html') => layoutKey(state, page, media);
    const moved = movePlace(empty, 'm1', to);
    expect(key(moved)).not.toBe(key(empty));
    expect(key(moved, 'two.html')).toBe(key(empty, 'two.html'));
    expect(key(removeMedia(empty, 'm1'))).not.toBe(key(empty));
    expect(key(addPlace(empty, 'index.html', to).state)).not.toBe(key(empty));
    expect(key(movePlace(moved, 'm1', { at: 40, side: 'after' }))).not.toBe(key(moved));
    for (const same of [
      alignPlace(moved, 'm1', 'left'),
      changeMedia(moved, 'm1', { file: 'x.webp', scale: 40 })
    ])
      expect(key(same)).toBe(key(moved));
    const two = movePlace(moved, 'm3', to);
    expect(layoutKey(movePlace(two, 'm1', to), 'x')).not.toBe(layoutKey(two, 'x'));
  });
});

describe('a state with places', () => {
  const read = (more: object) => readLandingState({ ...empty, ...more });

  it('is read back as it was, and an old one has neither field', () => {
    let { state } = addPlace(empty, 'two.html', to);
    state = freePlace(alignPlace(state, 'n1', 'full'), 'n1', { x: 12.5, y: -40 });
    state = removeMedia(state, 'm1');
    expect(readLandingState(JSON.parse(JSON.stringify(state)))).toEqual(state);
    const old = Object.fromEntries(
      Object.entries(empty).filter(([name]) => name !== 'places' && name !== 'added')
    );
    expect(readLandingState(old)).toEqual(empty);
  });

  it.each([
    [{ to: { at: 1.5, side: 'before' } }],
    [{ to: { at: -1, side: 'before' } }],
    [{ to: { at: 1e8 + 1, side: 'before' } }],
    [{ to: { at: 1, side: 'over' } }],
    [{ to: { at: 1, side: 'left', more: 1 } }],
    [{ to: null }],
    [{ align: 'top' }],
    [{ gone: false }],
    [{ free: { x: 100_001, y: 0 } }],
    [{ free: { x: 0, y: 100_001 } }],
    [{ free: { x: null, y: 0 } }],
    [{ free: { x: 0 } }],
    [{ phone: { x: 0 } }],
    [[]]
  ])('is refused with the place %j', place => {
    expect(read({ places: { m1: place } })).toBeNull();
  });

  it('is refused with a field of a strange name or without a page', () => {
    for (const added of [
      { m1: { page: 'a' } },
      { n1: {} },
      { n1: { page: '' } },
      { n1: { page: 'a', x: 1 } }
    ])
      expect(read({ added })).toBeNull();
  });

  it('counts the added fields apart from the media of the landing', () => {
    const many = <T>(letter: string, count: number, value: T) =>
      Object.fromEntries(Array.from({ length: count }, (_, n) => [`${letter}${n + 1}`, value]));
    const own = many('m', LANDING_MAX_MEDIA, { scale: 50 });
    const added = many('n', LANDING_MAX_ADDED, { page: 'a' });
    const sizes = { ...own, ...many('n', LANDING_MAX_ADDED, { scale: 50 }) };
    expect(read({ added, media: sizes })).not.toBeNull();
    expect(read({ added: many('n', LANDING_MAX_ADDED + 1, { page: 'a' }) })).toBeNull();
    expect(readLandingBoxes(many('m', LANDING_MAX_MEDIA + 1, []))).not.toBeNull();
  });
});

describe('places and the pages of a landing', () => {
  it('make a page changed, and go back with it', () => {
    const { state: added } = addPlace(empty, 'two.html', to);
    expect([...changedPages(added, site)]).toEqual(['two.html']);
    const both = movePlace(added, 'm1', to);
    expect([...changedPages(both, site)].sort()).toEqual(['index.html', 'two.html']);
    expect(landingChanged(alignPlace(empty, 'm1', 'left'), site)).toBe(true);
    expect(resetPage(both, site, 'two.html')).toEqual(movePlace(empty, 'm1', to));
    expect(resetPage(both, site, 'index.html')).toEqual(added);
    expect(resetLanding(both)).toEqual(empty);
  });

  it('offers a video to no background, and nothing to what was removed', () => {
    const ids = (...rest: [kind?: 'image' | 'video', state?: LandingEditState]) =>
      sameMedia(media, 'm1', ...rest).map(one => one.id);
    expect(ids()).toEqual(['m2', 'm3']);
    expect(ids('image')).toEqual(['m2', 'm3']);
    expect(ids('video')).toEqual(['m3']);
    expect(ids('video', removeMedia(empty, 'm3'))).toEqual([]);
  });
});

describe('the size of what was moved', () => {
  const boxes = {
    m1: [
      { v: 390, w: 200, h: 100, x: 195 },
      { v: 1440, w: 600, h: 300, x: 720, m: 610, a: 1 }
    ]
  };
  const css = (
    state: LandingEditState,
    all: Parameters<typeof placeCss>[2] = boxes,
    list = media
  ) => placeCss(state, list, all, id => `.x-${id}`);

  it('is written only for what has another place or side', () => {
    expect(css(changeMedia(empty, 'm1', { scale: 50 }))).toBe('');
    expect(css(removeMedia(movePlace(empty, 'm1', to), 'm1'))).toBe('');
    expect(isPlaced(changeMedia(empty, 'm1', { scale: 50 }), 'm1')).toBe(false);
    expect(isPlaced(alignPlace(empty, 'm1', 'left'), 'm1')).toBe(true);
  });

  it('runs between the measured widths, never wider than the new place', () => {
    const text = css(changeMedia(movePlace(empty, 'm1', to), 'm1', { scale: 50 }));
    // 100 px at 390 and 300 px at 1440.
    expect(text).toContain('width:min(calc(25.714px + 19.048vw), 100vw)!important');
    expect(text).toContain('max-width:100%!important');
    expect(text).toContain('height:auto!important');
    expect(text).toContain('position:static!important');
    expect(text).toMatch(/^\.x-m1(?::not\(#_\)){4}\{/u);
    expect(text).toContain('@layer soty-size{.x-m1');
  });

  it('is only held within its place when nobody measured it', () => {
    const text = css(movePlace(empty, 'm1', to), {});
    expect(text).toContain('max-width:100%!important');
    expect(text).not.toMatch(/[{;]width:/u);
  });

  it('has a side, and stays where it was when only that changed', () => {
    const left = css(alignPlace(empty, 'm1', 'left'));
    expect(left).toContain('margin-left:0!important;margin-right:auto!important');
    expect(left).not.toContain('position:');
    expect(css(alignPlace(empty, 'm1', 'full'))).toContain(';width:100%!important');
  });

  /** The rules for every screen: what is left without those of some screens. */
  const everywhere = (text: string) => text.replace(/@media[^{]*\{(?:[^{}]*\{[^{}]*\})*\}/gu, '');

  it('brings nothing to sight on a screen where the landing hides it', () => {
    const wide = { m1: [{ v: 390, w: 0, h: 0, x: 0 }, boxes.m1[1]!] };
    for (const state of [
      movePlace(empty, 'm1', to),
      alignPlace(empty, 'm1', 'center'),
      alignPlace(empty, 'm1', 'full')
    ]) {
      const text = css(state, wide);
      expect(everywhere(text)).not.toContain('display:');
      expect(text).toMatch(/@media[^{]*min-width[^{]*\{[^}]*display:block/u);
    }
  });

  it('stands over the page on its own kind of screen alone', () => {
    const wide = css(freePlace(empty, 'm1', { x: 50, y: -20 }));
    expect(wide).toContain('position:absolute!important');
    expect(wide).toContain('translate:50% -20px!important');
    // Below that it is in the flow, by the rules of the page itself.
    expect(everywhere(wide)).not.toContain('position:');
    const phone = css(freePlace(empty, 'm1', { x: 10, y: 5 }, 'phone'));
    expect(phone).toContain('translate:10% 5px!important');
    expect(phone).not.toContain('50% -20px');
    expect(everywhere(phone)).not.toContain('position:');
    const both = css(
      freePlace(freePlace(empty, 'm1', { x: 50, y: -20 }), 'm1', { x: 1, y: 2 }, 'phone')
    );
    expect(both).toContain('translate:50% -20px');
    expect(both).toContain('translate:1% 2px');
  });

  it('does not move what is free when its size changes', () => {
    const half = changeMedia(freePlace(empty, 'm1', { x: 50, y: -20 }), 'm1', { scale: 50 });
    // Half as wide, so twice as many of its widths.
    expect(css(half)).toContain('translate:100% -20px!important');
  });

  it('is invented for an added field, and kept in shape for a player', () => {
    const { state } = addPlace(empty, 'index.html', to);
    // 300 px at 390 and 480 px at 1440.
    expect(css(state)).toContain('width:min(calc(233.143px + 17.143vw), 100vw)');
    const player = [item('m1', 'index.html', { kind: 'embed', file: null })];
    const moved = movePlace(empty, 'm1', to);
    expect(css(moved, boxes, player)).toContain('aspect-ratio:600/300!important');
    expect(css(moved, {}, player)).toContain('aspect-ratio:16/9!important');
    expect(css(changeMedia(moved, 'm1', { file: 'x.mp4' }), boxes, player)).not.toContain('aspect');
  });
});
