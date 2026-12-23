import type { ProtoNav } from '../model';
import { ME } from '../model';
import { changeSpace, newId, record } from './store';
import type { FileItem, TrashItem } from './store';
import { say } from './toast';

/** A file's address: its folder stays in it, so the folder is what stands behind the file. */
export function fileSub(file: Pick<FileItem, 'id' | 'folder'>): string {
  return `${file.folder ?? ''}:${file.id}`;
}

export function readFileSub(sub: string | null): { folder: string | null; fileId: string | null } {
  if (!sub) return { folder: null, fileId: null };
  const at = sub.lastIndexOf(':');
  if (at < 0) return { folder: sub, fileId: null };
  return { folder: sub.slice(0, at) || null, fileId: sub.slice(at + 1) };
}

export function sizeOf(mb: number): string {
  return mb >= 1000
    ? `${(mb / 1000).toLocaleString('uk-UA', { maximumFractionDigits: 1 })} ГБ`
    : `${Math.max(1, Math.round(mb))} МБ`;
}

/** Only the names and the sizes are taken: the files themselves are never read or sent. */
export function addFiles(spaceId: string, folder: string | null, files: Iterable<File>): void {
  const added = [...files].map(file => ({
    id: newId('f'),
    name: file.name,
    mb: file.size / 1_000_000,
    folder,
    runs: 0,
    when: 'щойно',
    uploading: 0
  }));
  if (added.length === 0) return;
  changeSpace(spaceId, data => ({
    ...data,
    files: [...added, ...data.files],
    ...record(data, `Завантажено файли: ${added.length}`)
  }));
}

export function pickFiles(spaceId: string, folder: string | null): void {
  const input = document.createElement('input');
  input.type = 'file';
  input.multiple = true;
  input.addEventListener('change', () => addFiles(spaceId, folder, input.files ?? []));
  input.click();
}

export function restoreFiles(spaceId: string, ids: ReadonlyArray<string>): void {
  changeSpace(spaceId, data => {
    const back = data.trash
      .filter(item => ids.includes(item.id))
      .map(({ by: _by, removed: _removed, ...file }): FileItem => file);
    return {
      ...data,
      // A folder that is gone comes back with its file.
      folders: [
        ...data.folders,
        ...new Set(
          back.flatMap(file =>
            file.folder && !data.folders.includes(file.folder) ? [file.folder] : []
          )
        )
      ],
      files: [...back, ...data.files],
      trash: data.trash.filter(item => !ids.includes(item.id))
    };
  });
}

export function trashFile(nav: ProtoNav, file: FileItem): void {
  const { spaceId } = nav;
  changeSpace(spaceId, data => {
    const item: TrashItem = { ...file, uploading: undefined, by: ME.id, removed: 'щойно' };
    return {
      ...data,
      files: data.files.filter(other => other.id !== file.id),
      trash: [item, ...data.trash],
      ...record(data, `«${file.name}» у кошику`, 'warning')
    };
  });
  say(`«${file.name}» у кошику`, () => restoreFiles(spaceId, [file.id]));
}
