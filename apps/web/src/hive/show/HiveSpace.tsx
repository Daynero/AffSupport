import { useImperativeHandle, useLayoutEffect, useRef, type Ref } from 'react';
import { useCalm } from '../../start/stage-clock';
import '../../styles/hive-show.lazy.css';
import { glowOf, ShowPanel, useShowWords } from './kit';
import { createSpace, type Space, type SpaceHandle } from './space';
import { SPACE_VIEWS } from './SpaceShows';
import type { SpaceShowId } from './stories';

const nothing = () => {};

/**
 * What a space adds: one full-width section after another, each with its own live show. Like the
 * stage above, React draws a section once and `createSpace` moves it.
 */
export function HiveSpace({
  sections,
  id = 'space',
  still = false,
  onWake = nothing,
  ref
}: {
  sections: readonly SpaceShowId[];
  id?: string;
  /** The page without its wall: a section is then fetched only when it is nearly on screen. */
  still?: boolean;
  /** Called when something started that needs frames, so a sleeping loop can start again. */
  onWake?: () => void;
  ref?: Ref<SpaceHandle>;
}) {
  const words = useShowWords();
  const calm = useCalm();
  const block = useRef<HTMLElement>(null);
  const space = useRef<Space | null>(null);
  const latest = useRef({ words, onWake, still });
  const list = sections.join();

  useLayoutEffect(() => {
    latest.current = { words, onWake, still };
  });

  useLayoutEffect(() => {
    const made = createSpace(block.current!, {
      calm,
      // Read once: a wall that fails later must not start the sections over.
      still: latest.current.still,
      words: () => latest.current.words,
      onWake: () => latest.current.onWake()
    });
    space.current = made;
    return () => {
      space.current = null;
      made.destroy();
    };
  }, [calm, list]);

  // Other words have other widths, and the letters being typed change with them.
  useLayoutEffect(() => space.current?.size(), [words]);

  useImperativeHandle(
    ref,
    () => ({
      get element() {
        return block.current;
      },
      get busy() {
        return space.current?.busy ?? false;
      },
      article: section =>
        block.current?.querySelector<HTMLElement>(`[data-section="${section}"]`) ?? null,
      scroll: () => space.current?.scroll(),
      frame: seconds => space.current?.frame(seconds),
      size: () => space.current?.size(),
      seek: (section, t) => space.current?.seek(section, t)
    }),
    []
  );

  return (
    <section ref={block} id={id} className="hive-show hs-space">
      <div className="hs-wrap">
        <h2>{words.spaceHead}</h2>
        {sections.map(section => {
          const { View, seed, name, line, alt } = SPACE_VIEWS[section];
          return (
            <article
              key={section}
              id={`${id}-${section}`}
              data-section={section}
              tabIndex={-1}
              className="hs-section"
              style={glowOf(section)}
            >
              <div className="hs-head">
                <h3>{words[name]}</h3>
                <p>{words[line]}</p>
              </div>
              <div className="hs-panelbox">
                <ShowPanel id={section} seed={seed} alt={words[alt]}>
                  <View words={words} calm={calm} />
                </ShowPanel>
              </div>
            </article>
          );
        })}
      </div>
    </section>
  );
}

/** A chunk of its own (`livePart`), which is asked for again by its default export. */
export default HiveSpace;
