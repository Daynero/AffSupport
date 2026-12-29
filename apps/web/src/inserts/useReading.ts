/**
 * What is read of the recipe's files, by itself and for nothing: the video is listened to as
 * soon as it is chosen (even before there is a folder), the clips as soon as there is a folder
 * that is on, and the hooks and the music each as soon as there is a folder for them.
 *
 * They are four reads that know nothing of each other. Each has its own key, its own stop and
 * its own last result: a change to the folders does not listen to the video again, a change to
 * the music does not read the clips again, and while one is read again the earlier result stays
 * on screen. Changes are gathered for 300 ms before a read starts.
 *
 * Reading is free, so it asks nobody. What costs something is composing (usePlan), and the one
 * thing reading leaves undone until then is saving the transcript into the space.
 */

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { FolderSights, ThemePool } from '@video-compressor/shared';
import { spaceMaterialOf, spaceMaterialUrl } from '../api/space-storage';
import { overLink } from '../api/over-link';
import { teamApi } from '../api/team';
import { useI18n } from '../i18n';
import { useFacts } from '../studio/media/hooks';
import type { ClipFacts, ClipThemes, Picked, SpaceMedia } from '../studio/montage/types';
import { studioAttempt } from '../studio/diagnostics';
import { analyzeVoiceover, type VoiceoverAnalysis } from './api';
import { readInsertClips } from './clips';
import { isClipRow, isMusicRow, type InsertsSetup } from './job';
import { loadLibraryTree } from './library';
import type { ReadingModel } from './model';
import { readFolders, readingFailure, themedClips, type PlanFolder } from './plan';
import type { ProjectVoice } from './project';
import { saveVoiceTranscript, voiceAnalysis, voiceTranscript } from './transcript';
import type { FreeChanges } from './useFreeChanges';
import { libraryClient } from './useRecipe';
import { useSights, type SightsHandle } from './useSights';

/** Changes are gathered this long before a read starts. */
export const READ_DELAY_MS = 300;
const HOOK_POOL_LIMIT = 60;
const MUSIC_POOL_LIMIT = 40;
const NO_FOLDERS: readonly { id: string; name: string }[] = [];

// ---------------------------------------------------------------- one read

/** A read that cannot go on until something outside it changes (the agent is not there). */
class Waiting extends Error {}

interface Run {
  signal: AbortSignal;
  /** What it is doing, and how far; the latest word wins. */
  report(step: ReadingModel['step'], fraction: number | null): void;
}

interface View<T> {
  /** The key of the last attempt; the status below is only true of the current key. */
  attempt: string | null;
  outcome: 'running' | 'done' | 'failed' | 'waiting' | 'stopped';
  value: T | null;
  error: unknown;
  step: ReadingModel['step'];
  fraction: number | null;
}

interface ReadResult<T> {
  status: 'idle' | 'running' | 'ready' | 'failed';
  /** The person stopped it, and there is no earlier result to go back to. */
  stopped: boolean;
  value: T | null;
  error: unknown;
  waiting: boolean;
  step: ReadingModel['step'];
  fraction: number | null;
  cancel(): void;
  retry(): void;
}

const NOTHING: View<never> = {
  attempt: null,
  outcome: 'done',
  value: null,
  error: null,
  step: null,
  fraction: null
};

/**
 * One read with a key. While the key is the same the result is kept; when it changes the
 * running read is stopped and a new one starts after the delay, and what was read before
 * stays as `value` until the new result is in (a result of an older key never lands over a
 * newer one: it is dropped the moment its read is stopped). `input` is what `run` reads; it is
 * the input of the key it was started for, since a change of the input changes the key.
 */
function useRead<T, I>(config: {
  key: string | null;
  input: I;
  /** A result already known for `key`: the first draw is ready, nothing is read. */
  seed?: T | null;
  /** Whether the result held from before still answers for what is asked now. */
  valid?(value: T): boolean;
  run(input: I, run: Run): Promise<T>;
  /** A result that was read (not a seed): the one place it is let out. */
  commit?(value: T, key: string): void;
}): ReadResult<T> {
  const { key } = config;
  const kept = useRef(config);
  useLayoutEffect(() => {
    kept.current = config;
  });
  const cache = useRef<{ key: string; value: T } | null>(
    key !== null && config.seed ? { key, value: config.seed } : null
  );
  const [view, setView] = useState<View<T>>(() =>
    cache.current ? { ...NOTHING, attempt: key, value: cache.current.value } : NOTHING
  );
  const [nonce, setNonce] = useState(0);
  const stopped = useRef<string | null>(null);
  // Stopping what is read again goes back to the result there was; stopping a first read leaves
  // it stopped, which the screen shows as a way to go on.
  const stoppedOutcome = useCallback(
    (value: T | null): View<T>['outcome'] =>
      value !== null && kept.current.valid?.(value) ? 'done' : 'stopped',
    []
  );
  const controller = useRef<AbortController | null>(null);

  useEffect(() => {
    if (key === null) {
      cache.current = null;
      stopped.current = null;
      setView(NOTHING);
      return;
    }
    if (cache.current?.key === key) {
      const { value } = cache.current;
      setView(now => ({ ...now, attempt: key, outcome: 'done', value, error: null }));
      return;
    }
    if (stopped.current === key) {
      setView(now => ({ ...now, attempt: key, outcome: stoppedOutcome(now.value) }));
      return;
    }
    const mine = new AbortController();
    controller.current = mine;
    const timer = setTimeout(() => {
      setView(now => ({
        ...now,
        attempt: key,
        outcome: 'running',
        error: null,
        step: null,
        fraction: null
      }));
      const { run, input, commit } = kept.current;
      run(input, {
        signal: mine.signal,
        report: (step, fraction) =>
          setView(now => (mine.signal.aborted ? now : { ...now, step, fraction }))
      }).then(
        value => {
          if (mine.signal.aborted) return;
          cache.current = { key, value };
          commit?.(value, key);
          setView({
            attempt: key,
            outcome: 'done',
            value,
            error: null,
            step: null,
            fraction: null
          });
        },
        (caught: unknown) => {
          if (mine.signal.aborted) return;
          setView(now => ({
            ...now,
            attempt: key,
            outcome: caught instanceof Waiting ? 'waiting' : 'failed',
            error: caught instanceof Waiting ? null : caught,
            step: null,
            fraction: null
          }));
        }
      );
    }, READ_DELAY_MS);
    return () => {
      clearTimeout(timer);
      mine.abort();
    };
  }, [key, nonce, stoppedOutcome]);

  const cancel = useCallback(() => {
    stopped.current = key;
    controller.current?.abort();
    setView(now =>
      key === null ? now : { ...now, attempt: key, outcome: stoppedOutcome(now.value) }
    );
  }, [key, stoppedOutcome]);

  const retry = useCallback(() => {
    if (key === null) return;
    stopped.current = null;
    if (cache.current?.key === key) cache.current = null;
    setNonce(count => count + 1);
  }, [key]);

  const current = key !== null && view.attempt === key;
  const status: ReadResult<T>['status'] =
    key === null
      ? 'idle'
      : !current
        ? 'running'
        : view.outcome === 'running'
          ? 'running'
          : view.outcome === 'done'
            ? 'ready'
            : view.outcome === 'failed'
              ? 'failed'
              : 'idle';
  return {
    status,
    stopped: current && view.outcome === 'stopped',
    value: key === null ? null : view.value,
    error: current && view.outcome === 'failed' ? view.error : null,
    waiting: current && view.outcome === 'waiting',
    step: status === 'running' ? view.step : null,
    fraction: status === 'running' ? view.fraction : null,
    cancel,
    retry
  };
}

// ---------------------------------------------------------------- what each read finds

interface VoiceFound {
  voice: ProjectVoice;
  /** It was the project's own record of this very file: nothing was read, nothing is saved. */
  reused: boolean;
  /** The video was listened to here, so the space has no transcript of it yet. */
  save: boolean;
}

interface PoolFound {
  clips: ClipFacts[];
  truncated: boolean;
  unreadable: number;
}

interface ClipsFound extends PoolFound {
  folders: { id: string; name: string }[];
  /** What is known of the team's folders: their themes come with their clips. */
  given: ReadonlyMap<string, FolderSights>;
}

const contentOf = (teamId: string, id: string) => spaceMaterialOf(teamId, id)?.contentId ?? null;

/** The video's facts as the montage's library knows files. */
const voiceFacts = (picked: Picked, voice: ProjectVoice): ClipFacts => ({
  key: picked.id,
  contentId: voice.contentId,
  name: picked.name,
  folder: '',
  durationMs: voice.analysis.durationMs,
  width: voice.analysis.width,
  height: voice.analysis.height
});

export interface ReadingOptions {
  teamId: string;
  setup: InsertsSetup;
  /** What the project kept of the last listening. */
  stored: ProjectVoice | null;
  media: SpaceMedia;
  /** Listening runs on this computer; the transcript is saved by its transcription tool. */
  agent: { ready: boolean; transcription: number };
  /** A new listening finished: the project keeps it with the file it was heard in. */
  onVoice?(voice: ProjectVoice): void;
  free?: FreeChanges;
  /** One id for the whole screen's diagnostics. */
  flow?: string;
}

/** The reading as the screen sees it, and what the plan needs besides. */
export interface ReadingHandle extends ReadingModel {
  /** The folders the clips were read from and their themes, under the names the plan knows. */
  folders: readonly PlanFolder[];
  /** What the plan's answer is kept with when some of the folders are themes. */
  pools: ThemePool[] | null;
  /** The same clips and folders as they are without any themes. */
  plain: { clips: readonly ClipFacts[]; folders: readonly PlanFolder[] };
  /** The themes of a clip's folder, and which one it is in. */
  clipThemes(key: string): ClipThemes | null;
  /** The clips looked at, and their themes. */
  sights: SightsHandle;
  /** Puts the transcript into the space, once per video; the plan asks for it when it is paid. */
  saveTranscript(): void;
  /** The transcript could not be put into the space. */
  notSaved: boolean;
}

export function useReading(options: ReadingOptions): ReadingHandle {
  const { teamId, setup, stored, media, agent, free } = options;
  const { t } = useI18n();
  const [flow] = useState(() => options.flow ?? crypto.randomUUID());
  const [again, setAgain] = useState(0);
  const [notSaved, setNotSaved] = useState(false);

  const latest = useRef({ options, setup, stored, agent, t, folders: [] as { id: string }[] });
  latest.current = { ...latest.current, options, setup, stored, agent, t };

  // ---------------------------------------------------------- the voice

  const picked = setup.voice;
  const sameStored = Boolean(stored && picked && stored.id === picked.id);
  // The file's content is not in the key: it becomes known while the video is being read, and a
  // key that moved then would stop the read and start it again. A file replaced later is caught
  // below, once.
  const voiceKey = picked ? [picked.id, again, setup.fresh ? 1 : 0].join('|') : null;
  const seen = picked ? contentOf(teamId, picked.id) : null;
  const voiceSeed: VoiceFound | null =
    sameStored && stored && again === 0 && (!seen || stored.contentId === seen)
      ? { voice: stored, reused: true, save: false }
      : null;

  const pendingSave = useRef<Picked | null>(null);
  const savedFor = useRef(new Set<string>());

  const voice = useRead<VoiceFound, { picked: Picked | null; again: number }>({
    key: voiceKey,
    input: { picked, again },
    seed: voiceSeed,
    valid: found => found.voice.id === latest.current.setup.voice?.id,
    run: async ({ picked: file, again: times }, { signal, report }) => {
      if (!file) throw new Error('NOT_FOUND');
      const { stored: keep, setup: now } = latest.current;
      // The project's own record of this file stands in for listening, unless asked again.
      const seen = contentOf(teamId, file.id);
      if (times === 0 && keep && keep.id === file.id && (!seen || keep.contentId === seen))
        return { voice: keep, reused: true, save: false };
      const trace = studioAttempt('analysis', flow);
      signal.addEventListener('abort', () => trace('cancelled', 'cancelled'), { once: true });
      try {
        report('downloading', null);
        const address = await spaceMaterialUrl({ teamId, materialId: file.id });
        const transcript = await voiceTranscript(teamId, file.id).catch(() => undefined);
        let listened = false;
        const listen = async (): Promise<VoiceoverAnalysis> => {
          const contentKey = address.facts.contentId;
          if (!contentKey) throw new Error('NOT_FOUND');
          // Soty listens on through a break in the link: asked again about the same content it
          // hands back the listening that runs, or the one that finished meanwhile.
          return overLink(
            async () => {
              // Without Soty on this computer the video cannot be listened to; it waits for it.
              if (!latest.current.agent.ready) throw new Waiting();
              listened = true;
              const grant = await teamApi.requestDownload(teamId, file.id, 'agent');
              if (grant.kind !== 'agent') throw new Error('AGENT_UPDATE_REQUIRED');
              return analyzeVoiceover(
                { contentKey, transfer: { transferUrl: grant.transferUrl, grant: grant.grant } },
                progress =>
                  // The agent counts one scale: the download is its first 30, listening the rest.
                  progress.stage === 'listening'
                    ? report('listening', (progress.progress - 30) / 70)
                    : report('downloading', progress.progress / 30),
                signal
              );
            },
            { signal }
          );
        };
        const heard = await voiceAnalysis({
          teamId,
          voiceUrl: address.url,
          transcript,
          fresh: now.fresh || times > 0,
          listen,
          signal
        });
        trace('transcript');
        trace('analysis_ready', 'success');
        return {
          voice: {
            id: file.id,
            contentId: address.facts.contentId,
            fromTranscript: !listened,
            analysis: heard.analysis
          },
          reused: false,
          save: heard.save
        };
      } catch (caught) {
        // Parked, not failed: it starts by itself when the agent is there.
        if (caught instanceof Waiting) trace('cancelled', 'cancelled');
        else if (!signal.aborted) trace('failed', 'failed');
        throw caught;
      }
    },
    commit: found => {
      if (found.reused) return;
      const { options: now, setup: current } = latest.current;
      // Only the video the recipe still names: another one was chosen while this was read.
      const file = current.voice?.id === found.voice.id ? current.voice : null;
      if (!file) return;
      media.remember([voiceFacts(file, found.voice)]);
      if (found.save) pendingSave.current = file;
      now.onVoice?.(found.voice);
    }
  });

  // The agent came back: what waited for it starts by itself.
  useEffect(() => {
    if (agent.ready && voice.waiting) voice.retry();
  }, [agent.ready, voice.waiting, voice.retry]);

  // The file was replaced in the space after it was heard: heard again, once for each new content.
  const heardContent = voice.value?.voice.contentId ?? null;
  const heardId = voice.value?.voice.id ?? null;
  const againVoice = voice.retry;
  const retryVoice = useRef(againVoice);
  retryVoice.current = againVoice;
  const asked = useRef(new Set<string>());
  useEffect(() => {
    if (!heardId || !heardContent) return;
    const look = () => {
      const now = media.facts(heardId)?.contentId ?? contentOf(teamId, heardId);
      if (now && now !== heardContent && !asked.current.has(now)) {
        asked.current.add(now);
        retryVoice.current();
      }
    };
    look();
    return media.subscribe(look);
  }, [media, teamId, heardId, heardContent]);

  // ---------------------------------------------------------- the clips

  const folders = useMemo(() => readFolders(setup), [setup]);
  latest.current.folders = folders;
  const clipsKey = folders.length
    ? JSON.stringify(folders.map(({ id, name, clips, from }) => [id, name, clips, from?.version]))
    : null;
  const clips = useRead<ClipsFound, { folders: typeof folders }>({
    key: clipsKey,
    input: { folders },
    valid: found =>
      found.folders.map(folder => folder.id).join() ===
      latest.current.folders.map(f => f.id).join(),
    run: async ({ folders: groups }, { signal, report }) => {
      report('clips', 0);
      return readInsertClips({
        client: libraryClient,
        teamId,
        groups,
        signal,
        onClip: (done, total) => report('clips', total ? Math.min(1, done / total) : null)
      });
    },
    commit: found => media.remember(found.clips)
  });

  // ---------------------------------------------------------- the hooks and the music

  const hookFolder = setup.hook.source === 'folder' ? setup.hook.folder : null;
  const hooks = useRead<PoolFound & { folderId: string }, { folder: Picked | null }>({
    key: hookFolder ? hookFolder.id : null,
    input: { folder: hookFolder },
    valid: found => found.folderId === hookFolder?.id,
    run: async ({ folder }, { signal }) => {
      if (!folder) throw new Error('NOT_FOUND');
      const pool = await loadLibraryTree({
        client: libraryClient,
        teamId,
        signal,
        root: folder,
        folderName: '__hooks',
        accept: isClipRow,
        limit: HOOK_POOL_LIMIT
      });
      return { ...pool, folderId: folder.id };
    },
    commit: found => media.remember(found.clips)
  });
  const song = setup.music;
  const music = useRead<PoolFound & { folderId: string }, { folder: Picked | null }>({
    key: song ? song.id : null,
    input: { folder: song },
    valid: found => found.folderId === song?.id,
    run: async ({ folder }, { signal }) => {
      if (!folder) throw new Error('NOT_FOUND');
      const pool = await loadLibraryTree({
        client: libraryClient,
        teamId,
        signal,
        root: folder,
        folderName: '__music',
        accept: isMusicRow,
        limit: MUSIC_POOL_LIMIT
      });
      return { ...pool, folderId: folder.id };
    },
    commit: found => media.remember(found.clips)
  });

  // ---------------------------------------------------------- what the screen sees

  // A result is a video's only while it is this video's: another video is not shown its words.
  const voiceNow = voice.value && picked && voice.value.voice.id === picked.id ? voice.value : null;
  const analysis = voiceNow?.voice.analysis ?? null;
  // The team's folders were looked at by the team: only one's own are asked about here.
  const ownFolders = useMemo(
    () => clips.value?.folders.filter(({ id }) => !clips.value?.given.has(id)) ?? NO_FOLDERS,
    [clips.value]
  );
  const sights = useSights({ teamId, folders: ownFolders, flow });
  const { known } = sights;
  const themed = useMemo(() => {
    const { value } = clips;
    if (!value) return themedClips({ clips: [], folders: NO_FOLDERS }, null);
    return themedClips(
      value,
      value.given.size ? new Map([...value.given, ...(known ?? [])]) : known
    );
  }, [clips.value, known]);
  const plain = useMemo(
    () => ({ clips: clips.value?.clips ?? [], folders: clips.value?.folders ?? NO_FOLDERS }),
    [clips.value]
  );
  const { move } = sights;
  const clipThemes = useCallback(
    (key: string): ClipThemes | null => {
      for (const folder of known?.values() ?? []) {
        const clip = folder.clips.find(entry => entry.materialId === key);
        if (clip && folder.editable && folder.themes.length)
          return {
            themes: folder.themes,
            theme: clip.theme,
            move: theme => move(folder.id, key, theme)
          };
      }
      return null;
    },
    [known, move]
  );
  const library = useMemo(
    () => ({
      clips: themed.clips,
      hooks: hooks.value?.clips ?? [],
      music: music.value?.clips ?? [],
      truncated: [clips.value, hooks.value, music.value].some(found => found?.truncated),
      unreadable: [clips.value, hooks.value, music.value].reduce(
        (sum, found) => sum + (found?.unreadable ?? 0),
        0
      )
    }),
    [themed, clips.value, hooks.value, music.value]
  );

  // A hook or music asked for a moment ago is laid on the montage as soon as it is here. That
  // needs the video's length, which the space knows long before the video was listened to.
  const hooksFolder = hooks.value?.folderId ?? null;
  const musicFolder = music.value?.folderId ?? null;
  const spaceFacts = useFacts(media, picked?.id ?? null);
  const totalMs = analysis?.durationMs ?? spaceFacts?.durationMs ?? null;
  const words = analysis?.words ?? null;
  useLayoutEffect(() => {
    free?.known(
      totalMs === null
        ? null
        : {
            totalMs,
            words,
            facts: key => media.facts(key),
            clips: library.clips,
            unsettled: sights.loading,
            read: clips.value?.clips ?? [],
            folders: setup.folders,
            hooks: { folderId: hooksFolder, clips: library.hooks },
            music: { folderId: musicFolder, clips: library.music }
          }
    );
  }, [
    free,
    media,
    totalMs,
    words,
    library,
    sights.loading,
    clips.value,
    setup.folders,
    hooksFolder,
    musicFolder
  ]);

  const pools = [clips, hooks, music];
  const libraryStatus: ReadingModel['clips'] =
    // The plan is not asked before the themes are known: it would be paid for without them.
    pools.some(read => read.status === 'running') || (clips.status === 'ready' && sights.loading)
      ? 'running'
      : pools.some(read => read.status === 'failed')
        ? 'failed'
        : pools.some(read => read.status === 'ready')
          ? 'ready'
          : 'idle';
  const voiceStatus: ReadingModel['voice'] =
    voice.status === 'ready' && !voiceNow ? 'running' : voice.status;
  const failure = [voice, clips, hooks, music].find(read => read.status === 'failed');
  const error = failure ? readingFailure(failure.error, t) : null;

  const step: ReadingModel['step'] =
    voiceStatus === 'running'
      ? (voice.step ?? 'downloading')
      : libraryStatus === 'running'
        ? (pools.find(read => read.status === 'running')?.step ?? 'clips')
        : null;
  const fraction = voiceStatus === 'running' ? voice.fraction : (clips.fraction ?? null);

  const saveTranscript = useCallback(() => {
    const file = pendingSave.current;
    const now = latest.current;
    if (!file || savedFor.current.has(file.id) || file.id !== now.setup.voice?.id) return;
    if (!now.agent.ready) return;
    savedFor.current.add(file.id);
    pendingSave.current = null;
    // In the background: a transcript that cannot be saved is not a montage that cannot be made.
    saveVoiceTranscript(teamId, file, now.agent.transcription).catch(() => setNotSaved(true));
  }, [teamId]);

  const { cancel: stopVoice } = voice;
  const { cancel: stopClips, retry: againClips } = clips;
  const { cancel: stopHooks, retry: againHooks } = hooks;
  const { cancel: stopMusic, retry: againMusic } = music;

  return {
    voice: voiceStatus,
    clips: libraryStatus,
    step,
    fraction,
    analysis,
    library,
    fromTranscript: voiceNow?.voice.fromTranscript ?? false,
    needsAgent: voice.waiting,
    stopped: [voice, clips, hooks, music].some(read => read.stopped),
    error,
    folders: themed.folders,
    pools: themed.pools,
    plain,
    clipThemes,
    sights,
    notSaved,
    saveTranscript,
    cancel: () => {
      stopVoice();
      stopClips();
      stopHooks();
      stopMusic();
    },
    retry: () => {
      // What is ready is left alone: only what stopped, failed or waited is read again.
      for (const [read, again] of [
        [voice, voice.retry],
        [clips, againClips],
        [hooks, againHooks],
        [music, againMusic]
      ] as const)
        if (read.status === 'failed' || read.status === 'idle') again();
    },
    listenAgain: () => setAgain(count => count + 1)
  };
}
