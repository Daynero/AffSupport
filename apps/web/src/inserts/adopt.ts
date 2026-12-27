/**
 * The one draft per space that came before projects (`soty.studio.v1.<scope>` in this browser)
 * becomes the first project of the space. It is the owner's work, so:
 * - nothing is deleted: after the project is saved and read back, the old key is renamed to
 *   `soty.studio.v1.adopted.<scope>`, which nothing reads, and stays there;
 * - the project's id is made from the scope and the browser, so two tabs doing it at once, or a
 *   run that was cut short after saving, find the project there and only finish the renaming,
 *   and the draft of another computer is another project;
 * - a draft this version cannot read is left exactly where it is.
 */

import { INSERT_HOOK_MIN_MS } from '@video-compressor/shared';
import { studioDevice } from '../studio/device';
import type { MontageDoc, MontageHook } from '../studio/montage/types';
import type { ProjectStore } from '../studio/project/types';
import { openDraft, resultHistory, type DraftPlan, type StudioDraft } from './draft';
import { blankDoc } from './plan';
import { composeKey, PROJECT_TOOL, readyOf, type InsertsProjectData } from './project';

const KEY = 'soty.studio.v1.';

async function projectIdOf(scope: string): Promise<string> {
  const bytes = new TextEncoder().encode(scope + studioDevice());
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  const hex = Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('');
  return `draft-${hex.slice(0, 24)}`;
}

/** The hook of a plan nobody edited: as long as was asked, up to the first insert. */
function plannedHook({ setup }: StudioDraft, plan: DraftPlan): MontageHook | null {
  if (setup.hook.source === 'none' || !plan.hook) return null;
  const { clipKey, offsetMs } = plan.hook;
  const asked = setup.hook.durationSeconds * 1000;
  const first = Math.min(Infinity, ...plan.placements.map(item => item.startMs));
  const durationMs = Math.round(first < INSERT_HOOK_MIN_MS ? asked : Math.min(asked, first));
  return { clipKey, offsetMs, durationMs };
}

/** One variation of an old draft as a document: the plan, with the person's edits over it. */
function docOf(draft: StudioDraft, index: number): MontageDoc {
  const plan = draft.plans[index];
  const edit = draft.edits[index];
  const cut = edit?.cut;
  const base = blankDoc();
  const hook = cut ? cut.hook : plannedHook(draft, plan);
  return {
    ...base,
    placements: cut?.placements ?? plan.placements,
    hook: hook && { clipKey: hook.clipKey, durationMs: hook.durationMs, offsetMs: hook.offsetMs },
    hookText: hook ? draft.setup.hook.text : '',
    music: plan.music ? { clipKey: plan.music.clipKey, offsetMs: plan.music.offsetMs } : null,
    voiceVolume: cut?.voiceVolume ?? edit?.voiceVolume ?? base.voiceVolume,
    musicVolume: cut?.musicVolume ?? edit?.musicVolume ?? base.musicVolume,
    captions: edit?.captions ?? base.captions,
    captionLayout: edit?.captionLayout ?? base.captionLayout,
    tracks: edit?.tracks ?? base.tracks
  };
}

/** What an old draft is as a project's data. The video is heard again by the screen. */
export function dataOfDraft(draft: StudioDraft): InsertsProjectData {
  const docs = draft.plans.map((_, index) => docOf(draft, index));
  const variation = Number(draft.variation);
  return {
    version: 2,
    recipe: draft.setup,
    composed: composeKey(draft.setup),
    answer: null,
    voice: null,
    facts: [],
    docs,
    variation:
      Number.isInteger(variation) && variation >= 0 && variation < docs.length ? variation : 0,
    at: Date.now(),
    job: draft.job ?? null,
    results: resultHistory(draft)
  };
}

export async function adoptOldDraft(store: ProjectStore, scope: string): Promise<void> {
  let raw: string | null;
  try {
    raw = localStorage.getItem(KEY + scope);
  } catch {
    return;
  }
  if (raw === null) return;
  // The same reading the old screen did, so what it would not open is not made a project.
  const draft = openDraft(scope).initial;
  if (!draft) return;

  const id = await projectIdOf(scope);
  try {
    if (!(await store.open(id))) {
      const data = dataOfDraft(draft);
      const now = Date.now();
      const { state } = await store.save<InsertsProjectData>({
        id,
        tool: PROJECT_TOOL,
        name: (draft.setup.voice?.name ?? '').replace(/\.[A-Za-z0-9]{1,5}$/u, '').trim(),
        cover: draft.setup.voice?.id ?? null,
        variations: data.docs.length,
        durationMs: null,
        ready: readyOf(data.results),
        createdAt: now,
        revision: 0,
        data
      });
      if (state === 'failed') return;
    }
    // Saved, here or by another tab: read back before the old key is let go of.
    if (!(await store.open(id))) return;
  } catch {
    return;
  }
  try {
    localStorage.setItem('soty.studio.v1.adopted.' + scope, raw);
    localStorage.removeItem(KEY + scope);
  } catch {
    // Storage full: the draft stays where it is, and the project exists; the next run only renames.
  }
}
