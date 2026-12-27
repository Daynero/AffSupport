import { expect, it } from 'vitest';
import type { LaunchNameBlock } from '@video-compressor/shared';
import { literalBlocks } from '../apps/web/src/team/launches/LaunchNameTemplateText';
import { launchNameStep, moveLaunchNameBlock } from '../apps/web/src/team/launches/launchNameMove';

type Block = LaunchNameBlock<string>;
/** «a_b» → fields a, b around a separator; «'x'» is a text block. */
const parse = (value: string): Block[] =>
  [...value.matchAll(/'([^']*)'|([a-z])|([^a-z']+)/gu)].map(([, text, field, separator]) =>
    text !== undefined
      ? { kind: 'text', text }
      : field
        ? { kind: 'field', field }
        : { kind: 'separator', text: separator! }
  );
const spell = (blocks: readonly Block[]) =>
  blocks.map(block => (block.kind === 'field' ? block.field : block.text)).join('');
const at = (blocks: Block[], name: string) =>
  blocks.findIndex(block => (block.kind === 'field' ? block.field : block.text) === name);
const move = (value: string, name: string, to: number) => {
  const blocks = parse(value);
  return spell(moveLaunchNameBlock(blocks, at(blocks, name), to < 0 ? blocks.length - 1 : to));
};

it.each([
  // The report: the date in front of the bracket, and no double space before «#1».
  ["'['s - c']' o b d' #'n", 'd', 0, 'd [s - c] o b #n'],
  ["'['s - c']' o b d' #'n", 'd', -1, '[s - c] o b #n d'],
  // To the front and to the end, with the person's own separator.
  ['a_b_c', 'c', 0, 'c_a_b'],
  ['a_b_c', 'a', -1, 'b_c_a'],
  ['a-b-c', 'b', 0, 'b-a-c'],
  ['a - b - c', 'b', -1, 'a - c - b'],
  // Two kinds of separator: the one on the way goes along, the other stays.
  ['a_b - c', 'b', 0, 'b_a - c'],
  ['a_b - c', 'b', -1, 'a_c - b'],
  // Between two others.
  ['a b c d', 'd', 2, 'a d b c'],
  // Inside brackets the bracket needs nothing beside it.
  ["'['a - b']' c", 'b', 1, '[b - a] c'],
  ["'['a - b']' c", 'c', 1, '[c a - b]'],
  // Glued on purpose, and moved among the same blocks: still glued.
  ['abc', 'c', 0, 'cab'],
  ['ab_c', 'b', 0, 'ba_c'],
  // Taken out of a glued pair: apart where it lands, and the old place keeps its one.
  ['a_bc', 'b', 0, 'b_a_c'],
  ['ab_c', 'a', -1, 'b_c_a']
])('%s: moving %s to %i reads %s', (from, name, to, expected) => {
  expect(move(from, name, to)).toBe(expected);
});

it.each([
  // A separator typed as text is several blocks: « », «-», « ».
  ['a', 1, 'b - a - c'],
  ['b', -1, 'b - a - c'],
  ['c', 0, 'c - a - b']
] as const)('keeps a separator of several blocks whole: %s', (name, to, expected) => {
  const blocks = [
    { kind: 'field', field: 'a' } as const,
    ...literalBlocks<string>(' - '),
    { kind: 'field', field: 'b' } as const,
    ...literalBlocks<string>(' - '),
    { kind: 'field', field: 'c' } as const
  ];
  const from = at(blocks, name);
  const target = to === 0 ? 0 : launchNameStep(blocks, from, to);
  expect(spell(moveLaunchNameBlock(blocks, from, target))).toBe(expected);
});

it('steps past a glued group without taking it apart, there and back', () => {
  let blocks = parse("o b ga'+' d");
  const block = blocks[2]!;
  const read = (direction: 1 | -1) => {
    const from = blocks.indexOf(block);
    blocks = moveLaunchNameBlock(blocks, from, launchNameStep(blocks, from, direction));
    return spell(blocks);
  };
  expect([read(1), read(1), read(-1), read(-1), read(-1)]).toEqual([
    'o ga+ b d',
    'o ga+ d b',
    'o ga+ b d',
    'o b ga+ d',
    'b o ga+ d'
  ]);
});

it('leaves the separators at the very start and end where the person put them', () => {
  expect(move('_a_b_', 'a', 0)).toBe('_a_b_');
  expect(move('_a_b_', 'b', 0)).toBe('_b_a_');
  expect(move('_a_b_', 'a', -1)).toBe('_b_a_');
});

it('moves a separator as it is', () => {
  const blocks = parse('a_bc');
  expect(spell(moveLaunchNameBlock(blocks, 1, 2))).toBe('ab_c');
});

it('steps over the separator beside a block, and not past the ends', () => {
  const blocks = parse('a_b - c');
  expect(launchNameStep(blocks, 2, -1)).toBe(0);
  expect(launchNameStep(blocks, 2, 1)).toBe(4);
  expect(launchNameStep(blocks, 1, 1)).toBe(2);
  expect(launchNameStep(blocks, 0, -1)).toBe(-1);
});

it('keeps the moved block and its separator the same objects, and adds nothing past the limit', () => {
  const blocks = parse('a_b_c');
  const next = moveLaunchNameBlock(blocks, 4, 0);
  expect(next[0]).toBe(blocks[4]);
  expect(next[1]).toBe(blocks[3]);
  const full: Block[] = [
    ...parse('a_bc'),
    ...Array.from({ length: 96 }, (): Block => ({ kind: 'text', text: 'x' }))
  ];
  expect(moveLaunchNameBlock(full, 2, 0)).toHaveLength(100);
});

it('leaves exactly one separator between words wherever a block of a spaced template goes', () => {
  const value = 'a b_c - d';
  const blocks = parse(value);
  for (let from = 0; from < blocks.length; from += 2)
    for (let to = 0; to < blocks.length; to += 1) {
      const read = spell(moveLaunchNameBlock(blocks, from, to));
      expect(read, `${from}→${to}`).toMatch(/^[a-d]( |_| - )[a-d]( |_| - )[a-d]( |_| - )[a-d]$/u);
      expect([...read.replace(/[a-d]/gu, '|')].sort()).toEqual(
        [...value.replace(/[a-d]/gu, '|')].sort()
      );
    }
});
