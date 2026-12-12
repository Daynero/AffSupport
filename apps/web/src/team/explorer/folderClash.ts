/**
 * A dropped folder whose name the destination already has (owner, 2026-12-04).
 *
 * The second drop of the same folder used to pour itself into the first one
 * and then ask about every file inside — the person never got to say "keep
 * both folders". Now the folder is asked about once, as a folder: keep both
 * (the new one arrives as "Name (2)"), merge into the one already here (the
 * old behaviour, with its per-file questions), or skip it.
 */

import type { LocalManifest } from './localManifest';
import { catalogNameKey } from './catalogPostcondition';

const MAX_SUFFIX = 99;

/** The names a "keep both" for `name` may take, in the order they are tried. */
export function keepBothCandidates(name: string): string[] {
  const names: string[] = [];
  for (let n = 2; n <= MAX_SUFFIX; n += 1) names.push(`${name} (${n})`);
  return names;
}

/** The first "Name (n)" that neither the destination nor this drop already uses. */
export function keepBothName(name: string, taken: ReadonlySet<string>): string {
  for (const candidate of keepBothCandidates(name)) {
    if (!taken.has(catalogNameKey(candidate))) return candidate;
  }
  return `${name} (${Date.now().toString(36)})`;
}

const underRoot = (relativePath: string, root: string) =>
  relativePath === root || relativePath.startsWith(`${root}/`);

/** The drop without one of its top-level folders. */
export function withoutRoot(manifest: LocalManifest, root: string): LocalManifest {
  const entries = manifest.entries.filter(entry => !underRoot(entry.relativePath, root));
  const files = entries.filter(entry => entry.kind === 'file');
  return {
    ...manifest,
    roots: manifest.roots.filter(item => !(item.kind === 'directory' && item.name === root)),
    entries,
    totalFiles: files.length,
    totalDirectories: entries.length - files.length,
    totalBytes: files.reduce((sum, entry) => sum + (entry.kind === 'file' ? entry.sizeBytes : 0), 0)
  };
}

/**
 * The drop with one top-level folder arriving under another name. Only the
 * paths move: the item keys stay, so the upload's own bookkeeping is the same.
 */
export function withRootRenamed(
  manifest: LocalManifest,
  root: string,
  name: string
): LocalManifest {
  return {
    ...manifest,
    roots: manifest.roots.map(item =>
      item.kind === 'directory' && item.name === root ? { ...item, name } : item
    ),
    entries: manifest.entries.map(entry =>
      underRoot(entry.relativePath, root)
        ? { ...entry, relativePath: name + entry.relativePath.slice(root.length) }
        : entry
    )
  };
}

/**
 * A file kept beside one of the same name in Soty storage (owner, 2026-12-04, found clicking
 * through next): the storage keeps both under one name, so "keep both" left two files the
 * person could not tell apart. The new one takes "name (2).ext", the first one free.
 */
export function keepBothFileCandidates(name: string): string[] {
  const dot = name.lastIndexOf('.');
  const base = dot > 0 ? name.slice(0, dot) : name;
  const extension = dot > 0 ? name.slice(dot) : '';
  return keepBothCandidates(base).map(candidate => candidate + extension);
}

export function keepBothFileName(name: string, taken: ReadonlySet<string>): string {
  for (const candidate of keepBothFileCandidates(name)) {
    if (!taken.has(catalogNameKey(candidate))) return candidate;
  }
  return keepBothName(name, taken);
}

/** The same bytes under the name they are kept beside the other file with. */
export function renamedFile(file: File, name: string): File {
  return new File([file], name, { type: file.type, lastModified: file.lastModified });
}
