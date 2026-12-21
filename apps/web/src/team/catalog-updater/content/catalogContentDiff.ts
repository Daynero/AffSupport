/**
 * Where two versions of a link differ: what they share at the start and at the end, and the
 * pieces between. The window underlines those pieces — the mark is the underline and the strike,
 * so the difference does not rest on a colour alone.
 */
export interface CatalogContentDiff {
  head: string;
  was: string;
  now: string;
  tail: string;
}

export function diffLinks(before: string, after: string): CatalogContentDiff {
  let start = 0;
  const shortest = Math.min(before.length, after.length);
  while (start < shortest && before[start] === after[start]) start += 1;
  let end = 0;
  while (
    end < shortest - start &&
    before[before.length - 1 - end] === after[after.length - 1 - end]
  )
    end += 1;
  return {
    head: before.slice(0, start),
    was: before.slice(start, before.length - end),
    now: after.slice(start, after.length - end),
    tail: before.slice(before.length - end)
  };
}
