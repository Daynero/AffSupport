/**
 * Whether this person still has keys saved in Soty, which is all that decides whether the page
 * that holds them has an entry anywhere. Only the answer is kept, never the keys.
 */

import { useEffect, useState } from 'react';

let known: { person: string; answer: Promise<boolean> } | null = null;

function hasSavedKeys(person: string): Promise<boolean> {
  if (known?.person === person) return known.answer;
  const answer = import('../api/two-factor')
    .then(module => module.twoFactorApi.listEntries())
    .then(entries => entries.length > 0);
  const asked = { person, answer };
  known = asked;
  // A failed question is asked again next time, not remembered as a "no".
  answer.catch(() => {
    if (known === asked) known = null;
  });
  return answer;
}

/** The page's own list is the truth; once it is empty the entry goes. */
export function forgetSavedKeysAnswer(): void {
  known = null;
}

/** False until the answer is in, and it is asked only when `ask` is true. */
export function useHasSavedKeys(person: string | undefined, ask: boolean): boolean {
  const [has, setHas] = useState(false);
  useEffect(() => {
    if (!person) setHas(false);
    if (!person || !ask) return;
    let current = true;
    void hasSavedKeys(person).then(
      answer => current && setHas(answer),
      () => undefined
    );
    return () => {
      current = false;
    };
  }, [person, ask]);
  return has;
}
