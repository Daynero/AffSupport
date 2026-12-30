/**
 * What costs nothing, laid on the montage that is on screen: the rhythm and the motion of the
 * inserts, the hook (its length, its line, its clip) and the music. Changing these never asks
 * for a new montage; each one is a step to undo in every variation.
 *
 * Two events set it off, and nothing else does (no effect compares the recipe with the montage,
 * so a change cannot be applied twice, and opening a montage someone worked on cannot change it):
 * - the person changed the recipe (`recipeEdited`): what needs nothing more is applied now, and
 *   what needs files that are not read yet is asked for;
 * - reading learned something (`known`): what was asked for and is here now is laid on, once.
 *
 * A montage nothing was laid on yet starts from the last recipe of the space, which may name a
 * hook and music already: they are asked for from the start, so the timeline says what the
 * recipe says.
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import {
  insertHookPool,
  pickOpenings,
  blurredLike,
  withBlurSaid,
  type FoundInserts,
  type InsertClip,
  type InsertsAnswer,
  type InsertWord
} from '@video-compressor/shared';
import { readBlurWish, wishedHookBlur, type BlurRule } from './blur-wish';
import {
  hiddenHookOf,
  insertClipOf,
  laidAround,
  withHook,
  withHookLength,
  withOthers,
  withZoom,
  type MontageContext
} from '../studio/montage/document';
import type { MontageHandle } from '../studio/montage/useMontage';
import type { ClipFacts, MontageDoc } from '../studio/montage/types';
import { studioAttempt } from '../studio/diagnostics';
import type { InsertsSetup } from './job';
import { readWish, wishFolders } from './mix-wish';
import { insertsOf, ownIn, resharedInserts, wishBlurOf } from './plan';
import { filledDocs, NO_ANSWER, reinsertPlaces } from './reinsert/fill';

/** What the project's `composed` says when the inserts were laid on the found places for nothing. */
export const FILLED = 'reinsert:filled';

/** A pool that was read, and the folder it came from. */
interface Pool {
  folderId: string | null;
  clips: readonly ClipFacts[];
}

/** What reading knows, kept current by `useReading`. */
export interface FreeContext {
  /** The video's length; the montage's. */
  totalMs: number;
  /** Null until the video was listened to. */
  words: readonly InsertWord[] | null;
  facts(key: string): ClipFacts | null;
  clips: readonly ClipFacts[];
  /** The same clips in the folders they were read from: a fill without words has no use of themes. */
  read: readonly ClipFacts[];
  /**
   * The folders the clips were read from, the team's among them: the words of the wish name
   * folders by them. The recipe itself holds only the person's own when the team's are taken.
   */
  folders: InsertsSetup['folders'];
  /** The themes of the clips are still being read: what the answer names cannot be found yet. */
  unsettled?: boolean;
  hooks: Pool;
  music: Pool;
}

export interface FreeChanges {
  /** The person changed the recipe from `before` to `after`. */
  recipeEdited(before: InsertsSetup, after: InsertsSetup): void;
  /** What is known of the video and the pools now; null until the video's length is known. */
  known(context: FreeContext | null): void;
  /** The old inserts of the video were found (replace-inserts mode). */
  found(found: FoundInserts): void;
  /**
   * The shares of the wish, asked for by hand where the montage is not as they say. False when
   * nothing came of it: all that could go is the person's own.
   */
  reshare(setup: InsertsSetup): boolean;
}

export interface FreeChangesOptions {
  montage: Pick<MontageHandle, 'editAll' | 'settleAll' | 'snapshot' | 'replace'>;
  /** The key the clip journal («do not repeat») is kept under. */
  scope: string;
  /** What was paid for, and when: another rhythm is laid from it. Null: nothing was yet. */
  composition: { answer: InsertsAnswer; at: number } | null;
  /** When the clips that lie there were laid with nothing asked. */
  filledAt?: number;
  /** The recipe of a montage nothing was laid on yet; null for any other. Read once. */
  untouched: InsertsSetup | null;
  flow?: string;
  /**
   * Replace-inserts mode: the old inserts are the places, and the first thing laid on them costs
   * nothing. `found` and `fillable` are read once; `setup` is the recipe as it is now.
   */
  replacing?: {
    found: FoundInserts | null;
    /** Nothing was ever laid on this montage: the fill is still to be made. */
    fillable: boolean;
    setup: InsertsSetup;
    /** The fill was made: the project keeps the documents and says so. */
    onFilled(docs: MontageDoc[], at: number): void;
  };
}

/** A line being typed, or a number being stepped, is one step once it has been still this long. */
export const TYPING_SETTLE_MS = 600;

const gapOf = (setup: InsertsSetup) => Math.round(setup.timing.leadInSeconds * 1000);
const hookFolderOf = ({ hook }: InsertsSetup) => (hook.source === 'folder' ? hook.folder : null);

/** What the montage was before the wish began to change. */
interface WishBefore {
  wish: string;
  docs: readonly MontageDoc[];
  /** What the words have made of it so far. */
  laid: readonly MontageDoc[];
}

/**
 * A document after the wish says something else of blur. Only what the words now say differently
 * is changed; whatever they leave as it was stays as the person has it. A blur the person set by
 * hand is not the words' own: they may make it stronger, and never uncover what it hides. A clip
 * that came while the words were typed is read by itself: what lay in its place says nothing of it.
 */
function rewished(
  doc: MontageDoc,
  was: MontageDoc,
  before: readonly BlurRule[],
  setup: InsertsSetup,
  context: FreeContext | null
): MontageDoc {
  const wish = readBlurWish(setup.wish);
  const { rules } = wish;
  const length = context?.totalMs ?? Math.max(0, ...doc.placements.map(item => item.endMs));
  const folderOf = (key: string) =>
    (context?.clips.find(clip => clip.key === key) ?? context?.facts(key))?.folder;
  const blursOf = (read: { rules: readonly BlurRule[] }) =>
    wishBlurOf(setup, length, folderOf, read)?.(doc.placements) ?? [];
  const said = blursOf({ rules: before });
  const says = blursOf(wish);
  const placements = doc.placements.map((item, at) => {
    const old = was.placements.find(
      entry => entry.slotIndex === item.slotIndex && entry.clipKey === item.clipKey
    );
    if (said[at] !== says[at]) return withBlurSaid(item, says[at], old ?? item);
    return old ? blurredLike(item, old) : item;
  });
  let { hook } = doc;
  if (hook) {
    const hookSaid = wishedHookBlur(before, hook.durationMs);
    const hookSays = wishedHookBlur(rules, hook.durationMs);
    const old = was.hook?.clipKey === hook.clipKey && was.hook;
    if (hookSaid !== hookSays) hook = withBlurSaid(hook, hookSays, old || hook);
    else if (old) hook = blurredLike(hook, old);
  }
  const same = hook === doc.hook && placements.every((item, at) => item === doc.placements[at]);
  return same ? doc : { ...doc, hook, placements };
}

export function useFreeChanges(options: FreeChangesOptions): FreeChanges {
  const kept = useRef(options);
  kept.current = options;
  const [start] = useState(options.untouched);
  const [first] = useState(() => ({
    found: options.replacing?.found ?? null,
    pending: options.replacing?.fillable ?? false
  }));

  // A change that goes on (letters, steps of a number) is live until it has been still.
  const still = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(still.current), []);

  return useMemo<FreeChanges>(() => {
    let context: FreeContext | null = null;
    /** The recipe as the person left it: what arrives late is laid as it says now. */
    let recipe = start;
    /** What is asked for and not laid on yet: the folders of the hook and the music, the rhythm. */
    const asked = {
      hooks: (start && hookFolderOf(start)?.id) ?? null,
      music: start?.music?.id ?? null,
      rhythm: false,
      shares: false
    };
    let going: 'line' | 'rhythm' | 'wish' | null = null;
    /** Kept while the wish goes on changing: each letter is read against the same start. */
    let wishBefore: WishBefore | null = null;
    /** Replace-inserts: the places, and whether the montage still waits for its first fill. */
    const fill = { ...first };

    /** The recipe with the folders the montage takes, which `recipe` alone does not name. */
    const overTaken = (setup: InsertsSetup): InsertsSetup =>
      context ? { ...setup, folders: context.folders } : setup;
    const applied = () =>
      studioAttempt('edit', kept.current.flow ?? crypto.randomUUID())('applied', 'success');
    const edit = (change: (doc: MontageDoc, index: number) => MontageDoc) => {
      kept.current.montage.editAll(change);
      applied();
    };
    const settle = () => {
      if (!going) return;
      clearTimeout(still.current);
      going = null;
      wishBefore = null;
      kept.current.montage.settleAll();
      applied();
    };
    /** One more letter: the step waits for the person to stop. */
    const goesOn = () => {
      clearTimeout(still.current);
      still.current = setTimeout(settle, TYPING_SETTLE_MS);
    };
    const editOn = (
      what: NonNullable<typeof going>,
      change: (doc: MontageDoc, index: number) => MontageDoc
    ) => {
      if (going !== what) settle();
      going = what;
      kept.current.montage.editAll(change, true);
      goesOn();
    };

    /**
     * The first montage of a replaced video: the folders' clips on the old inserts' places, as
     * long as the places, with nothing asked of the model. One step to undo; nothing the person
     * does afterwards is laid again.
     */
    const fillFound = () => {
      const { montage, scope, replacing } = kept.current;
      const known = context;
      if (!fill.pending || !fill.found || !known || !replacing || !known.read.length) return;
      // Something lies on the timeline already: it is the person's.
      if (montage.snapshot().some(doc => doc.placements.length > 0)) {
        fill.pending = false;
        return;
      }
      const setup = overTaken(replacing.setup);
      const fixed = reinsertPlaces(fill.found, known.read);
      if (!fixed.length) return;
      fill.pending = false;
      const at = Date.now();
      const base = montage.snapshot();
      montage.replace(
        filledDocs(
          {
            scope,
            setup,
            at,
            words: known.words ?? [],
            durationMs: known.totalMs,
            clips: known.read,
            fixed
          },
          base
        )
      );
      applied();
      replacing.onFilled(montage.snapshot(), at);
    };

    const sharesOf = (wish: string) =>
      JSON.stringify(
        context ? readWish(wish, wishFolders({ folders: context.folders })).shares : []
      );
    /**
     * The documents with as much of each folder as the wish now asks for; null while the clips
     * are not known. What was laid with nothing asked is laid so again.
     */
    const reshared = (docs: readonly MontageDoc[], setup: InsertsSetup): MontageDoc[] | null => {
      const { composition, filledAt = 0, scope } = kept.current;
      const known = context;
      const clips = composition ? known?.clips : known?.read;
      if (!known || !clips?.length) return null;
      if (composition && (known.unsettled || !known.words)) return null;
      const laid = resharedInserts(
        {
          ...(composition ?? { answer: NO_ANSWER, at: filledAt }),
          scope,
          setup: overTaken(setup),
          words: known.words ?? [],
          durationMs: known.totalMs,
          clips
        },
        docs
      );
      return docs.map((doc, index) => withOthers(doc, laid[index]!));
    };
    /** The wish says something else of the blur or of the shares: the montage follows the words. */
    const followWish = (before: string, after: InsertsSetup) => {
      const { montage } = kept.current;
      if (going !== 'wish') {
        settle();
        const docs = montage.snapshot();
        wishBefore = { wish: before, docs, laid: docs };
      }
      const start = wishBefore!;
      const { rules } = readBlurWish(start.wish);
      const docs = montage.snapshot().map((doc, index) => {
        const was = start.docs[index] ?? doc;
        // The clips the words took before the last letter are chosen again from the start.
        const mine = doc.placements !== start.laid[index]?.placements;
        const base =
          !mine && doc.placements !== was.placements
            ? { ...doc, placements: was.placements, hidden: was.hidden }
            : doc;
        return rewished(base, was, rules, overTaken(after), context);
      });
      const shares = !context || sharesOf(after.wish) !== sharesOf(start.wish);
      const next = shares ? reshared(docs, after) : docs;
      asked.shares = next === null && docs.some(doc => doc.placements.length > 0);
      editOn('wish', (_, index) => (next ?? docs)[index]!);
      start.laid = montage.snapshot();
    };

    /** Lays on what was asked for and is here. The wish is spent before it is carried out. */
    const layAsked = () => {
      fillFound();
      const { composition, montage, scope } = kept.current;
      const setup = recipe;
      const known = context;
      if (!known || !setup) return;
      /** One of the least used clips for every variation, as the plan picks them. */
      const picked = (pools: { hooks?: readonly InsertClip[]; music?: readonly InsertClip[] }) =>
        pickOpenings({
          hooks: [],
          music: [],
          ...pools,
          hookSeconds: setup.hook.durationSeconds,
          durationMs: known.totalMs,
          variations: montage.snapshot().length,
          at: Date.now(),
          history: []
        });

      if (asked.hooks !== null && known.hooks.folderId === asked.hooks) {
        asked.hooks = null;
        const picks = picked({
          hooks: insertHookPool(known.hooks.clips.map(insertClipOf), known.clips.map(insertClipOf))
        });
        // The line goes with the hook: a montage without one has none written yet.
        const { rules } = readBlurWish(setup.wish);
        edit((doc, index) => {
          const hook = picks[index]?.hook;
          if (!hook) return doc;
          const next = withHook(doc, hook, { hookGapMs: gapOf(setup) });
          return {
            ...next,
            // Another clip hides what the one before it hid.
            hook:
              next.hook &&
              withBlurSaid(
                next.hook,
                wishedHookBlur(rules, next.hook.durationMs),
                hiddenHookOf(doc, hook.clipKey)
              ),
            hookText: setup.hook.text
          };
        });
      }
      if (asked.music !== null && known.music.folderId === asked.music) {
        asked.music = null;
        const picks = picked({ music: known.music.clips.map(insertClipOf) });
        edit((doc, index) => {
          const music = picks[index]?.music;
          return music ? { ...doc, music } : doc;
        });
      }
      if (asked.rhythm && composition && known.words && known.clips.length && !known.unsettled) {
        asked.rhythm = false;
        const inserts = insertsOf(
          {
            ...composition,
            scope,
            setup: overTaken(setup),
            words: known.words,
            durationMs: known.totalMs,
            clips: known.clips
          },
          montage.snapshot().map(doc => ({ hook: doc.hook, own: ownIn(doc, null) }))
        );
        // What the person placed or chose stays; the rhythm is laid around it.
        editOn('rhythm', (doc, index) => laidAround(doc, inserts[index]));
        // The rhythm was laid by the shares as they are.
        asked.shares = false;
      }
      if (asked.shares) {
        const next = reshared(montage.snapshot(), setup);
        if (!next) return;
        asked.shares = false;
        edit((_, index) => next[index]!);
      }
    };

    return {
      recipeEdited(before, after) {
        recipe = after;
        const { text } = after.hook;
        const line = text !== before.hook.text;
        const rhythm = JSON.stringify(after.timing) !== JSON.stringify(before.timing);
        const rulesOf = (wish: string) => JSON.stringify(readBlurWish(wish).rules);
        const wish =
          after.wish !== before.wish &&
          (!context ||
            rulesOf(before.wish) !== rulesOf(after.wish) ||
            sharesOf(before.wish) !== sharesOf(after.wish));
        // A space or a half of a word says nothing new, yet the person is still typing the wish.
        const typing = going === 'wish' && after.wish !== before.wish;
        // Any other change ends one that goes on first, so it is a step of its own.
        if (typing) goesOn();
        else if (!line && !rhythm && !wish) settle();
        if (line) editOn('line', doc => (doc.hook ? { ...doc, hookText: text } : doc));
        if (rhythm) asked.rhythm = kept.current.composition !== null;

        if (wish) followWish(before.wish, after);

        if (after.zoom !== before.zoom) edit(doc => withZoom(doc, after.zoom));

        const hookWas = hookFolderOf(before);
        const hookIs = hookFolderOf(after);
        if (!hookIs) {
          asked.hooks = null;
          if (hookWas) edit(doc => withHook(doc, null, { hookGapMs: 0 }));
        } else if (hookIs.id !== hookWas?.id) asked.hooks = hookIs.id;
        else if (after.hook.durationSeconds !== before.hook.durationSeconds && context) {
          const inside: MontageContext = {
            totalMs: context.totalMs,
            facts: context.facts,
            clips: [],
            hooks: [],
            hookGapMs: gapOf(after)
          };
          const length = Math.round(after.hook.durationSeconds * 1000);
          edit(doc => withHookLength(doc, length, inside));
        }

        const songWas = before.music?.id ?? null;
        const songIs = after.music?.id ?? null;
        if (!songIs) {
          asked.music = null;
          if (songWas) edit(doc => (doc.music ? { ...doc, music: null } : doc));
        } else if (songIs !== songWas) asked.music = songIs;

        layAsked();
      },

      known(next) {
        context = next;
        layAsked();
      },

      found(next) {
        fill.found = next;
        fillFound();
      },

      reshare(setup) {
        settle();
        const docs = kept.current.montage.snapshot();
        const next = reshared(docs, setup);
        if (!next || next.every((doc, index) => doc === docs[index])) return false;
        edit((_, index) => next[index]!);
        return true;
      }
    };
  }, [start]);
}
