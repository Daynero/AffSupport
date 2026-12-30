import { useEffect, useMemo, useRef, useState } from 'react';
import {
  LANDING_EDITOR_CAPABILITY,
  type LandingProjectView,
  type LandingRecentProject
} from '@video-compressor/shared';
import { useAgent } from '../AgentContext';

/**
 * The last landings, as the Studio's home shows them. They are this computer's (Soty keeps
 * them), so the browser keeps the list it was last told and a picture of each: the home draws
 * them at once, with Soty or without, and nothing jumps when Soty answers.
 *
 * A Soty that says when a landing was saved draws the card's picture itself: the home asks it for
 * the missing and the outdated ones, one at a time. An older one draws pages of an open landing
 * only, so the picture is taken then, and the editor closes the landing once it is here.
 */
const LIST_KEY = 'soty.studio.landings';
const PICTURES = 'soty-landing-pictures';
const SAVED_AT = 'x-saved-at';
const address = (id: string) => `/landing-pictures/${encodeURIComponent(id)}`;
/** The editor's calls, fetched only once they are needed: the home does not wait for them. */
const api = () => import('../landing-editor/api');

interface KeptLanding extends LandingRecentProject {
  /** Soty does not say when a landing was made: the earliest moment this browser knows of it. */
  since?: number;
}

export interface LandingCard extends KeptLanding {
  /** Null until this browser has seen the landing open. */
  picture: string | null;
}

function kept(): KeptLanding[] {
  try {
    const list = JSON.parse(localStorage.getItem(LIST_KEY) ?? '[]') as KeptLanding[];
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

/** Soty's list with what this browser remembers of each landing's beginning. */
function dated(list: readonly LandingRecentProject[]): KeptLanding[] {
  const before = new Map(kept().map(one => [one.id, one.since]));
  return list.map(one => {
    const moments = [before.get(one.id), one.savedAt, Date.parse(one.openedAt)];
    const since = Math.min(...moments.filter((at): at is number => Number.isFinite(at)));
    return Number.isFinite(since) ? { ...one, since } : one;
  });
}

function keep(list: readonly KeptLanding[]): void {
  try {
    localStorage.setItem(LIST_KEY, JSON.stringify(list));
  } catch {
    // The next visit asks Soty again.
  }
}

/** The kept picture, with the save it shows where Soty said one. */
async function keptPicture(id: string): Promise<{ picture: Blob; savedAt: string | null } | null> {
  try {
    const found = await (await caches.open(PICTURES)).match(address(id));
    if (!found) return null;
    return { picture: await found.blob(), savedAt: found.headers.get(SAVED_AT) };
  } catch {
    return null;
  }
}

async function keepPicture(id: string, picture: Blob, savedAt?: number): Promise<void> {
  const headers: Record<string, string> = savedAt ? { [SAVED_AT]: String(savedAt) } : {};
  await (await caches.open(PICTURES)).put(address(id), new Response(picture, { headers }));
}

/** Soty may be busy, or fail once: a picture that did not come is asked for again, ever later. */
const AGAIN_MS = 15_000;
const LATEST_MS = 10 * 60_000;
/** Saves already asked about, and when they may be asked about again. */
const asked = new Map<string, { times: number; again: number }>();

/** The missing and outdated pictures of the list, one after another, while the home is here. */
async function drawCards(
  list: readonly LandingRecentProject[],
  stillHere: () => boolean,
  drawn: () => void
): Promise<void> {
  if (typeof caches === 'undefined') return;
  for (;;) {
    let next = Infinity;
    for (const { id, savedAt } of list) {
      if (!savedAt || (await keptPicture(id))?.savedAt === String(savedAt)) continue;
      if (!stillHere()) return;
      const save = `${id}:${savedAt}`;
      const before = asked.get(save);
      if (!before || before.again <= Date.now()) {
        const picture = await (await api()).readCardPicture(id);
        const times = (before?.times ?? 0) + 1;
        const wait = Math.min(LATEST_MS, AGAIN_MS * 2 ** (times - 1));
        asked.set(save, { times, again: Date.now() + wait });
        const kept =
          picture !== null &&
          (await keepPicture(id, picture, savedAt).then(
            () => true,
            () => false
          ));
        if (kept) {
          drawn();
          continue;
        }
      }
      next = Math.min(next, asked.get(save)!.again);
    }
    if (next === Infinity || !stillHere()) return;
    await new Promise(resolve => window.setTimeout(resolve, Math.max(0, next - Date.now())));
    if (!stillHere()) return;
  }
}

/** Pictures on their way, by landing. */
const taking = new Map<string, Promise<void>>();
/** Homes on screen: a picture may arrive after the one who left is already there. */
const watching = new Set<() => void>();

/** The picture of this landing still on its way, if one is. */
export const pictureOnItsWay = (id: string): Promise<void> | undefined => taking.get(id);

async function takePicture(id: string, page: string): Promise<void> {
  if (await keptPicture(id)) return;
  const picture = await (await api()).readThumbnail(id, page);
  if (!picture) return;
  await keepPicture(id, picture);
  for (const tell of watching) tell();
}

/** A landing was opened here: it goes to the front of the list, with a picture of its first page. */
export function noteLandingOpened(view: LandingProjectView): void {
  // The rest of what was known of it stays: to open a landing is not to change it.
  const before = kept().find(one => one.id === view.id);
  const entry = { ...before, id: view.id, name: view.name, openedAt: new Date().toISOString() };
  keep(dated([entry, ...kept().filter(one => one.id !== view.id)]));
  // Soty draws the cards itself: the home asks it, open landing or not.
  if (kept().some(one => one.savedAt)) return;
  const page = view.pages[0];
  if (!page || typeof caches === 'undefined') return;
  // Without a picture the card shows its sign instead.
  const work: Promise<void> = takePicture(view.id, page.path)
    .catch(() => {})
    .then(() => {
      if (taking.get(view.id) === work) taking.delete(view.id);
    });
  taking.set(view.id, work);
}

/** The list for the home: what was kept, then what Soty says. A failure says nothing. */
export function useRecentLandings(): readonly LandingCard[] {
  const { connection, capabilities } = useAgent();
  const ready = connection === 'connected' && capabilities.includes(LANDING_EDITOR_CAPABILITY);
  const [list, setList] = useState(kept);
  const [pictures, setPictures] = useState<ReadonlyMap<string, string>>(new Map());

  useEffect(() => {
    if (!ready) return;
    let live = true;
    api()
      .then(calls => calls.recentProjects())
      .then(
        answer => {
          const found = dated(answer);
          keep(found);
          if (!live) return;
          setList(found);
          void drawCards(
            found,
            () => live,
            () => {
              for (const tell of watching) tell();
            }
          ).catch(() => {});
        },
        () => {}
      );
    return () => {
      live = false;
    };
  }, [ready]);

  // Told when a picture arrives, to look again.
  const [arrived, setArrived] = useState(0);
  useEffect(() => {
    const tell = () => setArrived(count => count + 1);
    watching.add(tell);
    return () => void watching.delete(tell);
  }, []);

  const urls = useRef(new Map<string, { url: string; savedAt: string | null }>());
  useEffect(() => {
    const made = urls.current;
    return () => {
      for (const { url } of made.values()) URL.revokeObjectURL(url);
      made.clear();
    };
  }, []);

  const ids = list.map(one => one.id).join(',');
  useEffect(() => {
    let live = true;
    void (async () => {
      for (const id of ids.split(',').filter(Boolean)) {
        const found = await keptPicture(id);
        if (!live) return;
        const shown = urls.current.get(id);
        // A picture already shown keeps its address: the card does not blink.
        if (!found || (shown && shown.savedAt === found.savedAt)) continue;
        if (shown) URL.revokeObjectURL(shown.url);
        urls.current.set(id, {
          url: URL.createObjectURL(found.picture),
          savedAt: found.savedAt
        });
      }
      setPictures(new Map([...urls.current].map(([id, { url }]) => [id, url])));
    })();
    return () => {
      live = false;
    };
  }, [ids, arrived]);

  return useMemo(
    () => list.map(one => ({ ...one, picture: pictures.get(one.id) ?? null })),
    [list, pictures]
  );
}
