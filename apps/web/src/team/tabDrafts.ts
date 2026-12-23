/**
 * Words the server has not taken yet, kept past a reload of this tab: the page reloads itself
 * for a new build, and what was typed must not depend on when. Gone with the tab.
 */
export function tabDrafts<T>(name: string): Map<string, T> {
  const store = `soty.tab-drafts.${name}.v1`;
  const drafts = new Map<string, T>(read<T>(store));
  const keep = () => {
    try {
      if (drafts.size) sessionStorage.setItem(store, JSON.stringify([...drafts]));
      else sessionStorage.removeItem(store);
    } catch {
      // Nowhere to keep them: they still live as long as the page does.
    }
  };
  const { set, delete: drop } = Map.prototype;
  drafts.set = (key, value) => {
    set.call(drafts, key, value);
    keep();
    return drafts;
  };
  drafts.delete = key => {
    const had = drop.call(drafts, key);
    if (had) keep();
    return had;
  };
  return drafts;
}

function read<T>(store: string): Array<[string, T]> {
  try {
    const found = JSON.parse(sessionStorage.getItem(store) ?? '[]') as unknown;
    return Array.isArray(found)
      ? found.filter((entry): entry is [string, T] => Array.isArray(entry))
      : [];
  } catch {
    return [];
  }
}
