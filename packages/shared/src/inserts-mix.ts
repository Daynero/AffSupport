/**
 * How much of a montage each folder takes, when the wish says how much.
 *
 * «50 % of the city» is a half of ALL the inserts, counted, and not of those the words left free:
 * the person sees twelve inserts and expects six. Which six is chosen here, and nothing else is:
 * the clips are picked where all the others are (`pickInsertClips`).
 *
 * An insert is asked for where it costs the talk least: first where the words are about that
 * folder anyway, then where they are about nothing the folders have, then where the folder on
 * screen only had something to do with them, and only at last where it showed the very thing.
 * Among places as good the inserts go evenly through the video.
 */

import { folderCovers } from './inserts.js';

/** What the wish wants of some folders, taken together. */
export interface InsertShare {
  folders: readonly string[];
  /** 0 to 1, of all the inserts; null for «more of it», which says no number. */
  share: number | null;
}

/** Whether a clip of this folder counts for the share. */
export const inShare = ({ folders }: Pick<InsertShare, 'folders'>, folder: string): boolean =>
  folders.some(name => folderCovers(name, folder));

// ---------------------------------------------------------------- the counts

/**
 * Whole counts for each share that add up to `total` exactly (largest remainder).
 *
 * This is why "70 / 30" over 10 inserts is 7 and 3, not "about" that.
 */
export function apportion(shares: readonly number[], total: number): number[] {
  const sum = shares.reduce((acc, share) => acc + Math.max(0, share), 0);
  if (total <= 0 || sum <= 0) return shares.map(() => 0);
  const exact = shares.map(share => (Math.max(0, share) / sum) * total);
  const counts = exact.map(Math.floor);
  let left = total - counts.reduce((acc, count) => acc + count, 0);
  const order = exact
    .map((value, index) => ({ index, remainder: value - Math.floor(value) }))
    .sort((a, b) => b.remainder - a.remainder || a.index - b.index);
  for (const { index } of order) {
    if (left <= 0) break;
    counts[index] += 1;
    left -= 1;
  }
  return counts;
}

/**
 * Spreads counts evenly over a sequence (smooth weighted round-robin), so 7×A and 3×B come
 * out as A B A A A B A A B A rather than seven A's in a row.
 */
export function interleave<T>(items: readonly { value: T; count: number }[]): T[] {
  const total = items.reduce((acc, item) => acc + item.count, 0);
  const remaining = items.map(item => item.count);
  const credit = items.map(() => 0);
  const out: T[] = [];
  for (let step = 0; step < total; step += 1) {
    let best = -1;
    for (let index = 0; index < items.length; index += 1) {
      if (remaining[index] <= 0) continue;
      credit[index] += items[index].count;
      if (best < 0 || credit[index] > credit[best]) best = index;
    }
    credit[best] -= total;
    remaining[best] -= 1;
    out.push(items[best].value);
  }
  return out;
}

/**
 * How many of `total` inserts each share asks for, to the nearest one; null for one that says no
 * number. What the shares leave is nobody's: «50 %» of seven is four, «40 %» of six is two. Shares
 * that make a whole fill it, and more than a whole is brought down to it.
 */
export function shareCounts(
  shares: readonly Pick<InsertShare, 'share'>[],
  total: number
): (number | null)[] {
  const said = shares.map(({ share }) => Math.min(1, Math.max(0, share ?? 0)));
  const sum = said.reduce((acc, share) => acc + share, 0);
  const nearest = said.map(share => Math.round(share * total));
  const fits = sum < 0.995 && nearest.reduce((acc, count) => acc + count, 0) <= total;
  const counts = fits ? nearest : apportion([...said, Math.max(0, 1 - sum)], total);
  return shares.map(({ share }, at) => (share === null ? null : counts[at]));
}

// ---------------------------------------------------------------- the places

/** A place in the video as the shares see it; they are given in the video's order. */
export interface MixSeat {
  /** The folders its clip is from, or is to come from. */
  folders: readonly string[];
  /** The person's own: it is counted, and stays. */
  own?: boolean;
  /** It was put here by a share before: «more» is not counted from it. */
  wished?: boolean;
  /** What the words under it are shown by; null where they name nothing the folders have. */
  said: {
    folders: readonly string[];
    /** `placed`: the wish says what is shown here, and no share takes it away. */
    kind: 'theme' | 'placed' | 'near' | 'fill';
  } | null;
  /** The words are of a phone, a site, an order or a price (`aboutTrade`). */
  trade?: boolean;
}

export interface MixRules {
  /** Whether these folders have a clip for the place. */
  fits(seat: number, share: InsertShare): boolean;
  /** How many inserts the folders have footage for, with nothing shown twice. */
  capacity(share: InsertShare): number;
  /** How many folders take turns: what «more» of one is counted against. */
  folders: number;
}

/** More of a folder is a quarter of the inserts over what the words alone would give it. */
const MORE = 1 / 4;
const NEVER = Infinity;
/** One step of worse words weighs more than any unevenness. */
const STEP = 1e6;

/** How far from the words a clip of these folders is on this place; `NEVER` when it may not be. */
function distance({ said, trade }: MixSeat, share: InsertShare): number {
  const first = said?.folders[0];
  const shows = first !== undefined && inShare(share, first);
  if (said && first && said.kind !== 'fill') {
    if (shows) return said.kind === 'near' ? 1 : 0;
    if (said.kind === 'placed') return NEVER;
    // The second folder the words are shown by is theirs too.
    if (said.folders.some(folder => inShare(share, folder))) return 1;
    return said.kind === 'near' ? 4 : 5;
  }
  return trade && share.folders.some(bodily) ? 3 : 2;
}

/** How much `spread` weighs at most: a tenth of a second. A video of hours has more places. */
const SEARCHED = 5e7;

/** What `spread` does, for very many places: the cheapest ones, those as cheap evenly. */
function tiered(cost: readonly number[], must: readonly boolean[], count: number): Set<number> {
  const taken = new Set(must.flatMap((held, at) => (held ? [at] : [])));
  const tiers = new Map<number, number[]>();
  cost.forEach((value, at) => {
    if (value === NEVER || taken.has(at)) return;
    const tier = Math.round(value / STEP);
    const places = tiers.get(tier);
    if (places) places.push(at);
    else tiers.set(tier, [at]);
  });
  for (const [, places] of [...tiers].sort(([a], [b]) => a - b)) {
    const left = Math.min(places.length, count - taken.size);
    for (let turn = 0; turn < left; turn += 1)
      taken.add(places[Math.floor(((turn + 0.5) * places.length) / left)]);
  }
  return taken;
}

/**
 * `count` places of all: the least `cost` in all, and among as little the most even. Those that
 * `must` be in it are. A shorter list when there are not so many places.
 */
function spread(cost: readonly number[], must: readonly boolean[], count: number): Set<number> {
  const open = cost.flatMap((value, at) => (value < NEVER ? [at] : []));
  const picks = Math.min(count, open.length);
  if (picks <= 0) return new Set();
  if (picks * open.length ** 2 > SEARCHED) return tiered(cost, must, picks);
  const total = cost.length;
  /** Whether a place that must be taken lies between these two. */
  const passed = cost.map(() => 0);
  must.forEach((held, at) => {
    passed[at] = (passed[at - 1] ?? 0) + (held ? 1 : 0);
  });
  const skips = (from: number, to: number) => passed[to - 1] - (from < 0 ? 0 : passed[from]) > 0;
  /** Half a step before the first place and after the last one are where the video ends. */
  const edge = (gap: number) => 2 * (gap + 0.5) ** 2;

  let best = open.map(at => (at > 0 && skips(-1, at) ? NEVER : cost[at] + edge(at)));
  const from: Int32Array[] = [];
  for (let pick = 1; pick < picks; pick += 1) {
    const back = new Int32Array(open.length).fill(-1);
    best = open.map((at, index) => {
      let least = NEVER;
      for (let before = index - 1; before >= pick - 1; before -= 1) {
        const last = open[before];
        if (at - last > 1 && skips(last, at)) break;
        const value = best[before] + (at - last) ** 2;
        if (value < least) {
          least = value;
          back[index] = before;
        }
      }
      return least + cost[at];
    });
    from.push(back);
  }
  let at = -1;
  let least = NEVER;
  open.forEach((place, index) => {
    if (place < total - 1 && passed[total - 1] - passed[place] > 0) return;
    const value = best[index] + edge(total - 1 - place);
    if (value < least) {
      least = value;
      at = index;
    }
  });
  const taken = new Set<number>();
  for (let pick = picks - 1; at >= 0; pick -= 1) {
    taken.add(open[at]);
    at = pick > 0 ? from[pick - 1][at] : -1;
  }
  return taken;
}

/**
 * Which share every place belongs to, by its number in `shares`; -1 for one that belongs to none.
 * A place that shows a folder of some share and is not given to it is over its number: another
 * folder is shown there.
 */
export function seatShares(
  seats: readonly MixSeat[],
  shares: readonly InsertShare[],
  { fits, capacity, folders }: MixRules
): number[] {
  const given = seats.map(() => -1);
  const total = seats.length;
  if (!total) return given;
  const counts = shareCounts(shares, total);
  const asked = counts.reduce<number>((sum, count) => sum + (count ?? 0), 0);
  let left = total - asked;
  const order = shares
    .map((_, at) => at)
    .sort((a, b) => {
      // «More» takes what the numbers leave.
      const later = (at: number) => (counts[at] === null ? 1 : 0);
      return later(a) - later(b) || a - b;
    });
  for (const at of order) {
    const share = shares[at];
    const has = seats.map(seat => seat.folders.some(folder => inShare(share, folder)));
    const mine = seats.map((seat, index) => seat.own === true && has[index]);
    const cost = seats.map((seat, index) => {
      if (mine[index]) return 0;
      if (seat.own || given[index] >= 0) return NEVER;
      const far = distance(seat, share);
      return far === NEVER || !fits(index, share) ? NEVER : far * STEP;
    });
    let want = counts[at];
    if (want === null) {
      const near = cost.filter(value => value <= STEP).length;
      const free = cost.filter(value => value > STEP && value < 4 * STEP).length;
      const natural = near + Math.round(free / Math.max(1, folders));
      const more = natural + Math.max(1, Math.round(total * MORE));
      want = Math.min(
        left,
        Math.max(more, has.filter((held, i) => held && !seats[i].wished).length)
      );
      left -= want;
    }
    const own = mine.filter(Boolean).length;
    const words = cost.filter((value, index) => value === 0 && !mine[index]).length;
    want = Math.min(want, own + Math.max(words, capacity(share)));
    // A place that shows it already stays rather than one as good: fewer clips change.
    const even = (total / Math.max(1, want)) ** 2;
    const taken = spread(
      cost.map((value, index) => (value < NEVER && !has[index] ? value + even : value)),
      mine,
      Math.max(own, want)
    );
    for (const index of taken) if (!seats[index].own) given[index] = at;
  }
  return given;
}

// ---------------------------------------------------------------- what does not go together

/**
 * What is said of a phone, a site, an app, an order or a price: the talk is over to business there. Stems
 * in the languages the videos are in; a word that is missed only leaves the place as any other.
 */
const TRADE =
  /(?:^|[^\p{L}])(?:телефон|подзвон|зателефон|дзвін|дзвон|звон|позвон|номер|сайт|посилан|ссылк|замов|зака[зж]|ціна|ціни|ціну|ціною|цена|цены|цену|ценой|грив|грн|рубл|долар|доллар|євро|евро|знижк|скидк|акці|акци|доставк|оплат|застосун|завантаж|прилож|скача|кнопк|натисн|нажм|phone|telefon|teléfono|telefono|call(?:\p{L}{0,3})(?!\p{L})|website|web|site|siparişi?|comand|zamów|pedido|pedir|encomend|order|bestell|price|preis|preț|pret(?!\p{L})|precio|preço|prezzo|fiyat|cena|cene|discount|indirim|reducere|rabat|descuento|desconto|sconto|delivery|app(?!\p{L})|download|button|click|tıkla|uygulama|kargo|livrare|dostaw|envío)|[€$₴₺₽£]/iu;

/** Whether these words are of a phone, a site, an app, an order or a price. */
export const aboutTrade = (text: string): boolean => TRADE.test(text);

/** A body, an illness or what is between two people: out of place beside a phone and a price. */
const BODILY =
  /(?:^|[^\p{L}])(?:[ае]далт|adult|18\+|nsfw|xxx|nude|секс|sex|[еэ]роти|eroti|порн|porn|інтим|интим|intim|гемор|h(?:a)?emorr|анус|анал(?:ьн|\P{L}|$)|простат|prostat|потенц|ерекц|эрекц|грибок|грибк|fung|псоріаз|псориаз|psoria|екзем|экзем|eczem|прищ(?!еп)|акне|acne|рана|рани|раны|wound|кров(?!ат|л)|blood|хвороб|болезн|disease|біль(?![шя])|боль(?!ш)|pain(?!t)|симптом|symptom|лікар|врач|doctor|медиц|medic|операц|хірург|хирург|surg|туалет|унітаз|унитаз|toilet|пронос|запор(?![іо])|тіло|тело|body|суглоб|сустав|joint|варикоз|varic|ніготь|нігт|ногот|ногт|папілом|папиллом|papill|бородавк|wart(?!o)|паразит|parasit|глист|worm)/iu;

/** Whether a folder shows what is bodily or medical, by its name. */
export const bodily = (folder: string): boolean => BODILY.test(folder);
