import { useCallback, useEffect, useRef, useState } from 'react';
import type { TeamTaskPatch, TeamTaskSummary } from '@video-compressor/shared';
import { teamErrorCodeOf } from '../errors';
import { askBeforeUnload } from './askBeforeUnload';
import { useCoalescedWrite } from './useCoalescedWrite';

/**
 * A task that saves itself (024).
 *
 * The editor used to hold every field until a Save button was pressed, which
 * cost it a draft in sessionStorage to survive a discarded tab, a dirty flag,
 * an "unsaved changes" dialog in front of the close button, and a staged
 * attachment that existed on the task in the reader's eyes and nowhere else.
 * Four mechanisms and one modal, all of them there to protect work that the
 * product could simply have kept.
 *
 * Meanwhile status and progress in the same dialog already saved on change,
 * so the editor was teaching two contradictory rules at once: this control
 * commits, that one waits.
 *
 * Now everything commits.
 *
 * ## What "soon" means
 *
 * A picker, a slider or a status commits at once — the gesture is the
 * decision. Typing does not: `saveSoon` waits for a pause, and `flush` sends
 * whatever is pending immediately, which is what a blur and an unmount do. So
 * a sentence is one write, not forty, and leaving a field never loses the last
 * word typed in it.
 *
 * ## Conflicts are a choice, not a snap-back
 *
 * Every write still carries `expectedUpdatedAt`, so a teammate's edit cannot
 * be overwritten silently. When the server refuses with `SOURCE_CHANGED` the
 * write is held, not discarded: the caller is told, shows the newer task, and
 * the reader decides whether to take it or send theirs anyway. Snapping the
 * field back to the server's value — the usual answer — throws away the thing
 * the person was in the middle of writing.
 *
 * ## A failed write is not a question
 *
 * A conflict waits for the person, because only they can choose. Any other
 * failure (089) does not: the write is kept and goes again with the next edit,
 * by itself after a pause when the failure is one that passes, and once more on
 * close. It used to wait for «Try again» like a conflict did, and every edit
 * made after it was held and then lost with the dialog.
 */

export type AutosaveState = 'idle' | 'saving' | 'saved' | 'failed' | 'conflict';

export interface TaskAutosave {
  /** Commit now: a choice made by a gesture. */
  save: (patch: TeamTaskPatch) => void;
  /** Commit after a pause: a field being typed into. */
  saveSoon: (patch: TeamTaskPatch) => void;
  /** Send anything pending at once — a blur, a close, an unmount. */
  flush: () => void;
  /** Drop a field that was typed but is not worth a write: a title cleared to be retyped. */
  forget: (field: keyof TeamTaskPatch) => void;
  /** Everything the server has not taken yet, typed or on its way. */
  unsaved: () => TeamTaskPatch;
  state: AutosaveState;
  /** The task as the server has it, when a write was refused as stale. */
  conflict: TeamTaskSummary | null;
  /** That task could not be read, so there is nothing to choose between until `review` reads it. */
  unread: boolean;
  /** Read the newer task again. */
  review: () => Promise<void>;
  /** Send the refused write anyway, over the newer version. */
  overwrite: () => void;
  /** Drop the refused write and take the server's task. */
  takeNewer: (confirmed?: TeamTaskSummary) => void;
}

const TYPING_PAUSE_MS = 700;
/** A failure that passes (the network, the server) is tried again after these pauses, then waits. */
const RETRY_PAUSES_MS = [4_000, 15_000, 45_000];

/** A task that is changed again before each of these is one to ask about after all. */
const REBASES_MAX = 3;

const isRetryable = (error: unknown): boolean =>
  !!error && typeof error === 'object' && (error as { retryable?: unknown }).retryable === true;

export function useTaskAutosave({
  write,
  read,
  rebase,
  onSaved,
  onEdit,
  onLeaving,
  onLost
}: {
  /** The one call that writes; it is given the version to expect. */
  write: (patch: TeamTaskPatch) => Promise<TeamTaskSummary>;
  /** Re-read the task, to show what the other person put there. */
  read: () => Promise<TeamTaskSummary | null>;
  /** The newer task changed nothing this write is about: it is taken, and the write goes over it. */
  rebase?: (newer: TeamTaskSummary) => boolean;
  /** With what was written, or without it when the newer task was taken instead. */
  onSaved: (task: TeamTaskSummary, patch?: TeamTaskPatch) => void;
  /** Something was changed here, before any of it is on its way to the server. */
  onEdit?: () => void;
  /** The tab is being hidden or closed: a field that waits for its end is given in now. */
  onLeaving?: () => void;
  /** The task was left, and this did not get to the server. */
  onLost?: (patch: TeamTaskPatch) => void;
}): TaskAutosave {
  const lostRef = useRef(onLost);
  lostRef.current = onLost;
  const editRef = useRef(onEdit);
  editRef.current = onEdit;
  const leavingRef = useRef(onLeaving);
  leavingRef.current = onLeaving;
  const [state, setState] = useState<AutosaveState>('idle');
  const [conflict, setConflict] = useState<TeamTaskSummary | null>(null);
  const [unread, setUnread] = useState(false);
  const refused = useRef<TeamTaskPatch | null>(null);
  const pending = useRef<TeamTaskPatch | null>(null);
  const timer = useRef<number | null>(null);
  const savedFor = useRef<number | null>(null);
  const blocked = useRef(false);
  /** A write failed for a reason that is not a conflict; what it carried is in `refused`. */
  const failed = useRef(false);
  const retryTimer = useRef<number | null>(null);
  const retries = useRef(0);
  const rebased = useRef(0);
  const retryRef = useRef<() => void>(() => undefined);
  const readEpoch = useRef(0);
  const live = useRef(true);

  const writeRef = useRef(write);
  writeRef.current = write;
  const readRef = useRef(read);
  readRef.current = read;
  const rebaseRef = useRef(rebase);
  rebaseRef.current = rebase;
  const savedRef = useRef(onSaved);
  savedRef.current = onSaved;

  /** Reads the newer task; the held write goes over it by itself when there is nothing to ask. */
  const review = useCallback(async () => {
    const epoch = ++readEpoch.current;
    setUnread(false);
    const newer = await readRef.current().catch(() => null);
    if (!live.current || readEpoch.current !== epoch || !blocked.current) return;
    if (newer && rebased.current < REBASES_MAX && rebaseRef.current?.(newer)) {
      rebased.current += 1;
      blocked.current = false;
      // Sent the way a failed write is: everything that is held.
      failed.current = true;
      retryRef.current();
      return;
    }
    setConflict(newer);
    setUnread(!newer);
    setState('conflict');
  }, []);

  const writer = useCoalescedWrite<TeamTaskPatch>({
    merge: (held, next) => ({ ...held, ...next }),
    write: async patch => {
      // The task may be left by now: the page itself then asks before it closes over the write.
      const updated = await askBeforeUnload(writeRef.current(patch)).catch((error: unknown) => {
        // Still on its way when the task was left: nobody is there to see the receipt fail.
        // `refused` holds everything sent and not taken, with what was typed behind this write.
        if (!live.current) lostRef.current?.({ ...patch, ...refused.current });
        throw error;
      });
      // A successful earlier edit must not be replayed with a later refused field.
      if (refused.current) {
        const remaining = { ...refused.current };
        for (const key of Object.keys(patch) as Array<keyof TeamTaskPatch>) {
          if (remaining[key] === patch[key]) delete remaining[key];
        }
        refused.current = Object.keys(remaining).length ? remaining : null;
      }
      savedRef.current(updated, patch);
      retries.current = 0;
      rebased.current = 0;
      if (!live.current) return;
      setState('saved');
      // "Saved" is a receipt, not a status: it says so and then gets out of
      // the way, because a permanent badge is something to read every time.
      if (savedFor.current !== null) window.clearTimeout(savedFor.current);
      savedFor.current = window.setTimeout(() => setState('idle'), 2_500);
    },
    onError: async error => {
      readEpoch.current += 1;
      refused.current = { ...refused.current, ...pending.current };
      pending.current = null;
      if (timer.current !== null) window.clearTimeout(timer.current);
      timer.current = null;
      if (savedFor.current !== null) window.clearTimeout(savedFor.current);
      savedFor.current = null;
      setConflict(null);
      if (teamErrorCodeOf(error) !== 'SOURCE_CHANGED') {
        failed.current = true;
        setState('failed');
        const pause = isRetryable(error) ? RETRY_PAUSES_MS[retries.current] : undefined;
        if (pause !== undefined) {
          retries.current += 1;
          retryTimer.current = window.setTimeout(() => {
            retryTimer.current = null;
            retryRef.current();
          }, pause);
        }
        return;
      }
      // Asked only once the newer task is read: most often it is one's own change, or another field.
      blocked.current = true;
      await review();
    }
  });

  const send = useCallback(
    (patch: TeamTaskPatch) => {
      refused.current = { ...refused.current, ...patch };
      if (blocked.current) return;
      if (savedFor.current !== null) window.clearTimeout(savedFor.current);
      savedFor.current = null;
      if (retryTimer.current !== null) window.clearTimeout(retryTimer.current);
      retryTimer.current = null;
      // What an earlier write failed to deliver goes with this one.
      const all = failed.current ? refused.current : patch;
      failed.current = false;
      if (!Object.keys(all).length) {
        setState('idle');
        return;
      }
      setState('saving');
      writer.send(all);
    },
    [writer]
  );
  retryRef.current = () => {
    if (live.current && failed.current && !blocked.current) send({});
  };

  const forget = useCallback((field: keyof TeamTaskPatch) => {
    for (const held of [pending, refused]) {
      if (!held.current || !(field in held.current)) continue;
      const rest = { ...held.current };
      delete rest[field];
      held.current = Object.keys(rest).length ? rest : null;
    }
    if (pending.current === null && timer.current !== null) {
      window.clearTimeout(timer.current);
      timer.current = null;
    }
    // Nothing left of the failed write: there is no failure to show any more.
    if (failed.current && refused.current === null) {
      failed.current = false;
      if (retryTimer.current !== null) window.clearTimeout(retryTimer.current);
      retryTimer.current = null;
      setState('idle');
    }
  }, []);

  const flush = useCallback(() => {
    if (timer.current !== null) {
      window.clearTimeout(timer.current);
      timer.current = null;
    }
    const patch = pending.current;
    pending.current = null;
    if (patch) send(patch);
  }, [send]);

  const flushRef = useRef(flush);
  flushRef.current = flush;

  const save = useCallback(
    (patch: TeamTaskPatch) => {
      editRef.current?.();
      // Anything half-typed goes with it, so the two cannot arrive out of order.
      const held = pending.current;
      pending.current = null;
      if (timer.current !== null) {
        window.clearTimeout(timer.current);
        timer.current = null;
      }
      send(held ? { ...held, ...patch } : patch);
    },
    [send]
  );

  const saveSoon = useCallback(
    (patch: TeamTaskPatch) => {
      editRef.current?.();
      if (blocked.current) {
        refused.current = { ...refused.current, ...pending.current, ...patch };
        pending.current = null;
        if (timer.current !== null) window.clearTimeout(timer.current);
        timer.current = null;
        return;
      }
      pending.current = { ...pending.current, ...patch };
      if (timer.current !== null) window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => {
        timer.current = null;
        const held = pending.current;
        pending.current = null;
        if (held) send(held);
      }, TYPING_PAUSE_MS);
    },
    [send]
  );

  // Close still flushes an ordinary draft, but never bypasses a known conflict.
  const { send: queue, savingRef: writing } = writer;
  useEffect(() => {
    live.current = true;
    // A tab that is hidden or closed does not wait for the typing pause, and one that is closed
    // over words the server has not taken asks first.
    const hidden = () => {
      if (document.visibilityState !== 'hidden') return;
      leavingRef.current?.();
      flushRef.current();
    };
    const leaving = (event: Event) => {
      leavingRef.current?.();
      flushRef.current();
      if (refused.current) event.preventDefault();
    };
    document.addEventListener('visibilitychange', hidden);
    window.addEventListener('beforeunload', leaving);
    return () => {
      document.removeEventListener('visibilitychange', hidden);
      window.removeEventListener('beforeunload', leaving);
      live.current = false;
      readEpoch.current += 1;
      if (timer.current !== null) window.clearTimeout(timer.current);
      if (savedFor.current !== null) window.clearTimeout(savedFor.current);
      if (retryTimer.current !== null) window.clearTimeout(retryTimer.current);
      const held = pending.current;
      pending.current = null;
      // Left with the two versions still side by side: nothing is sent over the other person's.
      if (blocked.current) {
        const typed = { ...refused.current, ...held };
        if (Object.keys(typed).length) lostRef.current?.(typed);
        return;
      }
      // A write that failed gets its last chance here, with whatever was typed after it.
      const last = failed.current ? { ...refused.current, ...held } : held;
      if (!last || !Object.keys(last).length) return;
      refused.current = { ...refused.current, ...last };
      // Behind a write on its way: sent beside it, it would carry the version that write replaces.
      if (writing.current) queue(last);
      else void askBeforeUnload(writeRef.current(last)).catch(() => lostRef.current?.(last));
    };
  }, [queue, writing]);

  const overwrite = useCallback(() => {
    const patch = { ...refused.current, ...pending.current };
    pending.current = null;
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = null;
    readEpoch.current += 1;
    blocked.current = false;
    setConflict(null);
    if (Object.keys(patch).length) send(patch);
  }, [send]);

  const takeNewer = useCallback(
    (confirmed?: TeamTaskSummary) => {
      const newer =
        confirmed &&
        conflict &&
        confirmed.id === conflict.id &&
        confirmed.teamId === conflict.teamId
          ? confirmed
          : conflict;
      readEpoch.current += 1;
      blocked.current = false;
      failed.current = false;
      refused.current = null;
      pending.current = null;
      if (timer.current !== null) window.clearTimeout(timer.current);
      timer.current = null;
      setConflict(null);
      setState('idle');
      if (newer) savedRef.current(newer);
    },
    [conflict]
  );

  return {
    save,
    saveSoon,
    flush,
    forget,
    unsaved: () => ({ ...refused.current, ...pending.current }),
    state,
    conflict,
    unread,
    review,
    overwrite,
    takeNewer
  };
}
