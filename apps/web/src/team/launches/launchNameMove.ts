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

/** Where one step left or right leads: over the separator beside the block, not into it. */
export function launchNameStep<Field extends string>(
  blocks: readonly LaunchNameBlock<Field>[],
  from: number,
  direction: -1 | 1
): number {
  let to = from + direction;
  if (!separates(blocks[from]))
    while (separates(blocks[to]) && blocks[to + direction]) to += direction;
  return to;
}

/**
 * The template with one block put elsewhere, its words still apart (owner, 2026-12: the date
 * dragged to the front read «30.11.2026[g1] ProCaps $25  #1»).
 *
 * The block takes along the separator on the side it leaves towards, so one stays at the old
 * place and none is doubled there; at the new place that separator, the person's own «_» or «-»,
 * stands where two words would meet. A template with no separators has none added, and blocks
 * that were glued to each other stay glued. A separator itself moves as it is.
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

  const left = from - 1;
  const right = from + 1;
  const spare = (at: number, beyond: number, other: number) =>
    separates(blocks[at]) &&
    // Both sides had one, or nothing is left for it to keep apart.
    (separates(blocks[other]) || !runsTogether(blocks[beyond], blocks[other]));
  const sides: [number, number, number][] = [
    [left, left - 1, right],
    [right, right + 1, left]
  ];
  if (to > from) sides.reverse();
  const taken = sides.find(side => spare(...side))?.[0];

  // Neighbours at the new place, past the separator that goes with the block.
  const rest = blocks.map((_, index) => index).filter(index => index !== from);
  const next = rest.slice(to).find(index => index !== taken);
  const previous = rest
    .slice(0, to)
    .reverse()
    .find(index => index !== taken);

  /** The blocks written without a separator around the moved one, as one word. */
  const glued = new Set<number>();
  for (let at = left; gluedTogether(blocks[at], blocks[at + 1]); at -= 1) glued.add(at);
  for (let at = right; gluedTogether(blocks[at - 1], blocks[at]); at += 1) glued.add(at);
  const apart = (index: number | undefined, first: boolean) =>
    index !== undefined &&
    !glued.has(index) &&
    (first ? runsTogether(blocks[index], block) : runsTogether(block, blocks[index]));

  /** The person's own separator: the one taken, the one at the new place, or the nearest. */
  const nearest = blocks
    .map((_, index) => index)
    .filter(index => separates(blocks[index]))
    .sort((a, b) => Math.abs(a - from) - Math.abs(b - from))[0];
  const own =
    taken ?? [previous, next].find(index => index !== undefined && separates(blocks[index]));
  const source = own ?? nearest;
  let reused = false;
  const separator = (): LaunchNameBlock<Field>[] => {
    if (source === undefined) return [];
    // The taken one keeps its identity, so it slides over instead of being drawn anew.
    if (source === taken && !reused) {
      reused = true;
      return [blocks[source]!];
    }
    return [{ ...blocks[source]! }];
  };
  const piece = [
    ...(apart(previous, true) ? separator() : []),
    block,
    ...(apart(next, false) ? separator() : [])
  ];
  const result: LaunchNameBlock<Field>[] = [];
  for (const index of rest) {
    if (index === next) result.push(...piece);
    if (index !== taken) result.push(blocks[index]!);
  }
  if (next === undefined) result.push(...piece);
  return result.length > LIMIT ? plain : result;
}
