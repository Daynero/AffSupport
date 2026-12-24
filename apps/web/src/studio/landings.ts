import { useEffect, useMemo, useState } from 'react';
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
 * A picture is taken while its landing is open — Soty draws pages of an open landing only.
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

/** A landing was opened here: it goes to the front of the list, with a picture of its first page. */
export async function noteLandingOpened(view: LandingProjectView): Promise<void> {
  const entry = { id: view.id, name: view.name, openedAt: new Date().toISOString() };
  keep([entry, ...kept().filter(one => one.id !== view.id)]);
  const page = view.pages[0];
  if (!page || typeof caches === 'undefined' || (await keptPicture(view.id))) return;
  const picture = await (await api()).readThumbnail(view.id, page.path);
  if (!picture) return;
  try {
    await (await caches.open(PICTURES)).put(address(view.id), new Response(picture));
  } catch {
    // The card shows its sign instead.
  }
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

  const ids = list.map(one => one.id).join(',');
  useEffect(() => {
    let live = true;
    const made: string[] = [];
    void (async () => {
      const next = new Map<string, string>();
      for (const id of ids.split(',').filter(Boolean)) {
        const picture = await keptPicture(id);
        if (!live) return;
        if (!picture) continue;
        const url = URL.createObjectURL(picture);
        made.push(url);
        next.set(id, url);
      }
      setPictures(next);
    })();
    return () => {
      live = false;
      for (const url of made) URL.revokeObjectURL(url);
    };
  }, [ids]);

  return useMemo(
    () => list.map(one => ({ ...one, picture: pictures.get(one.id) ?? null })),
    [list, pictures]
  );
}
