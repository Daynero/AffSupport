/**
 * The montage editor (087), whole, and the same for every tool: the picture, the timeline, the
 * inspector, the clips, what is selected and what is done to it.
 *
 * A tool gives it the documents (useMontage), the main video with what was heard in it, the
 * files clips are taken from, and a panel of its own. It is told about every settled edit to put
 * it into its project, and needs to know nothing else of the montage.
 */

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode
} from 'react';
import {
  captionCues,
  type BurnedCaptions,
  captionTexts,
  fixedWords,
  insertHookPool,
  withCaptionFix,
  type InsertWord,
  type InsertZoom
} from '@video-compressor/shared';
import { Film, type LucideIcon } from 'lucide-react';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons';
import { Tabs } from '../../components/ui/index';
import { useToasts } from '../../components/toast';
import { useI18n } from '../../i18n';
import { useTeam } from '../../team/TeamContext';
import { useFacts, useFactsOf, useTile } from '../media/hooks';
import { createMontagePlayer } from '../preview/player';
import { CompareSides, CompareSwitch, useCompare } from '../preview/Compare';
import { FrameBox } from '../preview/FrameBox';
import { Preview } from '../preview/Preview';
import { Transport } from '../preview/Transport';
import type { ProjectSaveState } from '../project/types';
import { timelineWords } from '../time';
import { Timeline, type TimelineProps } from '../timeline/Timeline';
import type { CaptionFocus, CaptionListProps } from './CaptionList';
import { ClipsPanel } from './ClipsPanel';
import { createClipDrag } from './clipDrag';
import {
  filesOf,
  insertClipOf,
  layFiles,
  previewSourceOf,
  spanOf,
  type MontageContext
} from './document';
import { FILE_DRAG_CLIP, FILE_DRAG_KEY, useFileDrop } from './fileDrop';
import { Inspector, inspectorShows } from './Inspector';
import { MontageBar } from './MontageBar';
import { MontageFrame } from './MontageFrame';
import type {
  ClipFacts,
  ClipThemes,
  MontageBlock,
  MontageDoc,
  MontagePlayer,
  MontageSelection
} from './types';
import '../../styles/montage-blur.lazy.css';
import '../../styles/montage-captions.lazy.css';
import '../../styles/montage-drop.lazy.css';
import { UploadNote } from './UploadNote';
import { useEditing } from './useEditing';
import { usePointerRelease } from './usePointerRelease';
import type { OutsideVideos } from './useOutsideVideos';
import type { MontageHandle } from './useMontage';

/** The picture's shape until the video's own is known: most of them are for a phone. */
const USUAL_RATIO = 9 / 16;

const NO_WORDS: readonly InsertWord[] = [];

/** The video the montage is made over. */
export interface MainVideo {
  /** Its file in the space; null while there is none. */
  key: string | null;
  /**
   * What was read of it. The space tells its length and shape at once; this confirms them
   * later, and only here are the words.
   */
  heard: {
    durationMs: number;
    width: number;
    height: number;
    words: readonly InsertWord[];
    language: string | null;
  } | null;
  /**
   * Set (even to null) when the video is a finished one with its captions burned in: they are
   * drawn over every insert, and the montage has no captions of its own. Left out for an
   * ordinary video.
   */
  burned?: BurnedCaptions | null;
  /** Where the burned captions may not carry over whole; an insert over one is marked. */
  doubts?: readonly { startMs: number; endMs: number }[];
}

/** The files clips are taken from. */
export interface ClipPool {
  clips: readonly ClipFacts[];
  hooks: readonly ClipFacts[];
  music: readonly ClipFacts[];
  /** The folder the hooks come from, as the clips' tab names it. */
  hooksTitle: string;
  loading: boolean;
  /** The themes a clip can be put into; null for a clip of a folder without them. */
  themes?(key: string): ClipThemes | null;
  /** Stands in the clips' tab while no folder was picked: the way to the first one. */
  empty?: ReactNode;
}

/** What is put into the project after an edit. */
export interface KeptMontage {
  docs: readonly MontageDoc[];
  /** The variation on screen. */
  index: number;
  /** Of every file the documents use, so the montage opens without asking about them. */
  facts: readonly ClipFacts[];
}

export interface MontageEditorProps {
  name: string;
  onRename(name: string): void;
  onBack(): void;
  /** Handed to the bar: the name's element, for a tool's guide pin (094). */
  nameRef?: (element: HTMLElement | null) => void;
  saved: ProjectSaveState;
  /** Saving went wrong and the person asks for it again. */
  onRetry(): void;
  shown: boolean;
  /**
   * Where the playhead stands, kept outside the editor: one made again for the same project (it
   * was changed on another computer) goes on from there.
   */
  place: { current: number };
  /** Something of the tool's is open over the editor: the keys are not the timeline's then. */
  covered: boolean;
  montage: MontageHandle;
  /** Its library, with the videos brought from this computer in it. */
  outside: OutsideVideos;
  /** A video let go where the main one is chosen: on the empty picture, or its window. */
  onMainFiles(files: File[]): void;
  video: MainVideo;
  pool: ClipPool;
  /** The gap kept between the hook's end and the first insert. */
  hookGapMs: number;
  /** The blur the words of the recipe ask for: a clip put in by hand is hidden by them too. */
  wishBlur?: MontageContext['wishBlur'];
  /** The motion of a clip that is put in by hand. */
  zoom: InsertZoom;
  /** Where the tool would put inserts, drawn on the lane while it is empty; null for nothing. */
  places: TimelineProps['places'];
  /** The tool's own tab. `foot` stands under the clips too: it is the step the tool offers next. */
  panel: {
    label: string;
    icon: LucideIcon;
    /** `toClips` opens the clips' tab. */
    content(toClips: () => void): ReactNode;
    foot: ReactNode;
  };
  /** Stands where the picture will be while there is no video. */
  start: ReactNode;
  /**
   * The tool's export, at the end of the bar (an ExportPopover). An element and not a model:
   * how far a video is changes every second, and nothing here is drawn again for that.
   */
  exporting: ReactNode;
  /** Null where the tool has no music (a finished video keeps its own sound): no lane for it. */
  onPickMusic: (() => void) | null;
  /** Listens to the video anew when its words came from elsewhere; null when it cannot. */
  onListenAgain: (() => void) | null;
  /** The space it is open in and the visit, for what the editor itself asks the model. */
  asks: { teamId: string; flow: string };
  /** Told of every settled edit. Opening a montage is not one. */
  onKeep(kept: KeptMontage): void;
}

export function MontageEditor({
  name,
  onRename,
  onBack,
  nameRef,
  saved,
  onRetry,
  shown,
  place,
  covered,
  montage,
  outside,
  onMainFiles,
  video,
  pool,
  hookGapMs,
  wishBlur,
  zoom,
  places,
  panel,
  start,
  exporting,
  onPickMusic,
  onListenAgain,
  asks,
  onKeep
}: MontageEditorProps) {
  const { t, language: locale } = useI18n();
  const { push } = useToasts();
  const { revision } = useTeam();
  const { media, saved: savedDocs } = outside;
  const { doc, docs, kept: all, index, live } = montage;
  const { key: mainKey, heard, burned, doubts } = video;
  const finished = burned !== undefined;

  // ------------------------------------------------------------ the files

  const files = useMemo(() => filesOf(mainKey, all), [mainKey, all]);
  const facts = useFactsOf(media, files);

  // The space is asked about the files when the project opens and whenever the space changes:
  // a file that is gone is marked on the timeline, one that was replaced is read again.
  const filesNow = useRef(files);
  filesNow.current = files;
  useEffect(() => {
    const controller = new AbortController();
    void media.refresh(filesNow.current, controller.signal);
    return () => controller.abort();
  }, [media, revision, mainKey]);

  // ------------------------------------------------------------ what is kept

  // The variations that are not shown are kept with the others.
  const kept = useRef<{ docs: readonly MontageDoc[]; index: number }>({ docs: all, index });
  const unkept = useRef<(() => void) | null>(null);
  useEffect(() => {
    const keep = () => {
      unkept.current = null;
      const before = kept.current;
      if (
        index === before.index &&
        all.length === before.docs.length &&
        all.every((entry, at) => entry === before.docs[at])
      )
        return;
      kept.current = { docs: all, index };
      const docs = savedDocs(all);
      const known = filesOf(mainKey, docs).flatMap(key => media.facts(key) ?? []);
      onKeep({ docs, index, facts: known });
    };
    if (live) unkept.current = keep;
    else keep();
  }, [all, index, live, facts, onKeep, savedDocs, media, mainKey]);
  // A line still being typed when the screen closes is kept too (a layout effect: it ends
  // before the project's session does).
  useLayoutEffect(() => () => unkept.current?.(), []);

  // ------------------------------------------------------------ the picture

  const [player, setPlayer] = useState<MontagePlayer | null>(null);
  useEffect(() => {
    const made = createMontagePlayer(media);
    if (place.current > 0) made.seek(place.current);
    setPlayer(made);
    return () => {
      place.current = made.now();
      made.dispose();
    };
  }, [media, place]);
  useEffect(() => {
    if (!shown) player?.pause();
  }, [shown, player]);

  const main = useFacts(media, mainKey);
  const poster = useTile(media, mainKey);
  const totalMs = heard?.durationMs ?? main?.durationMs ?? 0;
  const width = heard?.width ?? main?.width ?? 0;
  const height = heard?.height ?? main?.height ?? 0;
  const words = heard?.words ?? NO_WORDS;
  const language = heard?.language ?? null;

  const context = useMemo<MontageContext>(() => {
    const known = new Map(facts.map(entry => [entry.key, entry]));
    const clips = pool.clips.map(insertClipOf);
    return {
      totalMs,
      facts: key => known.get(key) ?? media.facts(key),
      clips,
      hooks: insertHookPool(pool.hooks.map(insertClipOf), clips),
      music: pool.music.map(insertClipOf),
      hookGapMs,
      zoom,
      wishBlur
    };
  }, [totalMs, facts, media, pool.clips, pool.hooks, pool.music, hookGapMs, zoom, wishBlur]);

  const source = useMemo(
    () =>
      previewSourceOf(doc, {
        main: mainKey,
        totalMs,
        width,
        height,
        words,
        language,
        burned,
        facts: context.facts
      }),
    [doc, mainKey, totalMs, width, height, words, language, burned, context]
  );
  const phrases = useMemo(
    () => captionCues(fixedWords(words, doc.captionFixes), 'classic'),
    [words, doc.captionFixes]
  );
  const picture = useRef<HTMLDivElement>(null);
  const ratio = width && height ? width / height : USUAL_RATIO;
  const compare = useCompare(player, picture, ratio, finished);
  const comparing = compare.view !== 'after';
  const compareSwitch = finished && (
    <CompareSwitch compare={compare} disabled={!doc.placements.length && !doc.hook} />
  );

  // ------------------------------------------------------------ the captions' lines

  // A line written over the recognised one is written in every variation: the speech is the same.
  const { editAll } = montage;
  const writeCaption = useCallback<CaptionListProps['onText']>(
    (startMs, endMs, text) => {
      editAll(current => {
        const fixes = withCaptionFix(words, current.captionFixes, startMs, endMs, text);
        return fixes === current.captionFixes ? current : { ...current, captionFixes: fixes };
      });
    },
    [editAll, words]
  );
  const [captionFocus, setCaptionFocus] = useState<CaptionFocus | null>(null);

  // ------------------------------------------------------------ the clips

  const editing = useEditing({ montage, context, clock: player });
  const { selection, group } = editing;
  // A phrase on the lane seeks the playhead to its start and selects the captions: the list then
  // stands on that line.
  const selectFromTimeline = useCallback(
    (target: MontageSelection) => {
      editing.select(target);
      if (target !== 'captions' || !player) return;
      const now = player.now();
      const line = captionTexts(words, doc.captionFixes).find(
        entry => entry.startMs <= now && now < entry.untilMs
      );
      if (line) setCaptionFocus({ startMs: line.startMs });
    },
    [editing, player, words, doc.captionFixes]
  );
  /** Two videos are compared at the insert that was pressed: again, and also while they play. */
  const goToInsert = (target: MontageBlock) => {
    const span = player && comparing ? spanOf(doc, target, context.facts) : null;
    if (span && player && (player.now() < span.startMs || player.now() >= span.endMs))
      player.seek(span.startMs);
  };
  const [tab, setTab] = useState<'tool' | 'clips'>('tool');
  // The button that leads to the clips goes with its tab: the focus goes on to the one it opened.
  const strip = useRef<HTMLDivElement>(null);
  const led = useRef(false);
  const toClips = useCallback(() => {
    led.current = true;
    setTab('clips');
  }, []);
  useLayoutEffect(() => {
    if (!led.current) return;
    led.current = false;
    strip.current?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')?.focus();
  }, [tab]);
  const [clipDrag] = useState(createClipDrag);

  const own = useMemo(() => {
    const picked = new Set([...pool.clips, ...pool.hooks].map(entry => entry.key));
    return outside.clips.filter(entry => !picked.has(entry.key));
  }, [outside.clips, pool.clips, pool.hooks]);
  const pooled = useMemo<readonly ClipFacts[]>(() => {
    if (selection !== 'hook') return pool.clips;
    const own = pool.hooks.map(entry => ({ ...entry, folder: pool.hooksTitle }));
    const seen = new Set(own.map(entry => entry.key));
    return [...own, ...pool.clips.filter(entry => !seen.has(entry.key))];
  }, [pool.clips, pool.hooks, pool.hooksTitle, selection]);
  // The heading is this language's word; the document keeps the folder's own name.
  const clips = useMemo(
    () => [...own.map(entry => ({ ...entry, folder: t('launchCreativeComputer') })), ...pooled],
    [own, pooled, t]
  );
  const used = useMemo(() => new Set(filesOf(null, [doc])), [doc]);
  const inUse =
    (typeof selection === 'number'
      ? doc.placements.find(item => item.slotIndex === selection)?.clipKey
      : selection === 'hook'
        ? doc.hook?.clipKey
        : null) ?? null;
  const pick = (key: string) => {
    const clip = [...own, ...pooled].find(entry => entry.key === key);
    if (!clip) return;
    outside.into(key, doc, montage.index);
    editing.put(insertClipOf(clip));
  };

  // ------------------------------------------------------------ videos from the computer

  // Reading a file takes a moment: what it is laid into is what stands there by then.
  const latest = useRef({ montage, context, editing });
  latest.current = { montage, context, editing };
  const released = usePointerRelease();
  const takeFiles = useCallback(
    async (
      files: readonly File[],
      over: 'hook' | number | null,
      atMs: number,
      variation = latest.current.montage.index
    ) => {
      // A block held at the moment goes on from the document of its start: the files wait for it.
      const read = await outside.read(files, released);
      if (!read.length) return;
      const now = latest.current;
      // It goes where it was let go, whatever variation is looked at by now.
      const index = Math.min(variation, now.montage.docs.length - 1);
      if (index !== now.montage.index) now.montage.show(index);
      const before = now.montage.snapshot()[index] ?? now.montage.doc;
      const {
        doc: next,
        target,
        laid,
        refused
      } = layFiles(before, read.map(insertClipOf), over, atMs, now.context);
      if (target !== null) {
        for (const { clip } of laid) outside.into(clip.key, before, index);
        now.montage.edit(() => next);
        now.editing.select(target, next);
      }
      for (const clip of read) {
        const places = laid.filter(entry => entry.clip.key === clip.key);
        if (!places.length) outside.forget(clip);
        for (const place of places)
          outside.keep(clip, file => void takeFiles([file], place.over, place.atMs, index));
      }
      const short = refused.find(({ why }) => why === 'short');
      if (short) {
        const { length } = timelineWords(locale);
        push({
          tone: 'warning',
          text: t('montageFileShort', {
            // Told apart also when they differ by less than is shown.
            length: length({ startMs: 0, endMs: Math.floor(short.haveMs / 100) * 100 }),
            need: length({ startMs: 0, endMs: Math.ceil(short.needMs / 100) * 100 })
          })
        });
      }
      if (refused.some(({ why }) => why === 'room'))
        push({ tone: 'info', text: t('montageNoRoom') });
    },
    [outside, push, t, locale, released]
  );
  /** Where a press on a clip's tile would put it. */
  const takeHere = (files: readonly File[]) => {
    const atMs = player?.now() ?? 0;
    const under = doc.placements.find(item => atMs >= item.startMs && atMs < item.endMs);
    const over =
      typeof selection === 'number' || selection === 'hook'
        ? selection
        : (under?.slotIndex ?? null);
    void takeFiles(files, over, atMs);
  };
  const heldFiles = useRef<File[]>([]);
  useFileDrop({
    inside: strip,
    drag: clipDrag,
    active: shown,
    covered,
    chosen: mainKey !== null,
    ready: totalMs > 0,
    onHeld: files => {
      heldFiles.current = files;
    },
    onBlocked: () => push({ tone: 'info', text: t('montageNoRoom') }),
    onPanel: files => {
      setTab('clips');
      takeHere(files);
    },
    onStage: files => {
      const atMs = player?.now() ?? 0;
      const seen = doc.placements.find(item => atMs >= item.startMs && atMs < item.endMs);
      const over = doc.hook && atMs < doc.hook.durationMs ? 'hook' : (seen?.slotIndex ?? null);
      void takeFiles(files, over, atMs);
    },
    onMain: onMainFiles
  });
  const uploading = useCallback(
    () => outside.waits(montage.docs) ?? outside.bringing(),
    [outside, montage.docs]
  );

  // ------------------------------------------------------------ the screen

  const { label: toolLabel, icon: ToolIcon } = panel;
  // Kept between renders: the strip measures itself on every one of its own.
  const tabs = useMemo(() => {
    const icon = (Glyph: LucideIcon) => (
      <Glyph size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
    );
    return (
      <div ref={strip} className="montage-panel-tabs">
        <Tabs
          size="sm"
          label={t('montagePanel')}
          value={tab}
          onChange={setTab}
          items={[
            { id: 'tool', label: toolLabel, icon: icon(ToolIcon) },
            { id: 'clips', label: t('montageClips'), icon: icon(Film) }
          ]}
        />
      </div>
    );
  }, [t, tab, toolLabel, ToolIcon]);

  return (
    <MontageFrame
      label={name}
      shown={shown}
      bar={
        <MontageBar
          name={name}
          onRename={onRename}
          onBack={onBack}
          variations={montage.made ? docs.length : 0}
          index={index}
          onVariation={next => {
            editing.select(null);
            montage.show(next);
          }}
          unsaved={saved === 'failed'}
          onSave={onRetry}
          exportSlot={exporting}
          nameRef={nameRef}
        />
      }
      panel={
        <>
          {tabs}
          {tab === 'tool' ? (
            panel.content(toClips)
          ) : (
            <>
              <ClipsPanel
                clips={clips}
                used={used}
                current={inUse}
                // The folder as it is called now: the plan may have known it by another name.
                first={clips.find(clip => clip.key === inUse)?.folder ?? null}
                library={media}
                loading={pool.loading}
                themes={pool.themes}
                empty={pool.empty}
                onPick={pick}
                onFiles={takeHere}
                drag={clipDrag}
              />
              {panel.foot}
            </>
          )}
        </>
      }
      stage={
        !mainKey ? (
          <div className="montage-canvas">
            {start}
            <UploadNote library={media} percent={uploading} />
          </div>
        ) : (
          player && (
            <>
              <Preview
                player={player}
                source={source}
                ratio={ratio}
                label={t(compare.view === 'before' ? 'catalogReinsertBefore' : 'insertsMontage')}
                poster={poster}
                picture={picture}
                side={compare.view === 'side'}
              >
                {compare.view === 'side' && <CompareSides player={player} poster={poster} />}
                <FrameBox
                  clock={player}
                  overlays={source.overlays}
                  selection={group.length || compare.view === 'before' ? null : selection}
                  onSelect={editing.select}
                  edit={montage.edit}
                  settle={montage.settle}
                  ratio={ratio}
                  nameOf={key => media.facts(key)?.name ?? ''}
                />
                <UploadNote library={media} percent={uploading} />
              </Preview>
              <Transport
                clock={player}
                totalMs={totalMs}
                picture={picture}
                disabled={!(totalMs > 0)}
                speech={{
                  ...asks,
                  words: heard?.words ?? null,
                  fixes: doc.captionFixes,
                  language
                }}
              >
                {!compare.narrow && compareSwitch}
              </Transport>
              {compare.narrow && compareSwitch}
            </>
          )
        )
      }
      inspectorOnDemand={finished}
      inspector={
        player &&
        inspectorShows(doc, selection, finished) && (
          <Inspector
            doc={doc}
            selection={selection}
            group={group}
            onSelectAll={editing.selectAll}
            context={context}
            library={media}
            edit={montage.edit}
            settle={montage.settle}
            onListenAgain={onListenAgain}
            onReplace={target => (target === 'music' ? onPickMusic?.() : setTab('clips'))}
            onReroll={editing.reroll}
            words={words}
            clock={player}
            captionFocus={captionFocus}
            onCaptionText={writeCaption}
            finished={finished}
          />
        )
      }
      timeline={
        player && (
          <Timeline
            doc={doc}
            totalMs={totalMs}
            mainKey={mainKey}
            phrases={phrases}
            finished={finished}
            doubts={doubts}
            places={doc.placements.length === 0 ? places : null}
            context={context}
            library={media}
            clock={player}
            selection={selection}
            onSelect={selectFromTimeline}
            onPress={goToInsert}
            group={group}
            onPick={editing.pick}
            onSelectAll={editing.selectAll}
            edit={montage.edit}
            settle={montage.settle}
            actions={{
              canUndo: montage.canUndo,
              canRedo: montage.canRedo,
              undo: montage.undo,
              redo: montage.redo,
              reroll: editing.reroll,
              remove: editing.remove,
              split: editing.split,
              duplicate: editing.duplicate,
              replace: target => (target === 'music' ? onPickMusic?.() : setTab('clips')),
              clipOf: key => {
                if (key === FILE_DRAG_KEY) return FILE_DRAG_CLIP;
                const clip = [...own, ...pool.clips, ...pool.hooks].find(
                  entry => entry.key === key
                );
                return clip ? insertClipOf(clip) : null;
              },
              dropClip: (clip, over, atMs) => {
                if (clip.key === FILE_DRAG_KEY)
                  return void takeFiles(heldFiles.current, over, atMs);
                outside.into(clip.key, doc, montage.index);
                editing.drop(clip, over, atMs);
              },
              addMusic: onPickMusic
            }}
            clipDrag={clipDrag}
            active={shown && !covered}
          />
        )
      }
    />
  );
}
