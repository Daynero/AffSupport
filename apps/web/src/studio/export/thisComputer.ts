/**
 * What an export knows of this computer: whether the last one was saved here, and the folder of
 * the videos that were. Where they are is the app's to know: the page asks it for a folder in
 * the system's own window, and names a video by the number of its export.
 */

import { request, requestBody } from '../../api/client';

const TARGET = 'soty.studio.target';

/** Where the last export of this computer went: the next one is likely to go there too. */
export function lastTarget(): 'space' | 'local' {
  try {
    return localStorage.getItem(TARGET) === 'local' ? 'local' : 'space';
  } catch {
    return 'space';
  }
}

export function rememberTarget(target: 'space' | 'local'): void {
  try {
    localStorage.setItem(TARGET, target);
  } catch {
    /* closed storage: the next one starts from the space, as the first did */
  }
}

type Folder = { folder: string | null };

/** The folder they go to; null while none was chosen, and it is Downloads/Soty. */
export async function exportFolder(): Promise<string | null> {
  return (await request<Folder>('/api/inserts/folder')).folder;
}

/** Asks for another one. A window closed without a choice leaves the one there was. */
export async function chooseExportFolder(): Promise<string | null> {
  return (await requestBody<Folder>('/api/inserts/folder', {})).folder;
}

/** Shows the video in Finder or Explorer. Rejects when it is not there any more. */
export async function showMovie(id: string): Promise<void> {
  await requestBody(`/api/inserts/local/${id}/reveal`, {});
}

/** A folder by its own name, as a row of a form shows it. */
export function nameOfFolder(folder: string): string {
  return folder.split(/[\\/]/u).filter(Boolean).at(-1) ?? folder;
}
