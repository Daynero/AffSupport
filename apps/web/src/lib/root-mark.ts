/**
 * A fact about the whole page that a stylesheet needs, said on `<html>` by the component that
 * owns it (087): `data-<name>`, for as long as one of them is mounted.
 *
 * It stands in for `body:has(.x)`. With `:has()` on the page itself the browser walks up to the
 * root for every node that comes or goes anywhere, and works out the style of the whole page
 * again — 20 ms, ten times a second, while a montage played. `tests/stylesheet-integrity.test.ts`
 * keeps such rules out.
 */

import { useLayoutEffect } from 'react';

type RootMark = 'publicHome' | 'environmentBar' | 'landingOpen' | 'landingTab';

const held = new Map<RootMark, number>();

export function useRootMark(mark: RootMark, on = true): void {
  useLayoutEffect(() => {
    if (!on) return;
    const { dataset } = document.documentElement;
    held.set(mark, (held.get(mark) ?? 0) + 1);
    dataset[mark] = '';
    return () => {
      const left = (held.get(mark) ?? 1) - 1;
      held.set(mark, left);
      if (left === 0) delete dataset[mark];
    };
  }, [mark, on]);
}
