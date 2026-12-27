import type { LaunchNameBlock } from '@video-compressor/shared';

/** Text made only of what stands between words: a space, a dash, «_», «|», «/», a dot. */
const ONLY_SEPARATING = /^[\s\p{Pd}\p{Pc}|/\\.,:;·•]+$/u;
/** After this a value needs no separator: «[», «(», «#», or a separating character. */
const OPENS_TO_VALUE = /[\s\p{Pd}\p{Pc}\p{Ps}\p{Pi}|/\\.,:;·•#]$/u;
/** Before this a value needs no separator: «]», «)», «+», or a separating character. */
const CLOSES_VALUE = /^[\s\p{Pd}\p{Pc}\p{Pe}\p{Pf}|/\\.,:;·•+]/u;

const LIMIT = 100;

function separates<Field extends string>(block: LaunchNameBlock<Field> | undefined): boolean {
  return Boolean(
    block &&
    block.kind !== 'field' &&
    (block.kind === 'separator' || ONLY_SEPARATING.test(block.text))
  );
}

/** Two blocks side by side would run their words together. */
function runsTogether<Field extends string>(
  before: LaunchNameBlock<Field> | undefined,
  after: LaunchNameBlock<Field> | undefined
): boolean {
  if (!before || !after || separates(before) || separates(after)) return false;
  if (before.kind !== 'field' && OPENS_TO_VALUE.test(before.text)) return false;
  return !(after.kind !== 'field' && CLOSES_VALUE.test(after.text));
}

/** Two blocks written without anything between them, not even at the edge of a text («_v», « #»). */
function gluedTogether<Field extends string>(
  before: LaunchNameBlock<Field> | undefined,
  after: LaunchNameBlock<Field> | undefined
): boolean {
  if (!before || !after || separates(before) || separates(after)) return false;
  if (before.kind !== 'field' && ONLY_SEPARATING.test(before.text.slice(-1))) return false;
  return !(after.kind !== 'field' && ONLY_SEPARATING.test(after.text.slice(0, 1)));
}

/** The blocks with each run of separators as one: « - » typed as text is three of them. */
function unitsOf<Field extends string>(
  blocks: readonly LaunchNameBlock<Field>[]
): LaunchNameBlock<Field>[][] {
  const units: LaunchNameBlock<Field>[][] = [];
  for (const block of blocks) {
    const last = units.at(-1);
    if (last && separates(block) && separates(last[0])) last.push(block);
    else units.push([block]);
  }
  return units;
}

/**
 * Where one step left or right leads: over the separators beside the block, and over a whole
 * group of glued blocks («m45+»), so that passing one never takes it apart. A block of such a
 * group steps inside it first.
 */
export function launchNameStep<Field extends string>(
  blocks: readonly LaunchNameBlock<Field>[],
  from: number,
  direction: -1 | 1
): number {
  let to = from + direction;
  if (separates(blocks[from])) return to;
  const glued = (at: number) =>
    direction > 0
      ? gluedTogether(blocks[at], blocks[at + 1])
      : gluedTogether(blocks[at - 1], blocks[at]);
  if (glued(from)) return to;
  while (separates(blocks[to]) && blocks[to + direction]) to += direction;
  while (glued(to)) to += direction;
  return to;
}

/**
 * The template with one block put elsewhere, its words still apart (owner, 2026-12: the date
 * dragged to the front read «30.11.2026[g1] ProCaps $25  #1»).
 *
 * The block takes along the separator on the side it leaves towards, so one stays at the old
 * place and none is doubled there; at the new place that separator, the person's own «_» or «-»,
 * stands where two words would meet. A template with no separators has none added, and blocks
 * that were glued to each other stay glued. What the person put at the very start or end stays
 * there. A separator itself moves as it is.
 */
export function moveLaunchNameBlock<Field extends string>(
  blocks: readonly LaunchNameBlock<Field>[],
  from: number,
  to: number
): LaunchNameBlock<Field>[] {
  const block = blocks[from]!;
  const plain = [...blocks];
  plain.splice(from, 1);
  plain.splice(to, 0, block);
  if (from === to || separates(block)) return plain;

  const units = unitsOf(blocks);
  const at = (index: number | undefined) => (index === undefined ? undefined : units[index]?.[0]);
  const own = units.findIndex(unit => unit[0] === block);
  const rest = units.map((_, index) => index).filter(index => index !== own);
  // A place inside a run of separators is the side of it the block comes from.
  let place = 0;
  for (let passed = 0; place < rest.length; place += 1) {
    const size = units[rest[place]!]!.length;
    if (to > from ? passed + size > to : passed >= to) break;
    passed += size;
  }
  // The separators at the very start and end keep their place.
  const edge = (index: number) => index === 0 || index === units.length - 1;
  if (place === 0 && separates(at(rest[0])) && rest[0] === 0) place = 1;
  if (place === rest.length && separates(at(rest.at(-1))) && edge(rest.at(-1)!)) place -= 1;

  const left = own - 1;
  const right = own + 1;
  const spare = (index: number, beyond: number, other: number) =>
    separates(at(index)) &&
    !edge(index) &&
    // Both sides had one, or nothing is left for it to keep apart.
    (separates(at(other)) || !runsTogether(at(beyond), at(other)));
  const sides: [number, number, number][] = [
    [left, left - 1, right],
    [right, right + 1, left]
  ];
  if (to > from) sides.reverse();
  const taken = sides.find(side => spare(...side))?.[0];

  // Neighbours at the new place, past the separator that goes with the block.
  const next = rest.slice(place).find(index => index !== taken);
  const previous = rest
    .slice(0, place)
    .reverse()
    .find(index => index !== taken);

  /** The blocks written without a separator around the moved one, as one word. */
  const glued = new Set<number>();
  for (let index = left; gluedTogether(at(index), at(index + 1)); index -= 1) glued.add(index);
  for (let index = right; gluedTogether(at(index - 1), at(index)); index += 1) glued.add(index);
  const apart = (index: number | undefined, first: boolean) =>
    index !== undefined &&
    !glued.has(index) &&
    (first ? runsTogether(at(index), block) : runsTogether(block, at(index)));

  /** The person's own separator: the one taken, the one at the new place, or the nearest. */
  const nearest = units
    .map((_, index) => index)
    .filter(index => separates(at(index)))
    .sort((a, b) => Math.abs(a - own) - Math.abs(b - own))[0];
  const source = taken ?? [previous, next].find(index => separates(at(index))) ?? nearest;
  let reused = false;
  const separator = (): LaunchNameBlock<Field>[] => {
    if (source === undefined) return [];
    // The taken one keeps its identity, so it slides over instead of being drawn anew.
    if (source === taken && !reused) {
      reused = true;
      return units[source]!;
    }
    return units[source]!.map(part => ({ ...part }));
  };
  const piece = [
    ...(apart(previous, true) ? separator() : []),
    block,
    ...(apart(next, false) ? separator() : [])
  ];
  const result: LaunchNameBlock<Field>[] = [];
  for (const index of rest) {
    if (index === next) result.push(...piece);
    if (index !== taken) result.push(...units[index]!);
  }
  if (next === undefined) result.push(...piece);
  return result.length > LIMIT ? plain : result;
}
