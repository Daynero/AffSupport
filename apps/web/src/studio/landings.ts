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
 * A picture is taken while its landing is open — Soty draws pages of an open landing only — so
 * the editor closes a landing only once its picture is here, however fast the person left.
 */
const LIST_KEY = 'soty.studio.landings';
const PICTURES = 'soty-landing-pictures';
const address = (id: string) => `/landing-pictures/${encodeURIComponent(id)}`;
/** The editor's calls, fetched only once they are needed: the home does not wait for them. */
const api = () => import('../landing-editor/api');

export interface LandingCard extends LandingRecentProject {
  /** Null until this browser has seen the landing open. */
  picture: string | null;
}

function kept(): LandingRecentProject[] {
  try {
    const list = JSON.parse(localStorage.getItem(LIST_KEY) ?? '[]') as LandingRecentProject[];
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

function keep(list: readonly LandingRecentProject[]): void {
  try {
    localStorage.setItem(LIST_KEY, JSON.stringify(list));
  } catch {
    // The next visit asks Soty again.
  }
}

async function keptPicture(id: string): Promise<Blob | null> {
  try {
    const found = await (await caches.open(PICTURES)).match(address(id));
    return found ? await found.blob() : null;
  } catch {
    return null;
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
  await (await caches.open(PICTURES)).put(address(id), new Response(picture));
  for (const tell of watching) tell();
}

/** A landing was opened here: it goes to the front of the list, with a picture of its first page. */
export function noteLandingOpened(view: LandingProjectView): void {
  const entry = { id: view.id, name: view.name, openedAt: new Date().toISOString() };
  keep([entry, ...kept().filter(one => one.id !== view.id)]);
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
        found => {
          keep(found);
          if (live) setList(found);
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

  const urls = useRef(new Map<string, string>());
  useEffect(() => {
    const made = urls.current;
    return () => {
      for (const url of made.values()) URL.revokeObjectURL(url);
      made.clear();
    };
  }, []);

  const ids = list.map(one => one.id).join(',');
  useEffect(() => {
    let live = true;
    void (async () => {
      for (const id of ids.split(',').filter(Boolean)) {
        if (urls.current.has(id)) continue;
        const picture = await keptPicture(id);
        if (!live) return;
        // A picture already shown keeps its address: the card does not blink.
        if (picture && !urls.current.has(id)) urls.current.set(id, URL.createObjectURL(picture));
      }
      setPictures(new Map(urls.current));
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
