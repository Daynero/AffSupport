import {
  LANDING_EDITOR_ERRORS,
  type LandingEditorError,
  type LandingExportRequest,
  type LandingExportView,
  type LandingMediaFile,
  type LandingProjectView,
  type LandingRecentProject,
  type LandingSaveRequest
} from '@video-compressor/shared';
import { request, requestBody, ticketedUrl, uploadForm } from '../api/client';

/** The local app's side of the landing editor (097): `/api/landing-editor/`. */

const ROOT = '/api/landing-editor';
const project = (id: string, rest = '') => `${ROOT}/projects/${encodeURIComponent(id)}${rest}`;

function fileForm(file: File): FormData {
  const body = new FormData();
  // Size and date let the agent find the archive on the disk and keep the project beside it.
  body.append('signature', `${file.name}:${file.size}:${file.lastModified}`);
  body.append('size', String(file.size));
  body.append('lastModified', String(file.lastModified));
  body.append('file', file, file.name);
  return body;
}

export const recentProjects = async (): Promise<LandingRecentProject[]> =>
  (await request<{ projects: LandingRecentProject[] }>(`${ROOT}/recent`)).projects;

export const openArchive = (file: File) =>
  uploadForm<LandingProjectView>(`${ROOT}/projects/open/upload`, fileForm(file));

/** The system's own picker; null when the person closed it. */
export async function pickLanding(kind: 'zip' | 'folder'): Promise<LandingProjectView | null> {
  const answer = await requestBody<LandingProjectView | { canceled: true }>(
    `${ROOT}/projects/open/select`,
    { kind }
  );
  return 'canceled' in answer ? null : answer;
}

export const openRecent = (id: string) =>
  requestBody<LandingProjectView>(`${ROOT}/projects/open/recent`, { id });

export const readProject = (id: string) => request<LandingProjectView>(project(id));

export const closeProject = (id: string) => request<{ ok: true }>(project(id), 'DELETE');

export const saveProject = (id: string, body: LandingSaveRequest) =>
  requestBody<{ revision: number }>(project(id, '/state'), body, 'PUT');

export const uploadMedia = (id: string, mediaId: string, file: File) =>
  uploadForm<LandingMediaFile>(
    project(id, `/media/${encodeURIComponent(mediaId)}`),
    fileForm(file)
  );

/** The browser's own download: the file as it was, or the one put in its place. */
export async function downloadMedia(id: string, mediaId: string, file?: string): Promise<void> {
  const url = await ticketedUrl(
    project(id, `/media/${encodeURIComponent(mediaId)}/file`),
    file ? { file } : {}
  );
  if (!url) throw new Error('CONNECTION_FAILED');
  const link = document.createElement('a');
  link.href = url;
  link.download = '';
  link.click();
}

export const startExport = (id: string, body: LandingExportRequest) =>
  requestBody<LandingExportView>(project(id, '/export'), body);
export const readExport = (id: string) => request<LandingExportView>(project(id, '/export'));
export const cancelExport = (id: string) =>
  request<LandingExportView>(project(id, '/export/cancel'), 'POST');
export const revealExport = (id: string, language: string) =>
  requestBody<{ ok: true }>(project(id, '/export/reveal'), { language });

export function errorCode(error: unknown): string {
  return error instanceof Error ? error.message : 'UNKNOWN';
}

export function isEditorError(code: string): code is LandingEditorError {
  return (LANDING_EDITOR_ERRORS as readonly string[]).includes(code);
}
