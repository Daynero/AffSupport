import type { LaunchNameBlock } from '@video-compressor/shared';

/** Text made only of what stands between words: a space, a dash, «_», «|», «/», a dot. */
const ONLY_SEPARATING = /^[\s\p{Pd}\p{Pc}|/\\.,:;·•]+$/u;
/** After this a value needs no separator: «[», «(», «#», or a separating character. */
const OPENS_TO_VALUE = /[\s\p{Pd}\p{Pc}|/\\.,:;·•\p{Ps}\p{Pi}#]$/u;
/** Before this a value needs no separator: «]», «)», «+», or a separating character. */
const CLOSES_VALUE = /^[\s\p{Pd}\p{Pc}|/\\.,:;·•\p{Pe}\p{Pf}+]/u;

const LIMIT = 100;

const textOf = (block: LaunchNameBlock<string>) => (block.kind === 'field' ? '' : block.text);

const separates = (block: LaunchNameBlock<string> | undefined): boolean =>
  Boolean(block && (block.kind === 'separator' || ONLY_SEPARATING.test(textOf(block))));

/**
 * Two blocks side by side would run their words together; `glued`: written without anything
 * between them, not even at the edge of a text («_v», « #»).
 */
function meet(
  before: LaunchNameBlock<string> | undefined,
  after: LaunchNameBlock<string> | undefined,
  glued?: boolean
): boolean {
  if (!before || !after || separates(before) || separates(after)) return false;
  const start = textOf(after);
  const end = textOf(before);
  return glued
    ? !ONLY_SEPARATING.test(end.slice(-1)) && !ONLY_SEPARATING.test(start.slice(0, 1))
    : !OPENS_TO_VALUE.test(end) && !CLOSES_VALUE.test(start);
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
  const glued = (at: number) => {
    const first = direction > 0 ? at : at - 1;
    return meet(blocks[first], blocks[first + 1], true);
  };
  if (separates(blocks[from]) || glued(from)) return to;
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

  // Each run of separators is one unit: « - » typed as text is three blocks.
  const units: LaunchNameBlock<Field>[][] = [];
  for (const item of blocks) {
    const run = units.at(-1);
    if (run && separates(item) && separates(run[0])) run.push(item);
    else units.push([item]);
  }
  const at = (index = -1) => units[index]?.[0];
  const between = (index?: number) => separates(at(index));
  const all = units.map((_, index) => index);
  const own = units.findIndex(unit => unit[0] === block);
  const rest = all.filter(index => index !== own);
  // A place inside a run of separators is the side of it the block comes from.
  let place = 0;
  for (let passed = 0; place < rest.length; place += 1) {
    const end = passed + units[rest[place]!]!.length;
    if (to > from ? end > to : passed >= to) break;
    passed = end;
  }
  // The separators at the very start and end keep their place.
  const outer = (index?: number) => between(index) && (index === 0 || index === units.length - 1);
  if (!place && own && outer(0)) place = 1;
  if (place === rest.length && outer(rest.at(-1))) place -= 1;

  // The separator to take: both sides had one, or nothing is left for it to keep apart.
  const toward = to > from ? 1 : -1;
  const side = [toward, -toward].find(
    step =>
      between(own + step) &&
      !outer(own + step) &&
      (between(own - step) || !meet(at(own + 2 * step), at(own - step)))
  );
  const taken = side && own + side;

  const stays = (index: number) => index !== taken;
  const before = rest.slice(0, place).filter(stays);
  const after = rest.slice(place).filter(stays);
  const previous = before.at(-1);
  const next = after[0];

  /** The blocks written without a separator around the moved one, as one word. */
  let first = own;
  let last = own;
  while (meet(at(first - 1), at(first), true)) first -= 1;
  while (meet(at(last), at(last + 1), true)) last += 1;
  const loose = (index = own) => index < first || index > last;

  /** The person's own separator: the one taken, the one at the new place, or the nearest. */
  const source =
    taken ??
    [previous, next].find(between) ??
    all.filter(between).sort((a, b) => Math.abs(a - own) - Math.abs(b - own))[0] ??
    -1;
  // The taken one keeps its identity, so it slides over instead of being drawn anew.
  let unused = taken;
  const separator = (needed: boolean) => {
    const unit = (needed && units[source]) || [];
    if (!needed || source !== unused) return unit.map(part => ({ ...part }));
    unused = undefined;
    return unit;
  };
  const blocksOf = (indices: number[]) => indices.flatMap(index => units[index]!);
  const result = [
    ...blocksOf(before),
    ...separator(loose(previous) && meet(at(previous), block)),
    block,
    ...separator(loose(next) && meet(block, at(next))),
    ...blocksOf(after)
  ];
  return result.length > LIMIT ? plain : result;
}
