import type { HiveCap, HiveLang } from './caps';
import { destinationOf, isTool } from './destinations';
import { homeWords } from './home-words';
import type { ShowId, SpaceShowId } from './show/stories';

/**
 * The wall in words, for whoever reads the page with a screen reader or walks it with the
 * keyboard: the wall itself is a picture. The features and the shows they open come from the same
 * list as the cells. It is not seen, except for the link the keyboard stands on; and one link
 * leads to each show, so the way past the list is short.
 */
export function HiveList({
  caps,
  language,
  sections,
  onOpen
}: {
  caps: readonly HiveCap[];
  language: HiveLang;
  sections: readonly SpaceShowId[];
  onOpen: (to: ShowId) => void;
}) {
  const words = homeWords[language];
  const linked = new Set<ShowId>();
  const item = (cap: HiveCap) => {
    const to = destinationOf(cap.id, sections);
    if (!to || linked.has(to)) return cap[language];
    linked.add(to);
    return (
      <a
        href={isTool(to) ? '/#tools' : '/#space'}
        onClick={event => {
          if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
          event.preventDefault();
          onOpen(to);
        }}
      >
        {cap[language]}
      </a>
    );
  };
  return (
    <div className="hive-list">
      {[true, false].map(open => (
        <section key={String(open)}>
          <h2>{open ? words.listOpen : words.listSpace}</h2>
          <ul role="list">
            {caps
              .filter(cap => cap.open === open)
              .map(cap => (
                <li key={cap.id}>{item(cap)}</li>
              ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
