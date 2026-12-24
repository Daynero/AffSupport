import type { KeyboardEvent } from 'react';
import type { Translate } from '../i18n';
import { Button, Spinner } from './ui/index';
import { Check, Plus, Upload, X } from 'lucide-react';
import { ICON_STROKE } from './icons';
import {
  droppedFolders,
  kindOf,
  skippedMessage,
  sortDropped,
  sortDroppedPaths,
  type DropKind,
  type DropTool
} from '../tools/drop-kinds';
import '../styles/tool-bench.lazy.css';
import { PageDrop } from '../tools/PageDrop';

/**
 * A tool's intake: the dashed zone is the invitation and the button, and the whole
 * page is the target (`PageDrop`) — a file let go beside the zone is not lost.
 *
 * On an empty page (`spacious`) it is a calm card in the middle; over a list it is the one
 * line «Add more». `FileList` carries the one into the other.
 */
export function DropZone({
  tool,
  disabled,
  importing,
  outcome,
  outcomeMessage,
  chooseFiles,
  addDroppedFiles,
  addDroppedFilePaths,
  onDropData,
  onSkipped,
  takeDrop,
  title,
  formats,
  importingLabel,
  secondaryAction,
  spacious,
  chooseLabel,
  t
}: {
  tool: DropTool | DropKind;
  disabled: boolean;
  importing: boolean;
  /** Confirmation flash after an import ('ok' | 'fail'). */
  outcome?: 'ok' | 'fail' | null;
  /** Failure text shown on the zone itself, in place of the default. */
  outcomeMessage?: string | null;
  chooseFiles: () => void;
  addDroppedFiles?: (files: File[]) => void;
  addDroppedFilePaths?: (paths: string[]) => void;
  /** When provided, the raw transfer is handed over (e.g. to read folders). */
  onDropData?: (data: DataTransfer) => void;
  /** Some of the dropped files do not fit the tool; the rest were taken. */
  onSkipped?: (message: string) => void;
  /** In place of all the above: the owner sorts the drop itself and says what it left out. */
  takeDrop?: (data: DataTransfer) => boolean | undefined;
  title?: string;
  formats?: string;
  importingLabel?: string;
  /**
   * A second way in, inside the zone rather than under it.
   *
   * The compressor needs one: clicking the zone opens a file dialog and that is the whole
   * story. A landing arrives as either an archive or a folder, and no system dialog offers
   * both at once — so the zone's click takes the archives and this takes the folders, without
   * a row of buttons growing underneath and turning the zone into a header for them.
   */
  secondaryAction?: { label: string; run: () => void; disabled?: boolean };
  /** Nothing on the page yet: the zone is the page, with its button inside. */
  spacious?: boolean;
  /** The word on that button, where «choose files» is not it. */
  chooseLabel?: string;
  t: Translate;
}) {
  const take = (data: DataTransfer) => {
    const kind = kindOf(tool);
    const report = (skipped: number) => skipped && onSkipped?.(skippedMessage(kind, skipped, t));
    const paths = onDropData || addDroppedFilePaths ? droppedFilePaths(data) : [];
    if (paths.length) {
      const fit = sortDroppedPaths(kind, paths, droppedFolders(data));
      if (!fit.paths.length) return false;
      if (onDropData) onDropData(data);
      else addDroppedFilePaths?.(fit.paths);
      report(fit.skipped);
      return true;
    }
    const fit = sortDropped(kind, droppedFiles(data.files), droppedFolders(data));
    if (!fit.any) return false;
    if (onDropData) onDropData(data);
    else addDroppedFiles?.(fit.files);
    report(fit.skipped);
    return true;
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (disabled || !['Enter', ' '].includes(event.key)) return;
    event.preventDefault();
    chooseFiles();
  };

  const second = secondaryAction && (
    <Button
      color="neutral"
      variant="outline"
      size={spacious ? 'md' : 'sm'}
      className="drop-zone-secondary"
      disabled={disabled || secondaryAction.disabled}
      onClick={() => secondaryAction.run()}
    >
      {secondaryAction.label}
    </Button>
  );

  const invitation = title ?? t('dropTitle');
  const more = !spacious && !outcome && !importing;
  const said =
    outcome === 'ok'
      ? t('dropOutcomeOk')
      : outcome === 'fail'
        ? (outcomeMessage ?? t('dropOutcomeFail'))
        : importing
          ? (importingLabel ?? t('importingFiles'))
          : more
            ? t('dropAddMore')
            : invitation;
  const Glyph = outcome === 'ok' ? Check : outcome === 'fail' ? X : more ? Plus : Upload;
  return (
    <div
      className={`drop-zone ${spacious ? 'is-spacious' : ''} ${disabled ? 'is-disabled' : ''} ${outcome === 'ok' ? 'is-ok' : outcome === 'fail' ? 'is-fail' : ''}`}
      role="button"
      tabIndex={disabled ? -1 : 0}
      aria-disabled={disabled}
      aria-label={more ? `${said}. ${invitation}` : said}
      onClick={() => !disabled && chooseFiles()}
      onKeyDown={onKeyDown}
    >
      <PageDrop tool={tool} disabled={disabled} take={takeDrop ?? take} />
      <span className="drop-icon" aria-hidden="true">
        {importing && !outcome ? <Spinner size="sm" /> : <Glyph strokeWidth={ICON_STROKE} />}
      </span>
      <div>
        <strong>{said}</strong>
        <span>{formats ?? t('dropFormats')}</span>
      </div>
      {/* The inventory's button keeps the press to itself (React Aria stops the click and the
          keys), so the zone's own dialog does not open under these. */}
      {spacious ? (
        <div className="drop-zone-actions">
          <Button color="primary" disabled={disabled} onClick={chooseFiles}>
            {chooseLabel ?? t('chooseFiles')}
          </Button>
          {second}
        </div>
      ) : (
        second
      )}
    </div>
  );
}

export function droppedFiles(files: ArrayLike<File>): File[] {
  return Array.from(files);
}

/**
 * A dropped folder described by its name plus one sample file inside it — enough for the agent to
 * find the folder back on disk when the browser refuses to expose its absolute path.
 */
export interface DroppedFolderSample {
  folderName: string;
  /** Sample file's path relative to the dropped folder, POSIX separators. */
  relPath: string;
  fileName: string;
  size: number;
  lastModified: number;
}

/**
 * Synchronously grab the first dropped directory entry. MUST be called inside the drop handler:
 * `webkitGetAsEntry()` is only valid for the duration of the event, though the returned entry stays
 * usable afterwards for the async read in {@link sampleDroppedFolder}.
 */
export function firstDroppedDirectory(data: DataTransfer): FileSystemDirectoryEntry | null {
  const items = data.items ? Array.from(data.items) : [];
  for (const item of items) {
    const entry = item.webkitGetAsEntry ? item.webkitGetAsEntry() : null;
    if (entry?.isDirectory) return entry as FileSystemDirectoryEntry;
  }
  return null;
}

/**
 * Walk a dropped directory breadth-first to the first ordinary, non-empty file (skipping dotfiles
 * such as `.DS_Store`, which would match too many folders), and describe it as a
 * {@link DroppedFolderSample}. Returns `null` if the folder holds no usable sample file.
 */
export async function sampleDroppedFolder(
  dir: FileSystemDirectoryEntry
): Promise<DroppedFolderSample | null> {
  const queue: { entry: FileSystemEntry; rel: string }[] = [{ entry: dir, rel: '' }];
  let guard = 0;
  while (queue.length && guard++ < 10_000) {
    const { entry, rel } = queue.shift()!;
    if (entry.isFile) {
      if (entry.name.startsWith('.')) continue;
      const file = await entryToFile(entry as FileSystemFileEntry);
      if (file && file.size > 0) {
        return {
          folderName: dir.name,
          relPath: rel,
          fileName: file.name,
          size: file.size,
          lastModified: file.lastModified
        };
      }
    } else if (entry.isDirectory) {
      const children = await readAllEntries((entry as FileSystemDirectoryEntry).createReader());
      for (const child of children) {
        queue.push({ entry: child, rel: rel ? `${rel}/${child.name}` : child.name });
      }
    }
  }
  return null;
}

function entryToFile(entry: FileSystemFileEntry): Promise<File | null> {
  return new Promise(resolve => entry.file(resolve, () => resolve(null)));
}

function readAllEntries(reader: FileSystemDirectoryReader): Promise<FileSystemEntry[]> {
  const all: FileSystemEntry[] = [];
  return new Promise(resolve => {
    const step = () =>
      reader.readEntries(
        batch => {
          if (!batch.length) {
            resolve(all);
            return;
          }
          all.push(...batch);
          step();
        },
        () => resolve(all)
      );
    step();
  });
}

/** Extract Finder's source paths when the browser exposes the file URI list. */
export function droppedFilePaths(data: DataTransfer): string[] {
  let uriList: string;
  try {
    uriList = data.getData('text/uri-list');
  } catch {
    return [];
  }
  return uriList
    .split(/\r?\n/)
    .filter(value => value && !value.startsWith('#'))
    .flatMap(value => {
      try {
        const url = new URL(value);
        if (url.protocol !== 'file:' || (url.hostname && url.hostname !== 'localhost')) return [];
        const decoded = decodeURIComponent(url.pathname);
        // A file URL carries /C:/ on Windows; that slash is URL syntax, not
        // part of the drive path. Keep POSIX paths unchanged.
        return [/^\/[a-z]:\//iu.test(decoded) ? decoded.slice(1) : decoded];
      } catch {
        return [];
      }
    });
}
