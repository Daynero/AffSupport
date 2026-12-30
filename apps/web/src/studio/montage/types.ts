/**
 * The montage's contracts (087): what a document holds, and what the clock and the media
 * library promise. The preview, the timeline, the panels and the tools meet here and nowhere
 * else, so each can be written, tested and replaced alone.
 *
 * A tool (auto inserts is the first) never draws the montage: it returns documents. The frame,
 * the timeline, the preview, the history and the export come with them for free.
 */

import type {
  BurnedCaptions,
  CaptionCue,
  CaptionFix,
  DrawnCaptionStyle,
  InsertCaptionLayout,
  InsertCaptionStyle,
  InsertClipHints,
  InsertFrame,
  InsertPlacement
} from '@video-compressor/shared';
import type { Peaks } from '../media/peaks';

/** A file or a folder the person chose in the space. */
export interface Picked {
  id: string;
  name: string;
}

// ---------------------------------------------------------------- the document

/** Lanes without their sound, and the inserts lane left out of the picture. */
export interface MontageTracks {
  voiceMuted: boolean;
  insertsMuted: boolean;
  musicMuted: boolean;
  insertsHidden: boolean;
}

/** A clip over the video's first `durationMs`; the voiceover is heard under it. */
export interface MontageHook {
  clipKey: string;
  durationMs: number;
  /** Where in its clip it starts. */
  offsetMs: number;
  /** Its own sound as plain gain; 1 when absent. */
  volume?: number;
  /** Where it stands in the picture; absent, it fills the frame. */
  frame?: InsertFrame;
  /** How blurred it is, a whole percent from 1 to 100; absent, it is not. */
  blur?: number;
  /** How much of it stays without the words of the wish; absent, all of it. */
  blurOwn?: number;
}

/** A track under the whole video, from `offsetMs` of its file, repeated to the end. */
export interface MontageMusic {
  clipKey: string;
  offsetMs: number;
}

/**
 * One variation: everything an edit can change and an export is made from. Plain data, never
 * changed in place; document.ts holds the operations.
 */
export interface MontageDoc {
  placements: readonly InsertPlacement[];
  hook: MontageHook | null;
  /** The line written over the hook; empty for none. */
  hookText: string;
  music: MontageMusic | null;
  /** Plain gain, 0 to `INSERT_VOLUME_MAX`; a muted lane keeps its value. */
  voiceVolume: number;
  musicVolume: number;
  captions: InsertCaptionStyle;
  captionLayout: InsertCaptionLayout;
  /** Lines the person wrote over the recognised ones; absent in a project made before. */
  captionFixes?: readonly CaptionFix[];
  tracks: MontageTracks;
  /**
   * The clips the person blurred, inserts and hooks alike, of which no copy that blurred is laid
   * now: one that comes back is hidden again (`laidIn`).
   */
  hidden?: readonly HiddenClip[];
  /** How blurred the hook taken out was, percent: the next one is so too, whichever its clip. */
  hiddenHook?: number;
}

export type HiddenClip = Pick<InsertPlacement, 'clipKey' | 'folder' | 'blur'>;

/** What the person has taken hold of: an insert by its slot, or one of the single things. */
export type MontageSelection = number | 'hook' | 'music' | 'captions' | null;

/** What can be taken hold of together with others: an insert, or the hook. */
export type MontageBlock = number | 'hook';

/** What a volume line belongs to. */
export type MontageVolumeTarget = number | 'hook' | 'voice' | 'music';

/**
 * Changes the document. `live` while a pointer is still down: the document follows, and the
 * whole drag becomes one step to undo when `settle` is called.
 */
export type MontageEdit = (change: (doc: MontageDoc) => MontageDoc, live?: boolean) => void;

/** The variations and the one on screen. */
export interface MontageModel {
  /** One per variation. Before the tool made any there is one, with the captions and no inserts. */
  docs: readonly MontageDoc[];
  index: number;
  show(index: number): void;
  doc: MontageDoc;
  /** There is a montage: the tool made one, or the person laid something over the video. */
  made: boolean;
  edit: MontageEdit;
  settle(): void;
  canUndo: boolean;
  canRedo: boolean;
  undo(): void;
  redo(): void;
}

// ---------------------------------------------------------------- the clock

/**
 * The montage's time. It is not React state: while playing it moves sixty times a second, and
 * whoever shows it (the playhead, the counter) writes it to the page from `subscribe`.
 */
export interface MontageClock {
  /** The finished video's time, in ms. */
  now(): number;
  playing(): boolean;
  /** Told on every frame while playing, on every seek, and when playing starts or stops. */
  subscribe(listener: () => void): () => void;
  seek(ms: number): void;
  /** From the start again when it stands at the end. */
  play(): void;
  pause(): void;
}

// ---------------------------------------------------------------- the media

/** What the montage knows about one file of the space. */
export interface ClipFacts {
  key: string;
  /** The address of its bytes; another one means the file was replaced. */
  contentId: string | null;
  name: string;
  /** The folder as the plan names it (`distinctFolderNames`). */
  folder: string;
  durationMs: number;
  width: number | null;
  height: number | null;
  /** How much of the file, from its start, its sprite's frames cover; absent: all of it. */
  spriteSpanMs?: number;
  hints?: InsertClipHints;
  /** The space no longer has it: its block says so, and the rest of the montage goes on. */
  gone?: true;
  /** The space of the team it lies in, when that is not the montage's own. */
  space?: string;
}

/** The themes of a clip's folder: which one it is in, and the way into another. */
export interface ClipThemes {
  themes: readonly { id: string; name: string; family: string }[];
  /** Null: it is in none of them. */
  theme: string | null;
  move(theme: string | null): void;
}

/** A file's frames in one picture: `frames` of them, `columns` in a row, evenly over its length. */
export interface ClipSprite {
  url: string;
  columns: number;
  rows: number;
  frames: number;
  /** Width over height of one frame. */
  aspect: number;
  durationMs: number;
  /**
   * The stretch from the start that the frames spread over (a clip that ends on a held still
   * has them over its moving part only); absent: `durationMs`. After it, the last frame stands.
   */
  spanMs?: number;
}

/**
 * The one owner of the files a montage draws from: addresses, the read grant, frames, sound
 * peaks. Nothing else builds an address or measures a file.
 *
 * Every answer is the same object until it changes, so a component can read one of them with
 * `useSyncExternalStore(library.subscribe, () => library.sprite(key))` and is drawn again only
 * when its own file did.
 */
export interface MediaLibrary {
  facts(key: string): ClipFacts | null;
  /**
   * Where a player takes the file from: the copy held here, or the space's streaming address
   * with the grant in use now; null for a file it does not know.
   */
  url(key: string): string | null;
  /**
   * The files that will be played, the soonest first. They are read whole ahead of time, so a
   * joint and a seek wait for no network; `subscribe` tells when a copy has come.
   */
  hold(files: readonly HeldFile[]): void;
  /**
   * The file's still picture, for a tile: of any file of the space, one the montage knows or a
   * finished video. Null until it is loaded, and when the space has none.
   */
  tile(key: string): string | null;
  /** The file's frames; asking starts the loading, null until then and when there are none. */
  sprite(key: string): ClipSprite | null;
  /** The file's sound, read once and kept; null when it has none or cannot be read. */
  peaks(key: string): Promise<Peaks | null>;
  /** A player was refused: takes a fresh grant, after which `url` answers with it. */
  renew(): Promise<void>;
  /** How much of a file from this computer has been sent, 0 to 1; null when none is on its way. */
  sending?(key: string): number | null;
  subscribe(listener: () => void): () => void;
}

export interface HeldFile {
  key: string;
  /** A larger file is not worth holding: it is streamed. */
  maxBytes: number;
  /** Kept when it is here, but not read now. */
  later?: boolean;
}

/** The library as the tool that fills it sees it; the montage itself only reads. */
export interface SpaceMedia extends MediaLibrary {
  /** What was read elsewhere: a folder, a saved project. Later facts replace earlier ones. */
  remember(facts: readonly ClipFacts[]): void;
  /**
   * Looks these files up again in the space: the ones that are gone are marked, the ones that
   * were replaced get the new file's facts, the unknown ones are learned. Never throws: what
   * could not be read stays as it was.
   */
  refresh(keys: readonly string[], signal?: AbortSignal): Promise<void>;
  dispose(): void;
}

// ---------------------------------------------------------------- the preview

/** A clip laid over the main video for a while: an insert, or the hook. */
export interface PreviewOverlay {
  /** Stays the same while the overlay is the same one, whatever is edited about it. */
  id: string;
  key: string;
  startMs: number;
  endMs: number;
  /** Where in its file it starts. */
  offsetMs: number;
  zoom: InsertPlacement['zoom'];
  /** Plain gain, the lane's mute already counted in. */
  volume: number;
  /** Where the clip stands in the picture; absent, it fills the frame. */
  frame?: InsertFrame;
  /** How blurred it is, percent (`insertBlurShare`); absent, it is not. */
  blur?: number;
}

/** Everything the preview plays, in the finished video's time (document.ts `previewSourceOf`). */
export interface PreviewSource {
  totalMs: number;
  /** The main video's file; null while there is none. */
  main: string | null;
  /** In time order, never over one another. */
  overlays: readonly PreviewOverlay[];
  music: { key: string; offsetMs: number; durationMs: number; volume: number } | null;
  voiceVolume: number;
  captions: {
    cues: readonly CaptionCue[];
    style: DrawnCaptionStyle;
    layout: InsertCaptionLayout;
    /** The finished picture's size; the captions are drawn at it. */
    width: number;
    height: number;
  } | null;
  /**
   * Set (even to null) when the main video is a finished one with its captions burned in: the
   * player draws them over every insert. Left out for an ordinary montage.
   */
  burned?: BurnedCaptions | null;
}

/**
 * The players and the clock in one: it owns every media element, and React only gives it a
 * place in the page and what to play.
 */
export interface MontagePlayer extends MontageClock {
  /** Puts the picture into `host`; the answer takes it out again. */
  mount(host: HTMLElement): () => void;
  /** What to play from now on. The moment stays, and what did not change is not loaded again. */
  load(source: PreviewSource): void;
  /**
   * The main video alone, with its own sound: everything laid over it runs on unseen and unheard,
   * so there and back is at the same moment and nothing is loaded again.
   */
  showOriginal(on: boolean): void;
  /** Draws every frame of the main video on `canvas` too; the answer stops it. */
  mirror(canvas: HTMLCanvasElement): () => void;
  dispose(): void;
}
