import { describe, expect, it } from 'vitest';
import {
  applyAnalysis,
  applyPictures,
  changeMedia,
  emptyLandingState,
  landingPictureReasons,
  landingPicturesToReplace,
  landingReworked,
  removeMedia,
  replaceEntity,
  type LandingBlock,
  type LandingEntityKey,
  type LandingMedia
} from '@video-compressor/shared';

const blocks: LandingBlock[] = [
  { id: 'b1', page: 'index.html', source: 'Лікар Остап Вигаданий радить Кардіотон', marks: [] },
  { id: 'b2', page: 'index.html', source: 'Лише 1 299 грн замість 2598 грн', marks: [] }
];
const analysed = applyAnalysis(emptyLandingState(), blocks, {
  language: 'uk',
  person: {
    value: 'Остап Вигаданий',
    forms: { n: 'Остап Вигаданий', g: 'Остапа Вигаданого' },
    short: { n: 'Остап' }
  },
  product: { value: 'Кардіотон', forms: { n: 'Кардіотон', g: 'Кардіотону' } },
  price: { value: '1 299 грн', forms: {} },
  oldPrice: { value: '2598 грн', forms: {} }
});
const all = (names: Partial<Record<LandingEntityKey, string>>, state = analysed) =>
  Object.entries(names).reduce(
    (before, [key, value]) => replaceEntity(before, key as LandingEntityKey, value),
    state
  );
const why = (state: typeof analysed, text: string, language: string | null = 'uk', shown = 'uk') =>
  landingPictureReasons(applyPictures(state, { m1: { text, language } }), 'm1', shown);

describe('pictures that fell behind the text', () => {
  it('finds nothing wrong before anything is replaced or translated', () => {
    expect(landingReworked(analysed, 'uk')).toBe(false);
    expect(why(analysed, 'Остап Вигаданий: Кардіотон за 1299 грн')).toEqual([]);
    expect(landingReworked(all({ price: '899 грн' }), 'uk')).toBe(true);
    expect(landingReworked(analysed, 'pl')).toBe(true);
  });

  it('finds the replaced name in any capitals and case, as the picture has it', () => {
    const state = all({ product: 'Судинорм', person: 'Іван Казкин' });
    expect(why(state, 'КАРДІОТОН — здорове серце')).toEqual([{ why: 'product', was: 'КАРДІОТОН' }]);
    expect(why(state, 'Відгук про курс Кардіотону')).toEqual([
      { why: 'product', was: 'Кардіотону' }
    ]);
    expect(why(state, 'Порада Остапа Вигаданого')).toEqual([
      { why: 'person', was: 'Остапа Вигаданого' }
    ]);
    // The surname alone is still the old person.
    expect(why(state, 'д-р Вигаданий')).toEqual([{ why: 'person', was: 'Вигаданий' }]);
    expect(why(state, 'Кардіотонік і остапівці')).toEqual([]);
    expect(why(state, 'Судинорм радить Іван Казкин')).toEqual([]);
  });

  it('does not take what the new name also has for the old one', () => {
    const state = all({ person: 'Остап Казкин', product: 'Кардіотон Форте' });
    expect(why(state, 'Остап радить')).toEqual([]);
    expect(why(state, 'Кардіотон Форте')).toEqual([]);
    expect(why(state, 'Остап Вигаданий')).toEqual([{ why: 'person', was: 'Остап Вигаданий' }]);
  });

  it('finds the old price however it is written, and no other number', () => {
    const state = all({ price: '899 грн' });
    for (const [text, was] of [
      ['Лише 1299 грн', '1299 грн'],
      ['ЛИШЕ 1299', '1299'],
      ["1'299 UAH", "1'299 UAH"],
      ['100\n1299 грн', '1299 грн'],
      ['Ціна 1 299 грн!', '1 299 грн'],
      ['1.299,00 ₴', '1.299,00 ₴']
    ])
      expect(why(state, text!)).toEqual([{ why: 'price', was }]);
    for (const text of [
      '899 грн',
      '12990 відгуків',
      '№ 11299',
      '2598 грн',
      '1299 мг',
      '1299%',
      '21 299 грн'
    ])
      expect(why(state, text)).toEqual([]);
    const both = all({ price: '1199 грн', oldPrice: '1 299 грн' });
    // The old price is now what the price was: the picture is right again.
    expect(why(both, '1299 грн')).toEqual([]);
    expect(why(both, '2598 грн')).toEqual([{ why: 'oldPrice', was: '2598 грн' }]);
  });

  it('takes a short number for a price only beside its currency', () => {
    const cheap = { value: '$49', forms: {} };
    const first = applyAnalysis(emptyLandingState(), blocks, {
      language: 'uk',
      person: null,
      product: null,
      price: cheap,
      oldPrice: null
    });
    const state = all({ price: '$39' }, first);
    expect(why(state, 'Мені 49 років')).toEqual([]);
    expect(why(state, 'Only $49')).toEqual([{ why: 'price', was: '$49' }]);
    expect(why(state, 'Only 49 €')).toEqual([{ why: 'price', was: '49 €' }]);
  });

  const priced = (from: string, to: string) =>
    all(
      { price: to },
      applyAnalysis(emptyLandingState(), blocks, {
        language: 'pl',
        person: null,
        product: null,
        price: { value: from, forms: {} },
        oldPrice: null
      })
    );
  it.each([
    ['49 zł', '39 zł', 'tylko 49zł', '49zł'],
    ['49 zł', '39 zł', 'tylko 49,00 PLN', '49,00 PLN'],
    ['39,90 €', '39,50 €', 'nur 39,90 €', '39,90 €'],
    ['99 €', '89 €', 'nur 1.099 €', null],
    ['299 грн', '199 грн', '1 299 грн', null],
    ['100 zł', '89 zł', '100% naturalny', null],
    ['500 грн', '400 грн', 'Капсули 500 мг', null],
    ['39,90 €', '39,50 €', 'nur 39,50 €', null],
    ['S/ 89', 'S/ 79', 'Solo S/ 89', 'S/ 89'],
    ['49 KM', '39 KM', 'samo 49 KM', '49 KM'],
    ['49,-', '39,-', 'nur 49,-', '49,-'],
    ['49 KM', '39 KM', '49 godina', null],
    ['299 грн', '199 грн', '598\n299 грн', '299 грн'],
    ['299 грн', '199 грн', '599 грн 299 грн', '299 грн'],
    ['30 zł', '20 zł', '49 zł 30 kapsułek', null],
    ['500 грн', '400 грн', '500 капсул', null]
  ])('takes %s, now %s, for the price in «%s»: %s', (from, to, text, was) => {
    expect(why(priced(from, to), text, 'pl', 'pl')).toEqual(was ? [{ why: 'price', was }] : []);
  });

  const called = (value: string, now: string) =>
    all(
      { person: now },
      applyAnalysis(emptyLandingState(), blocks, {
        language: 'uk',
        person: { value, forms: { n: value }, short: {} },
        product: null,
        price: null,
        oldPrice: null
      })
    );
  it.each([
    ['Ali Yılmaz', 'ALİ YILMAZ', 'ALİ YILMAZ'],
    ['Γιώργος', 'Ο ΓΙΩΡΓΟΣ λέει', 'ΓΙΩΡΓΟΣ'],
    ['Jörg Weiß', 'Dr. JÖRG WEISS rät', 'JÖRG WEISS'],
    ['María del Carmen Ruiz', 'Salud del corazón', null],
    ['María del Carmen Ruiz', 'Dra. RUIZ', 'RUIZ'],
    ['Sofía Peña', 'Vale la pena', null],
    ['Sofía Peña', 'Vale la pena, dice Peña', 'Peña'],
    ['Ali Yılmaz', 'Dr. Yilmaz', 'Yilmaz'],
    ['ნინო ბერიძე', 'ბერიძე', 'ბერიძე']
  ])('finds %s in «%s»: %s', (name, text, was) => {
    expect(why(called(name, 'Іван Казкин'), text)).toEqual(was ? [{ why: 'person', was }] : []);
  });

  it('finds words of another language in a translation only', () => {
    expect(why(analysed, 'Free delivery', 'en')).toEqual([]);
    expect(why(analysed, 'Знижка', 'uk', 'pl')).toEqual([{ why: 'language', was: 'uk' }]);
    expect(why(analysed, 'Zniżka', 'pl', 'pl')).toEqual([]);
    expect(why(analysed, 'Desconto', 'pt-BR', 'pt')).toEqual([]);
    // A logo or a number is of no language.
    expect(why(analysed, 'CE 2024', null, 'pl')).toEqual([]);
  });

  it('lists each file once, and not the picture that was replaced', () => {
    const picture = (id: string, file: string): LandingMedia => ({
      id,
      file,
      kind: 'image',
      page: 'index.html',
      sprite: false
    });
    const media = [picture('m1', 'a.jpg'), picture('m2', 'a.jpg'), picture('m3', 'b.jpg')];
    const words = { text: 'Кардіотон', language: null };
    const state = applyPictures(all({ product: 'Судинорм' }), { m1: words, m2: words, m3: words });
    const listed = (of: typeof state) =>
      landingPicturesToReplace(of, media, 'uk').map(one => one.media.id);
    expect(listed(state)).toEqual(['m1', 'm3']);
    expect(listed(changeMedia(state, 'm3', { file: 'new.png' }))).toEqual(['m1']);
    // Another size is still the same picture.
    expect(listed(changeMedia(state, 'm3', { scale: 50 }))).toEqual(['m1', 'm3']);
    // Nobody has to replace what is no longer on the page.
    expect(listed(removeMedia(state, 'm3'))).toEqual(['m1']);
  });
});
