import { useState } from 'react';

function stored(tool: string): boolean | null {
  try {
    const choice = localStorage.getItem(`wishly.${tool}.settings-open.v2`);
    if (choice) return choice === 'open';
    // v1 wrote «open» by itself on every visit, so only its «closed» was ever somebody's choice.
    return localStorage.getItem(`wishly.${tool}.settings-open.v1`) === 'closed' ? false : null;
  } catch {
    return null;
  }
}

/**
 * Whether a tool's settings are unfolded.
 *
 * Until the person folds or unfolds them they follow the page: open while there is
 * nothing else on it, folded to their summary once files are. A choice is remembered.
 */
export function useSettingsOpen(tool: string, empty: boolean): [boolean, () => void] {
  const [chosen, setChosen] = useState(() => stored(tool));
  const open = chosen ?? empty;
  const toggle = () => {
    setChosen(!open);
    try {
      localStorage.setItem(`wishly.${tool}.settings-open.v2`, open ? 'closed' : 'open');
    } catch {
      // Private windows: the choice lasts for the page's life.
    }
  };
  return [open, toggle];
}
