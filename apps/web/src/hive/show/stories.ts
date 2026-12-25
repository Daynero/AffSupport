import { clamp, ease, fade, fill, flag, lin, mix, move, put, say, seg, spring } from './motion';
import type { ShowWords } from './show-words';

/**
 * What each show looks like at a moment of its story. `t` runs 0…1 and is the only input that
 * moves, so a pause, reduced motion and a return to a moment all give the same picture.
 */

export const TOOL_SHOWS = ['compress', 'cover', 'transcribe', 'landopt', 'landview'] as const;
export const SPACE_SHOWS = ['studio', 'launches', 'catalogs', 'landings', 'files'] as const;
export type ToolShowId = (typeof TOOL_SHOWS)[number];
export type SpaceShowId = (typeof SPACE_SHOWS)[number];
export type ShowId = ToolShowId | SpaceShowId;

/** The moving elements of a show by their `data-part`, each list in document order. */
export type Parts = Readonly<Record<string, HTMLElement[]>>;

/** Where things stand inside a show. Read once per size, never while a frame is drawn. */
export type Places = {
  /** From where each flying thing starts, against where it lands: dx, dy and the width's share. */
  flights: Flight[];
  /** Each word of the timeline as shares of its length. */
  words: Array<readonly [number, number]>;
  length: number;
  /** The calm moment, when it depends on the layout. */
  rest?: number;
};
type Flight = readonly [dx: number, dy: number, share: number];

export type Moment = {
  parts: Parts;
  t: number;
  words: ShowWords;
  places: Places;
  /** Plays a clip while its word is said. */
  play: (holder: HTMLElement, on: boolean) => void;
};

export type Story = {
  /** How long one round takes, in seconds. */
  seconds: number;
  /** The moment that tells the story in one still picture. */
  rest: number;
  draw(moment: Moment): void;
  measure?(parts: Parts, body: HTMLElement): Places;
};

export const NOWHERE: Places = { flights: [], words: [], length: 0 };

/** The first of the parts with this name; every story draws only parts its picture has. */
const one = (parts: Parts, name: string) => parts[name]![0]!;
const px = (value: number) => `${value.toFixed(1)}px`;
const percent = (value: number) => `${value.toFixed(1)}%`;

/** A queue of files: one piece of work after another. */
function queue(
  { parts, t }: Moment,
  each: (row: number, share: number, work: number, since: number, end: number, done: number) => void
) {
  const count = parts.row!.length;
  const end = seg(0.93, 0.985, t);
  let sum = 0;
  let ready = 0;
  let busy = 0;
  for (let i = 0; i < count; i++) {
    const from = 0.05 + i * 0.175;
    const to = from + 0.235;
    const share = lin(from, to, t);
    const finished = seg(to - 0.004, to + 0.03, t);
    const done = finished * (1 - end);
    const work = seg(from - 0.012, from + 0.012, t) * (1 - finished);
    sum += mix(share, ease(share), 0.55);
    if (share >= 1) ready++;
    else if (share > 0) busy++;
    fade(parts.queued![i]!, Math.max(1 - seg(from - 0.012, from + 0.012, t), end));
    fade(parts.working![i]!, work);
    fade(parts.done![i]!, done);
    flag(parts.row![i]!, 'is-on', work > 0.5);
    put(
      parts.edge![i]!,
      'background-color',
      done > 0.5
        ? 'var(--color-success-solid)'
        : work > 0.5
          ? 'var(--color-primary-solid)'
          : 'var(--hive-queued)'
    );
    each(i, share, work, t - to, end, done);
  }
  if (end > 0.5) sum = ready = busy = 0;
  fill(one(parts, 'all'), (sum / count) * (1 - end));
  say(one(parts, 'ready'), String(ready));
  say(one(parts, 'busy'), String(busy));
  say(one(parts, 'percent'), `${Math.round((sum / count) * 100)} %`);
}

/** A file gets lighter: a bar, then the size before and after. */
const lighter: Story = {
  seconds: 11,
  rest: 0.7,
  draw(moment) {
    const { parts } = moment;
    queue(moment, (i, share, work, _since, _end, done) => {
      fade(parts.run![i]!, work);
      fill(parts.bar![i]!, share);
      say(parts.share![i]!, `${Math.round(share * 100)} %`);
      fade(parts.result![i]!, done);
      move(parts.result![i]!, `translateY(${px((1 - done) * 10)})`);
    });
  }
};

const cover: Story = {
  seconds: 11,
  rest: 0.7,
  draw(moment) {
    const { parts } = moment;
    queue(moment, (i, share, work, _since, end) => {
      fade(parts.scan![i]!, work);
      move(parts.scan![i]!, `translateX(${percent(share * 700 - 100)})`);
      const first = seg(0.02, 0.22, share) * (1 - end);
      const last = seg(0.78, 0.98, share) * (1 - end);
      move(parts.screen![i * 2]!, `translateY(${percent((first - 1) * 101)})`);
      move(parts.screen![i * 2 + 1]!, `translateY(${percent((last - 1) * 101)})`);
    });
  }
};

const transcribe: Story = {
  seconds: 13,
  rest: 0.72,
  draw(moment) {
    const { parts } = moment;
    queue(moment, (i, share, _work, since, end, done) => {
      fade(parts.wave![i]!, 1 - done);
      put(parts.heard![i]!, 'clip-path', `inset(0 ${percent(100 - share * 100)} 0 0)`);
      const line = parts.line![i]!;
      const text = line.dataset.text ?? '';
      say(line, text.slice(0, done > 0 ? Math.round(text.length * lin(0, 0.1, since)) : 0));
      fade(line, done);
      fade(parts.copy![i]!, seg(0.09, 0.13, since) * (1 - end));
    });
  }
};

const landview: Story = {
  seconds: 11,
  rest: 0.4,
  draw({ parts, t }) {
    const count = parts.wait!.length;
    const end = seg(0.94, 0.99, t);
    const phones = seg(0.56, 0.61, t) * (1 - end);
    let ready = 0;
    let sum = 0;
    for (let i = 0; i < count; i++) {
      const from = 0.02 + i * 0.045;
      const share = lin(from, from + 0.1, t);
      const shown = seg(from + 0.095, from + 0.12, t);
      sum += share;
      if (share >= 1) ready++;
      fade(parts.wait![i]!, Math.max(1 - shown, end));
      fill(parts.waitBar![i]!, share * (1 - end));

      const roll = seg(0.5, 0.56, t) * 10 - seg(from + 0.14, from + 0.44, t) * 34;
      const phone = seg(i * 0.012 + 0.55, i * 0.012 + 0.61, t) * (1 - end);
      const desk = parts.desk![i]!;
      const hand = parts.phone![i]!;
      fade(desk, shown * (1 - phone) * (1 - end));
      move(desk.firstElementChild as HTMLElement, `translateY(${roll.toFixed(2)}%)`);
      fade(hand, phone);
      move(hand, `translateX(-50%) translateY(${px((1 - phone) * 14)})`);
      move(
        hand.firstElementChild as HTMLElement,
        `translateY(${(-seg(0.64, 0.92, t) * 30).toFixed(2)}%)`
      );
    }
    move(one(parts, 'knob'), `translateX(${percent(phones * 100)})`);
    fill(one(parts, 'all'), (sum / count) * (1 - end));
    say(one(parts, 'ready'), String(end > 0.5 ? 0 : ready));
  }
};

/** The centre of an element inside a show, whatever the page's scroll and the show's scale. */
function centre(element: HTMLElement, root: HTMLElement) {
  let x = element.offsetWidth / 2;
  let y = element.offsetHeight / 2;
  for (
    let at: HTMLElement | null = element;
    at && at !== root;
    at = at.offsetParent as HTMLElement | null
  ) {
    x += at.offsetLeft;
    y += at.offsetTop;
  }
  return [x, y] as const;
}

function flight(from: HTMLElement, to: HTMLElement, root: HTMLElement): Flight {
  const [fromX, fromY] = centre(from, root);
  const [toX, toY] = centre(to, root);
  return [fromX - toX, fromY - toY, from.offsetWidth / (to.offsetWidth || 1)];
}

/** The playhead's way along the words: when it starts and stops, and the margin at both ends. */
const PLAY = { from: 0.36, to: 0.93, margin: 0.004, way: 0.992 };

const studio: Story = {
  seconds: 14,
  rest: 0.62,
  measure(parts, body) {
    const length = one(parts, 'strip').offsetWidth || 1;
    const words = parts.word!.map(
      word => [word.offsetLeft / length, (word.offsetLeft + word.offsetWidth) / length] as const
    );
    // The calm picture stands in the middle of the second key word, with its clip on screen.
    const [start, stop] = words[3]!;
    const middle = ((start + stop) / 2 - PLAY.margin) / PLAY.way;
    return {
      flights: parts.insert!.map(insert =>
        flight(body.querySelector(`[data-from="${insert.dataset.clip}"]`)!, insert, body)
      ),
      words,
      length,
      rest: PLAY.from + clamp(middle) * (PLAY.to - PLAY.from)
    };
  },
  draw({ parts, t, places, play }) {
    const end = seg(0.95, 0.995, t);
    const playing = lin(PLAY.from, PLAY.to, t);
    parts.insert!.forEach((insert, i) => {
      const from = 0.03 + i * 0.07;
      const q = seg(from, from + 0.13, t);
      const [dx, dy, share] = places.flights[i]!;
      const left = 1 - q;
      const arc = Math.sin(q * Math.PI) * -46;
      fade(insert, seg(from, from + 0.02, t) * (1 - end));
      move(
        insert,
        `translate(${px(dx * left)}, ${px(dy * left + arc)}) scale(${mix(Math.min(1, share), 1, q).toFixed(3)})`
      );
      flag(insert, 'is-flying', q > 0 && q < 1);
    });

    const x = PLAY.margin + playing * PLAY.way;
    const head = one(parts, 'playhead');
    move(head, `translateX(${px(x * places.length)})`);
    fade(head, seg(0.33, 0.36, t) * (1 - end));

    let clip = 0;
    parts.word!.forEach((word, i) => {
      const [from, to] = places.words[i]!;
      const now = playing > 0 && x >= from - 0.003 && x < to + 0.006;
      const said =
        playing > 0 && end < 1
          ? Math.min(seg(from - 0.012, from + 0.004, x), 1 - seg(to - 0.004, to + 0.012, x)) *
            (1 - end)
          : 0;
      flag(word, 'is-now', now && end < 0.5);
      const caption = parts.caption![i]!;
      fade(caption, said);
      move(caption, `translateX(-50%) scale(${mix(0.86, 1, said).toFixed(3)})`);
      if (word.dataset.key === undefined) return;
      const shot = parts.shot![clip++]!;
      fade(shot, said);
      play(shot, said > 0);
      move(shot, `scale(${mix(1.08, 1.01, lin(from, to, x)).toFixed(4)})`);
    });
  }
};

/** The creatives the launch takes, and when each of its three steps starts. */
const PICKED = [1, 2, 4];
const STEPS = [0.3, 0.44, 0.6, 0.72] as const;

const launches: Story = {
  seconds: 11,
  rest: 0.82,
  draw({ parts, t }) {
    const end = seg(0.94, 0.99, t);
    const chosen = seg(0.24, 0.3, t) * (1 - end);
    parts.creative!.forEach((creative, i) => {
      const order = PICKED.indexOf(i);
      const picked = order >= 0;
      const q = picked ? lin(0.05 + order * 0.06, 0.11 + order * 0.06, t) : 0;
      const pop = spring(q) * (1 - end);
      fade(parts.tick![i]!, Math.min(1, pop * 1.4));
      move(parts.tick![i]!, `scale(${pop.toFixed(3)})`);
      fade(parts.ring![i]!, ease(q) * (1 - end));
      const out = picked ? 0 : chosen;
      const up = picked ? chosen : 0;
      move(creative, `translateY(${px(-6 * up)}) scale(${mix(1, 0.965, out).toFixed(3)})`);
      put(creative, 'filter', out > 0.01 ? `brightness(${mix(1, 0.42, out).toFixed(2)})` : 'none');
    });

    const press = Math.max(0, 1 - Math.abs(t - 0.265) / 0.02);
    move(one(parts, 'go'), `scale(${(1 - press * 0.07).toFixed(3)})`);

    parts.stepBar!.forEach((bar, i) => {
      const from = STEPS[i]!;
      const to = STEPS[i + 1]!;
      const share = lin(from, to - 0.01, t);
      const check = spring(lin(to - 0.012, to + 0.03, t)) * (1 - end);
      fill(bar, mix(share, ease(share), 0.6) * (1 - end));
      const dot = parts.dot![i]!;
      flag(dot, 'is-done', share >= 1 && end < 0.5);
      move(dot.firstElementChild as SVGElement, `scale(${check.toFixed(3)})`);
    });

    const link = seg(0.73, 0.78, t) * (1 - end);
    fade(one(parts, 'link'), link);
    move(one(parts, 'link'), `translateY(${px((1 - link) * 14)})`);
  }
};

const catalogs: Story = {
  seconds: 10,
  rest: 0.82,
  draw({ parts, t }) {
    const end = seg(0.95, 0.995, t);
    const minute = Math.min(60, 56 + Math.floor(lin(0, 0.13, t) * 4.001));
    const clock = one(parts, 'clock');
    say(clock, end > 0.5 ? '08:56' : minute === 60 ? '09:00' : `08:${minute}`);
    flag(clock, 'is-on', t > 0.13 && t < 0.24);
    const rows = parts.queued!.length;
    const perRow = parts.product!.length / rows;
    for (let row = 0; row < rows; row++) {
      const from = 0.15 + row * 0.055;
      const to = from + 0.42;
      const started = seg(from, from + 0.02, t);
      const finished = seg(to, to + 0.02, t);
      fade(parts.queued![row]!, Math.max(1 - started, end));
      fade(parts.working![row]!, started * (1 - finished));
      fade(parts.done![row]!, finished * (1 - end));
      for (let i = 0; i < perRow; i++) {
        const product = parts.product![row * perRow + i]!;
        const q = seg(from + 0.02 + i * 0.04, from + 0.08 + i * 0.04, t);
        move(product, `translateY(${percent((q - 1) * 101)})`);
        fade(product, q > 0 ? 1 - end : 0);
      }
    }
  }
};

const landings: Story = {
  seconds: 12,
  rest: 0.4,
  draw({ parts, t, words }) {
    const end = seg(0.95, 0.995, t);
    const typed = Math.round(words.newName.length * lin(0.06, 0.2, t));
    say(one(parts, 'typed'), end > 0.5 ? '' : words.newName.slice(0, typed));
    const blink = (t * 40) % 1 < 0.6 || (t > 0.06 && t < 0.2);
    fade(one(parts, 'caret'), t < 0.24 && blink ? 1 : 0);

    const named = seg(0.24, 0.29, t) * (1 - end);
    const photo = seg(0.44, 0.52, t) * (1 - end);
    const spoken = seg(0.66, 0.73, t) * (1 - end);
    fade(one(parts, 'oldName'), 1 - named);
    fade(one(parts, 'newName'), named);
    move(one(parts, 'oldName'), `translateY(${percent(-named * 70)})`);
    move(one(parts, 'newName'), `translateY(${percent((1 - named) * 70)})`);
    const mark = 42 * seg(0.23, 0.27, t) * (1 - seg(0.33, 0.4, t));
    parts.mark!.forEach(element => put(element, '--hive-mark', percent(mark)));
    put(one(parts, 'newPhoto'), 'clip-path', `circle(${percent(photo * 82)} at 50% 50%)`);
    const [before, after] = parts.layer!;
    fade(before!, 1 - seg(0, 0.6, spoken));
    fade(after!, seg(0.4, 1, spoken));
    move(before!, `translateY(${px(-spoken * 16)})`);
    move(after!, `translateY(${px((1 - spoken) * 16)})`);

    const active = [t < 0.3, t >= 0.38 && t < 0.56, t >= 0.6 && t < 0.8];
    parts.field!.forEach((field, i) => flag(field, 'is-on', active[i]!));
    const photoNow = t > 0.43 && end < 0.5 ? 1 : 0;
    parts.pick!.forEach((pick, i) => flag(pick, 'is-on', i === photoNow));
    const languageNow = t > 0.65 && end < 0.5 ? 1 : 0;
    parts.language!.forEach((language, i) => flag(language, 'is-on', i === languageNow));
  }
};

const files: Story = {
  seconds: 10,
  rest: 0.84,
  measure(parts, body) {
    const from = body.querySelector<HTMLElement>('[data-from]')!;
    return { ...NOWHERE, flights: [flight(from, one(parts, 'fly'), body)] };
  },
  draw({ parts, t, places }) {
    const end = seg(0.95, 0.995, t);
    const q = seg(0.07, 0.2, t);
    const [dx, dy, share] = places.flights[0]!;
    const fly = one(parts, 'fly');
    fade(fly, seg(0.05, 0.07, t) * (1 - end));
    move(
      fly,
      `translate(${px(dx * (1 - q))}, ${px(dy * (1 - q) - Math.sin(q * Math.PI) * 40)}) scale(${mix(share, 1, q).toFixed(3)})`
    );
    flag(fly, 'is-flying', q > 0 && q < 1);

    const state = (seg(0.24, 0.29, t) + seg(0.68, 0.73, t)) * (1 - end);
    const knob = one(parts, 'knob');
    move(knob, `translateX(${percent(state * 100)})`);
    flag(knob, 'is-done', state > 1.5);
    parts.state!.forEach((element, i) => flag(element, 'is-on', Math.round(state) === i));

    const result = one(parts, 'result');
    fade(result, seg(0.36, 0.4, t) * (1 - end));
    move(result, `translateY(${px((1 - seg(0.36, 0.42, t)) * 22)})`);
    const made = lin(0.4, 0.62, t);
    const bar = one(parts, 'resultBar');
    fill(bar, mix(made, ease(made), 0.5));
    fade(bar.parentElement!, 1 - seg(0.63, 0.66, t));
    const pop = spring(lin(0.64, 0.72, t));
    fade(one(parts, 'ok'), Math.min(1, pop * 1.5));
    move(one(parts, 'ok'), `scale(${pop.toFixed(3)})`);
  }
};

export const STORIES: Readonly<Record<ShowId, Story>> = {
  compress: lighter,
  cover,
  transcribe,
  landopt: lighter,
  landview,
  studio,
  launches,
  catalogs,
  landings,
  files
};
