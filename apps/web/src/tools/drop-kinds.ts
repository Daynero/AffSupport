import { AudioLines, Combine, Eye, PenLine, Shrink, SlidersHorizontal } from 'lucide-react';
import {
  fileCountKey,
  landingCountKey,
  type Language,
  type Translate,
  type TranslationKey
} from '../i18n';

/** What a tool takes from the file manager, and what its page says while the files are held over it. */
export interface DropKind {
  icon: typeof Shrink;
  /** "Release to compress". */
  title: TranslationKey;
  /** What the tool wants, said when nothing that was dropped fits. */
  refusal: TranslationKey;
  /** The browser tells the type before the drop, and not for every file. */
  mime: RegExp;
  name: RegExp;
  folders?: boolean;
  /**
   * Files a part of the page takes and the page itself does not: the pictures of the start and
   * the end. While that part is open they are not a mistake, and nothing is shown over it.
   */
  part?: DropPart;
  count: ((language: Language, count: number) => TranslationKey) | null;
}

export interface DropPart {
  mime: RegExp;
  /** Where on the tool's page they go. */
  place: string;
  /** Said when they are let go past it. */
  elsewhere: TranslationKey;
}

/** The galleries of the start and the end (components/ImageEmbeddingSection.tsx). */
const SCREENS: DropPart = {
  mime: /^image\/(png|jpe?g|webp)$/iu,
  place: '.image-drop-wrapper',
  elsewhere: 'pageDropScreensElsewhere'
};

export type DropTool =
  'compressor' | 'stitcher' | 'transcription' | 'landing' | 'landingPreview' | 'landingEditor';

/** Matches no file: the tool takes folders only. */
const NOTHING = /(?!)/u;

export const DROP_KINDS: Record<DropTool, DropKind> = {
  compressor: {
    icon: Shrink,
    title: 'pageDropCompressor',
    refusal: 'pageDropCompressorRefusal',
    mime: /^video\//iu,
    // The agent's own list (queue/queue.ts, SUPPORTED_VIDEO_EXTENSIONS).
    name: /\.(mp4|mov|m4v|mkv|webm|avi|mpe?g|m2?ts)$/iu,
    part: SCREENS,
    count: fileCountKey
  },
  stitcher: {
    icon: Combine,
    title: 'pageDropStitcher',
    refusal: 'pageDropStitcherRefusal',
    mime: /^video\/(mp4|quicktime|x-m4v)$/iu,
    name: /\.(mp4|mov|m4v)$/iu,
    part: SCREENS,
    count: fileCountKey
  },
  transcription: {
    icon: AudioLines,
    title: 'pageDropTranscription',
    refusal: 'pageDropTranscriptionRefusal',
    mime: /^(video|audio)\/|^application\/ogg$/iu,
    // The agent's own list (transcription/media.ts).
    name: /\.(mp4|m4v|mov|mkv|webm|avi|wmv|flv|mpe?g|mp3|m4a|aac|wav|flac|og[ga]|opus|wma|aiff?)$/iu,
    count: fileCountKey
  },
  landing: {
    icon: SlidersHorizontal,
    title: 'pageDropLanding',
    refusal: 'pageDropLandingRefusal',
    mime: /zip/iu,
    name: /\.zip$/iu,
    folders: true,
    count: landingCountKey
  },
  // The agent opens a folder, not an archive (landing-preview/catalog.ts, openRoot).
  // One folder holds many landings: how many files are held says nothing about them.
  landingPreview: {
    icon: Eye,
    title: 'pageDropPreview',
    refusal: 'pageDropPreviewRefusal',
    mime: NOTHING,
    name: NOTHING,
    folders: true,
    count: null
  },
  // One landing at a time, so there is nothing to count.
  landingEditor: {
    icon: PenLine,
    title: 'landingEditorDropActive',
    refusal: 'landingEditorOnlyZip',
    mime: /zip/iu,
    name: /\.zip$/iu,
    folders: true,
    count: null
  }
};

/** A tool goes by its name; a place outside the tools brings a kind of its own. */
export const kindOf = (tool: DropTool | DropKind): DropKind =>
  typeof tool === 'string' ? DROP_KINDS[tool] : tool;

export interface HeldFiles {
  count: number;
  /** Every type is plainly another kind. One the browser cannot place is a maybe, answered after the drop. */
  refused: boolean;
}

/** Types that leave no doubt. A browser may call a good `.mts` or `.mkv` by a name of its own. */
const PLAIN_TYPES =
  /^(audio|font|image|text|video)\/|^application\/(json|msword|pdf|rtf|vnd\.|x?-?zip|x-zip)/iu;

/** All a browser says before the drop: how many files, and the types of some. */
export function heldFiles(data: DataTransfer | null, kind: DropKind): HeldFiles {
  const files = Array.from(data?.items ?? []).filter(item => item.kind === 'file');
  return {
    count: files.length,
    refused:
      files.length > 0 &&
      files.every(item => PLAIN_TYPES.test(item.type) && !kind.mime.test(item.type))
  };
}

/** Only files for a part of the page, and that part is open. `page` is the tool's own. */
export function forPart(data: DataTransfer | null, kind: DropKind, page: Element | null): boolean {
  const { part } = kind;
  if (!part || !page) return false;
  const files = Array.from(data?.items ?? []).filter(item => item.kind === 'file');
  if (!files.length || !files.every(item => part.mime.test(item.type))) return false;
  // A closed panel keeps its content in the page, only out of reach.
  return [...page.querySelectorAll(part.place)].some(place => !place.closest('[inert], [hidden]'));
}

const HAS_EXTENSION = /\.[a-z0-9]{1,5}$/iu;
const baseName = (path: string) => path.split(/[\\/]/u).filter(Boolean).at(-1) ?? path;

/**
 * Which of the dropped things the tool can take. A path without an extension is
 * most likely a folder: the agent, which can look at the disk, decides on it.
 */
export function sortDropped(kind: DropKind, files: readonly File[], folders: ReadonlySet<string>) {
  const fits = (file: File) =>
    folders.has(file.name) ? kind.folders === true : kind.name.test(file.name);
  const taken = files.filter(fits);
  return {
    files: taken,
    skipped: files.length - taken.length,
    // Not every browser lists a folder among the files; it is among the entries in all of them.
    any: taken.length > 0 || (kind.folders === true && folders.size > 0)
  };
}

export function sortDroppedPaths(
  kind: DropKind,
  paths: readonly string[],
  folders: ReadonlySet<string>
) {
  const fits = (path: string) => {
    const name = baseName(path);
    if (folders.has(name)) return kind.folders === true;
    return kind.name.test(name) || !HAS_EXTENSION.test(name);
  };
  return { paths: paths.filter(fits), skipped: paths.filter(path => !fits(path)).length };
}

/** The names of the folders in a drop. Only readable while the drop event is being handled. */
export function droppedFolders(data: DataTransfer): Set<string> {
  return new Set(
    Array.from(data.items ?? []).flatMap(item => {
      const entry = item.webkitGetAsEntry?.();
      return entry?.isDirectory ? [entry.name] : [];
    })
  );
}

export function skippedMessage(kind: DropKind, count: number, t: Translate): string {
  return t('pageDropSkipped', { count, reason: t(kind.refusal) });
}
