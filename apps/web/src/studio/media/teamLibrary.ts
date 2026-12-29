/**
 * The media library of a montage whose clips lie in several spaces (100): the montage's own, and
 * those of the team that give it their inserts. Each space keeps a library of its own
 * (`library.ts`), with its own grant and addresses; this one only knows which file is whose.
 *
 * A file says so by its facts (`ClipFacts.space`), which a montage keeps: whatever has not been
 * remembered with a space of its own is the montage's.
 */

import { rememberSpaceBackend } from '../../api/space-storage';
import { readGivenFacts } from '../../api/team-inserts';
import type { SpaceMedia } from '../montage/types';
import { createSpaceMedia, type SpaceMediaDeps } from './library';

/** Of another space only what it gives can be asked: no folders, no rows, no snapshots. */
const givenDeps: Partial<SpaceMediaDeps> = {
  clipFacts: (space, ids, signal) => readGivenFacts(space, ids, signal),
  readMaterials: async () => [],
  materialOf: () => null
};

export function createTeamMedia(
  teamId: string,
  make: (space: string, deps?: Partial<SpaceMediaDeps>) => SpaceMedia = createSpaceMedia
): SpaceMedia {
  const own = make(teamId);
  const others = new Map<string, SpaceMedia>();
  const homes = new Map<string, string>();
  const subscribed = new Set<{ listener: () => void; stops: (() => void)[] }>();
  let disposed = false;

  const all = () => [own, ...others.values()];
  const libraryOf = (space: string): SpaceMedia => {
    const known = others.get(space);
    if (known) return known;
    // The list of one's own spaces does not name it, and an unnamed space is taken for a Drive one:
    // its files would be asked for the wrong way, here and in the render.
    rememberSpaceBackend(space, 'r2');
    const library = make(space, givenDeps);
    others.set(space, library);
    for (const { listener, stops } of subscribed) stops.push(library.subscribe(listener));
    return library;
  };
  const of = (key: string): SpaceMedia => {
    const home = homes.get(key);
    return home ? libraryOf(home) : own;
  };
  /** What concerns each library, by the file it is about. */
  const shared = <Item>(items: readonly Item[], keyOf: (item: Item) => string) => {
    const parts = new Map<SpaceMedia, Item[]>();
    for (const item of items) {
      const library = of(keyOf(item));
      const part = parts.get(library);
      if (part) part.push(item);
      else parts.set(library, [item]);
    }
    return parts;
  };

  return {
    facts: key => of(key).facts(key),
    url: key => of(key).url(key),
    tile: key => of(key).tile(key),
    sprite: key => of(key).sprite(key),
    peaks: key => of(key).peaks(key),
    hold(files) {
      if (disposed) return;
      const parts = shared(files, file => file.key);
      // Told of nothing, a library lets go of what it held for the last montage.
      for (const library of all()) library.hold(parts.get(library) ?? []);
    },
    renew: () => Promise.all(all().map(library => library.renew())).then(() => undefined),
    subscribe(listener) {
      const entry = { listener, stops: all().map(library => library.subscribe(listener)) };
      subscribed.add(entry);
      return () => {
        subscribed.delete(entry);
        for (const stop of entry.stops.splice(0)) stop();
      };
    },
    remember(facts) {
      if (disposed) return;
      for (const { key, space } of facts)
        if (space && space !== teamId) homes.set(key, space);
        else if (space === teamId) homes.delete(key);
      for (const [library, part] of shared(facts, fact => fact.key)) library.remember(part);
    },
    async refresh(keys, signal) {
      await Promise.all(
        [...shared(keys, key => key)].map(([library, part]) => library.refresh(part, signal))
      );
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const library of all()) library.dispose();
      subscribed.clear();
    }
  };
}
