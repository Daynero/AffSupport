import { describe, expect, it } from 'vitest';
import {
  applyAnalysis,
  applyTranslation,
  blockChanged,
  blockNodes,
  blockPieces,
  blockTemplate,
  blockText,
  changeMedia,
  commit,
  countEntities,
  countOwn,
  editBlock,
  emptyLandingState,
  endGroup,
  fillTokens,
  parseTemplate,
  printTemplate,
  readFrameMessage,
  readLandingExport,
  readLandingState,
  landingTranslateAsks,
  redo,
  replaceEntity,
  replaceOwn,
  resetMedia,
  sameTemplateShape,
  LANDING_SIZE_LAYER,
  scaleCss,
  sizeReaches,
  scaledBox,
  scaleLimit,
  boxAt,
  scaleToSlider,
  sliderToScale,
  startHistory,
  stepScale,
  templateHtml,
  undo,
  type LandingBlock,
  type LandingMark,
  type LandingEditState
} from '@video-compressor/shared';

const bold: LandingMark = { n: 1, tag: 'b', atom: false };
const br: LandingMark = { n: 2, tag: 'br', atom: true };
const img: LandingMark = { n: 3, tag: 'img', atom: true };

function block(id: string, source: string, marks: LandingMark[] = []): LandingBlock {
  return { id, page: 'index.html', source, marks };
}

const blocks = [
  block('b1', 'Лікар <1>Олена Коваль</1> радить', [bold]),
  block('b2', 'Порада Олени Коваль: Нормаліс за 499 грн'),
  block('b3', 'Олена п’є НОРМАЛІС. Ціна 1 499 грн'),
  block('b4', 'Лише <1>сьогодні</1><2/>знижка', [bold, br])
];

const analysis = {
  language: 'uk',
  person: {
    value: 'Олена Коваль',
    forms: { n: 'Олена Коваль', g: 'Олени Коваль' },
    short: { n: 'Олена', g: 'Олени' }
  },
  product: { value: 'Нормаліс', forms: { n: 'Нормаліс', a: 'Нормаліс' } },
  price: { value: '499 грн', forms: {} },
  oldPrice: null
};

const analysed = (): LandingEditState => applyAnalysis(emptyLandingState(), blocks, analysis);
const read = (state: LandingEditState, index: number, language = 'uk') =>
  blockText(state, blocks[index]!, language);

describe('templates', () => {
  it('drops marks that are unknown, repeated or of the wrong kind and keeps the words', () => {
    const nodes = parseTemplate('<1>а</1> <1>б</1> <9>в</9> <2>г</2> <1/>', [bold, br]);
    expect(printTemplate(nodes)).toBe('<1>а</1> б в г ');
  });

  it('keeps literal braces, angles and backslashes', () => {
    const nodes = parseTemplate('a \\{P} \\<1> \\\\ b', [bold]);
    expect(nodes).toEqual([{ type: 'text', text: 'a {P} <1> \\ b' }]);
    expect(printTemplate(nodes)).toBe('a \\{P} \\<1> \\\\ b');
  });

  it('never writes typed markup as HTML', () => {
    const nodes = parseTemplate('<script>alert(1)</script> <1 onclick=x>y</1>', [bold]);
    const html = templateHtml(
      nodes,
      emptyLandingState().entities,
      'uk',
      new Map([[1, { open: '<b>', close: '</b>' }]])
    );
    expect(html).not.toMatch(/<(?!\/?b>)/u);
    expect(html).toContain('&lt;script&gt;');
  });

  it('accepts a translation only with the same marks and tokens', () => {
    const original = 'Лише <1>сьогодні</1><2/>{P} за {price}';
    const marks = [bold, br];
    expect(sameTemplateShape(original, '{P.g} <1>today</1><2/>{price}', marks)).toBe(true);
    expect(sameTemplateShape(original, 'today<2/>{P} {price}', marks)).toBe(false);
    expect(sameTemplateShape(original, '<1>today</1><2/>{D} {price}', marks)).toBe(false);
    expect(sameTemplateShape(original, '<1>a</1><1>b</1><2/>{P} {price}', marks)).toBe(false);
    expect(sameTemplateShape(original, '', marks)).toBe(false);
  });
});

describe('names and prices', () => {
  it('puts tokens in without changing one letter of the landing', () => {
    const state = analysed();
    expect(state.templates).toEqual({
      b1: 'Лікар <1>{P}</1> радить',
      b2: 'Порада {P.g}: {D} за {price}',
      b3: '{p} п’є {D^}. Ціна 1 499 грн'
    });
    for (const one of blocks) expect(blockChanged(state, one, 'uk')).toBe(false);
    expect(countEntities(state, blocks, 'uk')).toEqual({
      person: 3,
      product: 2,
      price: 1,
      oldPrice: 0
    });
  });

  it('changes a name everywhere, in its cases, and falls back to the nominative', () => {
    let state = replaceEntity(
      analysed(),
      'person',
      'Марія Шевчук',
      { uk: { n: 'Марія Шевчук', g: 'Марії Шевчук' } },
      { uk: { n: 'Марія', g: 'Марії' } }
    );
    state = replaceEntity(state, 'price', '799 грн');
    expect(read(state, 0)).toBe('Лікар Марія Шевчук радить');
    expect(read(state, 1)).toBe('Порада Марії Шевчук: Нормаліс за 799 грн');
    expect(read(state, 2)).toBe('Марія п’є НОРМАЛІС. Ціна 1 499 грн');
    const bare = replaceEntity(analysed(), 'person', 'Іван Франко');
    expect(read(bare, 1)).toBe('Порада Іван Франко: Нормаліс за 499 грн');
    expect(read(bare, 2)).toBe('Іван п’є НОРМАЛІС. Ціна 1 499 грн');
  });

  it('keeps a typed name connected to the card', () => {
    let state = editBlock(analysed(), blocks[1]!, 'uk', 'Слово Олени Коваль, лише 499 грн');
    expect(blockTemplate(state, blocks[1]!, 'uk')).toBe('Слово {P.g}, лише {price}');
    state = replaceEntity(state, 'price', '10 грн');
    expect(read(state, 1)).toBe('Слово Олени Коваль, лише 10 грн');
  });

  it('keeps a name called out, but not as a case of its own when it reads like the nominative', () => {
    const called = (v: string) =>
      replaceEntity(
        analysed(),
        'person',
        'Ганна Коваль',
        { uk: { n: 'Ганна Коваль' } },
        { uk: { n: 'Ганна', v } }
      );
    const typed = (state: LandingEditState, text: string) =>
      blockTemplate(editBlock(state, blocks[3]!, 'uk', text), blocks[3]!, 'uk');
    expect(typed(called('Ганно'), 'Ганно, дякую!')).toBe('{p.v}, дякую!');
    expect(typed(called('Ганна'), 'Ганна, дякую!')).toBe('{p}, дякую!');
  });

  it('forgets an edit typed back to what it was', () => {
    const state = editBlock(analysed(), blocks[1]!, 'uk', 'Інше');
    const back = editBlock(state, blocks[1]!, 'uk', 'Порада Олени Коваль: Нормаліс за 499 грн');
    expect(back.edits).toEqual({});
  });

  it('is not an edit to click into a block and leave it as it was', () => {
    const state = analysed();
    for (const one of blocks) {
      const shown = printTemplate(fillTokens(blockNodes(state, one, 'uk'), state.entities, 'uk'));
      expect(editBlock(state, one, 'uk', shown)).toBe(state);
      // The page reads a run of spaces back as one.
      expect(editBlock(state, one, 'uk', ` ${shown.replace(' ', '  ')} `)).toBe(state);
    }
  });

  it('brings back a picture deleted together with the words around it, but not a line break', () => {
    const one = block('b5', 'а<2/><3/>б', [br, img]);
    expect(editBlock(emptyLandingState(), one, 'und', 'в').edits).toEqual({ und: { b5: 'в<3/>' } });
  });

  it('moves edits made before the language was known', () => {
    const early = editBlock(emptyLandingState(), blocks[1]!, 'und', 'Олена Коваль тут');
    const state = applyAnalysis(early, blocks, analysis);
    expect(state.edits).toEqual({ uk: { b2: '{P} тут' } });
  });
});

describe('translation', () => {
  const translation = {
    language: 'pl',
    blocks: {
      b1: 'Lekarz <1>{P}</1> radzi',
      b2: 'Rada {P.g}: {D} za {price}',
      b4: 'Tylko dzisiaj'
    },
    forms: {
      person: {
        forms: { n: 'Olena Kowal', g: 'Oleny Kowal' },
        short: { n: 'Olena' }
      },
      product: { forms: { n: 'Normalis' } }
    }
  };

  it('leaves a broken block untranslated and shows the original', () => {
    const { state, rejected } = applyTranslation(analysed(), blocks, translation);
    expect(rejected).toEqual(['b4']);
    expect(state.languages).toEqual(['uk', 'pl']);
    expect(read(state, 1, 'pl')).toBe('Rada Oleny Kowal: Normalis za 499 грн');
    expect(read(state, 3, 'pl')).toBe('Лише сьогодні знижка');
    // Untranslated words keep the names of their own language.
    expect(read(state, 2, 'pl')).toBe('Олена п’є НОРМАЛІС. Ціна 1 499 грн');
  });

  it('keeps a person’s edit through another translation and through switching languages', () => {
    let { state } = applyTranslation(analysed(), blocks, translation);
    state = editBlock(state, blocks[0]!, 'pl', 'Doktor <1>Olena Kowal</1>');
    ({ state } = applyTranslation(state, blocks, {
      ...translation,
      blocks: { b1: 'Medyk <1>{P}</1> radzi' }
    }));
    expect(read(state, 0, 'pl')).toBe('Doktor Olena Kowal');
    expect(read(state, 0, 'uk')).toBe('Лікар Олена Коваль радить');
    expect(read(state, 1, 'pl')).toBe('Rada Oleny Kowal: Normalis za 499 грн');
  });
});

describe('an edit begun before the language was known', () => {
  it('is kept in the language found meanwhile', () => {
    const next = editBlock(analysed(), blocks[0]!, 'und', 'Лікарка радить');
    expect(next.edits).toEqual({ uk: { [blocks[0]!.id]: 'Лікарка радить' } });
    expect(read(next, 0)).toBe('Лікарка радить');
  });
});

describe('own words', () => {
  it('takes a hyphen, a sign and a dash as ordinary characters', () => {
    const text = [{ ...blocks[0]!, source: 'Омега-3 на 50-60 днів - 100% (так)', marks: [] }];
    const start = emptyLandingState();
    for (const query of ['Омега-3', '50-60', '-', '(так)', 'днів - 100%'])
      expect(countOwn(start, text, 'und', query)).toBeGreaterThan(0);
    expect(blockPieces(start, text[0]!, 'und', 'омега-3')[0]).toEqual({ t: 'Омега-3', h: 'own' });
  });

  it('finds a whole word only and replaces it in one state', () => {
    const state = analysed();
    expect(countOwn(state, blocks, 'uk', 'знижка')).toBe(1);
    expect(countOwn(state, blocks, 'uk', 'знижки')).toBe(0);
    expect(countOwn(state, blocks, 'uk', 'зниж')).toBe(0);
    expect(countOwn(state, blocks, 'uk', '  ')).toBe(0);
    const next = replaceOwn(state, blocks, 'uk', 'сьогодні', '$& завтра');
    expect(read(next, 3)).toBe('Лише $& завтра знижка');
    expect(blockPieces(state, blocks[3]!, 'uk', 'знижка').at(-1)).toEqual({
      t: 'знижка',
      h: 'own'
    });
  });
});

describe('undo', () => {
  it('goes back and forward, and joins one drag into one step', () => {
    const start = emptyLandingState();
    let history = startHistory(start);
    history = commit(history, changeMedia(history.present, 'm1', { file: 'a.webp' }));
    for (const scale of [120, 140, 160])
      history = commit(history, changeMedia(history.present, 'm1', { scale }), 'scale:m1');
    history = commit(
      endGroup(history),
      changeMedia(history.present, 'm1', { scale: 200 }),
      'scale:m1'
    );
    expect(history.past).toHaveLength(3);
    history = undo(undo(history));
    expect(history.present.media).toEqual({ m1: { file: 'a.webp' } });
    history = redo(history);
    expect(history.present.media).toEqual({ m1: { file: 'a.webp', scale: 160 } });
    expect(resetMedia(history.present, 'm1').media).toEqual({});
    expect(undo(undo(undo(history))).present).toBe(start);
  });
});

describe('size', () => {
  it('has 100 in the middle, 10 and 300 at the ends, and sticks to the middle', () => {
    expect([-1, -0.5, 0.03, 0.5, 1].map(t => sliderToScale(t))).toEqual([10, 55, 100, 200, 300]);
    for (const scale of [10, 55, 100, 200, 300])
      expect(sliderToScale(scaleToSlider(scale), false)).toBe(scale);
    expect([stepScale(100, 1), stepScale(103, -1), stepScale(300, 1), stepScale(10, -1)]).toEqual([
      105, 100, 300, 10
    ]);
  });

  it('never grows a picture past the edge of the screen', () => {
    expect(scaledBox({ v: 390, w: 300, h: 150, x: 195 }, 300)).toEqual({ w: 390, h: 195 });
    expect(scaledBox({ v: 1280, w: 200, h: 100, x: 200 }, 300)).toEqual({ w: 400, h: 200 });
    expect(scaledBox({ v: 1280, w: 200, h: 100, x: 200 }, 50)).toEqual({ w: 100, h: 50 });
  });

  it('writes nothing at 100 % and even rules between the measured widths', () => {
    const boxes = [
      { v: 400, w: 400, h: 200, x: 200 },
      { v: 1200, w: 800, h: 400, x: 600 }
    ];
    expect(scaleCss('.a', 100, boxes)).toBe('');
    const css = scaleCss('.a', 50, boxes);
    // 200px at 400 and 400px at 1200: 100px + 25vw.
    expect(css).toContain('width:min(calc(100px + 25vw), 100vw)!important');
    // A slide of a carousel has a basis of its own, and it would win over the width.
    expect(css).toContain('flex:0 0 auto!important');
    expect(css).not.toContain('margin-left');
    // The landing's own `!important` under an id loses too.
    expect(css).toMatch(/^\.a(:not\(#_\)){4}\{/u);
  });

  it('wins over important rules in layers and a width a script keeps writing', () => {
    const css = scaleCss('.a', 50, [{ v: 1440, w: 400, h: 200, x: 700 }]);
    const [plain, layered] = css.split(`@layer ${LANDING_SIZE_LAYER}{`);
    expect(layered).toBe(`${plain}}`);
    for (const side of ['min', 'max'])
      expect(plain).toContain(`${side}-width:min(200px, 50vw)!important`);
  });

  it('takes a hundred of another file for the width of the original', () => {
    const boxes = [{ v: 1440, w: 400, h: 200, x: 700 }];
    expect(scaleCss('.a', 100, boxes)).toBe('');
    expect(scaleCss('.a', 100, boxes, true)).toContain('width:min(400px, 100vw)!important');
    const state = changeMedia(emptyLandingState(), 'm1', { file: 'a.webp', scale: 100 });
    expect(state.media.m1).toEqual({ file: 'a.webp', scale: 100 });
    expect(readLandingState(JSON.parse(JSON.stringify(state)))).toEqual(state);
    expect(changeMedia(state, 'm1', { scale: undefined }).media.m1).toEqual({ file: 'a.webp' });
  });

  it('stops where the picture would be cut, and says so in per cent', () => {
    // The owner's picture: 480 wide at the left of a block that cuts at 800.
    const box = { v: 1440, w: 480, h: 240, x: 560, m: 800, a: 0 };
    expect(scaledBox(box, 156)).toEqual({ w: 748.8, h: 374.4 });
    expect(scaledBox(box, 300)).toEqual({ w: 800, h: 400 });
    expect(scaleLimit(box)).toBe(166);
    expect(scaleLimit({ ...box, m: 480 })).toBe(100);
    // An old agent tells no room: the edge of the screen is all that is known.
    expect(scaleLimit({ v: 390, w: 300, h: 150, x: 195 })).toBe(130);
  });

  it('knows the original between two measured screens, and not outside of them', () => {
    const boxes = [
      { v: 400, w: 300, h: 150, x: 200, m: 400, a: 1 },
      { v: 800, w: 500, h: 250, x: 400, m: 800, a: 1 }
    ];
    expect(boxAt(boxes, 600)).toEqual({ v: 600, w: 400, h: 200, x: 300, m: 600, a: 1 });
    expect(boxAt(boxes, 800)).toEqual(boxes[1]);
    expect(boxAt(boxes, 1000)).toBeUndefined();
  });

  it('keeps in place what the landing keeps: nothing, the middle or the right side', () => {
    const css = (a: number) =>
      scaleCss('.a', 150, [{ v: 1440, w: 400, h: 200, x: 700, m: 800, a }]);
    expect(css(0)).not.toContain('margin');
    expect(css(1)).toContain('margin-left:calc((100% - min(600px, 100vw)) / 2)!important');
    expect(css(2)).toContain('margin-right:0!important');
  });

  it('lets a picture drawn smaller than it is laid out stay wider than the screen', () => {
    const boxes = [390, 1440].map(v => ({ v, w: v * 1.5, h: v, x: v / 2, m: v * 1.5, a: 1 }));
    expect(scaleCss('.a', 300, boxes)).toContain('150vw)');
  });

  it('writes a size known on one screen only for screens of that kind, and for no other', () => {
    const css = scaleCss('.a', 50, [{ v: 1440, w: 800, h: 400, x: 720 }]);
    // On a phone it may be as wide as the screen: 50 % of this one says nothing about that one.
    expect(css.startsWith('@media (min-width:1024px){')).toBe(true);
    // Known on a tablet and a computer, it says nothing about a phone either.
    const wide = [834, 1440].map(v => ({ v, w: v / 2, h: 200, x: v / 2 }));
    expect(scaleCss('.a', 50, wide).startsWith('@media (min-width:600px){')).toBe(true);
    expect([390, 834, 1200, 1920].map(v => sizeReaches(wide, v))).toEqual([
      false,
      true,
      true,
      true
    ]);
    const on = (v: number) => scaleCss('.a', 50, [{ v, w: 300, h: 150, x: 150 }]);
    expect(on(390).startsWith('@media (max-width:599.98px){')).toBe(true);
    expect(on(834).startsWith('@media (min-width:600px) and (max-width:1023.98px){')).toBe(true);
    expect(css).toContain('width:min(400px, 50vw)!important;height:auto!important');
    expect(css).toContain('aspect-ratio:400/200!important');
    expect(scaleCss('.a', 50, [{ v: 1440, w: 0, h: 0, x: 0 }])).toBe('');
    expect(scaleCss('.a', 50, [{ v: 1440, w: 1, h: 1, x: 0 }])).toBe('');
  });
});

describe('what comes from outside', () => {
  it('reads only well-formed messages of this load', () => {
    const edit = { v: 1, channel: 'c', type: 'edit', blockId: 'b1', text: 'x' };
    expect(readFrameMessage(edit, 'c')).toEqual({ type: 'edit', blockId: 'b1', text: 'x' });
    for (const bad of [
      null,
      'edit',
      { ...edit, v: 2 },
      { ...edit, channel: 'd' },
      { ...edit, blockId: '__proto__' },
      { ...edit, text: 'x'.repeat(5_001) },
      { ...edit, type: 'open' },
      { v: 1, channel: 'c', type: 'rects', rects: [{ id: 'm1', x: NaN, y: 0, w: 1, h: 1 }] }
    ])
      expect(readFrameMessage(bad, 'c')).toBeNull();
    expect(readFrameMessage({ ...edit, channel: '' }, '')).toBeNull();
  });

  it('translates the original as the person left it', () => {
    let state = editBlock(analysed(), blocks[0]!, 'uk', 'Лікарка радить');
    state = editBlock(state, blocks[2]!, 'uk', '');
    const asked = landingTranslateAsks(state, blocks, 'pl').flatMap(ask => ask.blocks);
    expect(asked.find(one => one.id === 'b1')?.text).toBe('Лікарка радить');
    expect(asked.some(one => one.id === 'b3')).toBe(false);
    const done = applyTranslation(state, blocks, {
      language: 'pl',
      blocks: { b1: 'Lekarka radzi' },
      forms: {}
    });
    expect(done.rejected).toEqual([]);
    expect(blockText(done.state, blocks[0]!, 'pl')).toBe('Lekarka radzi');
    expect(blockText(done.state, blocks[2]!, 'pl')).toBe('');
  });

  it('reads its own state back and refuses a changed shape', () => {
    let { state } = applyTranslation(analysed(), blocks, {
      language: 'pl',
      blocks: {},
      forms: {}
    });
    state = changeMedia(state, 'm1', { file: 'a.webp', scale: 120 });
    const saved = JSON.parse(JSON.stringify(state)) as LandingEditState;
    expect(readLandingState(saved)).toEqual(state);
    for (const file of ['../a.webp', '/etc/passwd', 'a/b.webp', '.env'])
      expect(readLandingState({ ...saved, media: { m1: { file } } })).toBeNull();
    expect(readLandingState({ ...saved, media: { m1: { scale: 301 } } })).toBeNull();
    expect(readLandingState({ ...saved, languages: ['uk', 'uk'] })).toBeNull();
    expect(readLandingState({ ...saved, edits: { '<x>': {} } })).toBeNull();
    expect(readLandingState(JSON.parse('{"__proto__":{}}'))).toBeNull();
  });

  it('reads an export request', () => {
    const request = {
      languages: ['uk'],
      images: 'optimal',
      videos: 'original',
      archive: true,
      stripMetadata: true,
      renameMedia: false
    };
    expect(readLandingExport(request)).toEqual(request);
    expect(readLandingExport({ ...request, languages: [] })).toBeNull();
    expect(readLandingExport({ ...request, images: 'tiny' })).toBeNull();
  });
});
