/**
 * A Studio project: one piece of work, whatever tool it was made with. The list, the names, the
 * pictures and the saving are the Studio's; `data` is the tool's own, and only the tool reads it.
 */

/** A finished video of the space that a project made: what the home's «Ready» shelf is built from. */
export interface ReadyVideo {
  /** The file's id in the space. */
  id: string;
  name: string;
  /** When it was finished. */
  at: number;
  /** The folder it was saved in; null for the space itself. Absent in the first records. */
  folderId?: string | null;
}

/** The most a project remembers of what it made. */
export const READY_LIMIT = 20;

export interface StudioProject<Data = unknown> {
  id: string;
  /** The tool it was made with (studio/tools.ts). */
  tool: string;
  name: string;
  /** The file of the space whose picture stands for it. */
  cover: string | null;
  /** A line under the name that only the tool can write: how many variations, how long. */
  variations: number;
  durationMs: number | null;
  /** Newest first, at most `READY_LIMIT`. Projects saved before this field have none. */
  ready: readonly ReadyVideo[];
  createdAt: number;
  updatedAt: number;
  /** Goes up with every save, so a tab that was left behind never writes over a newer one. */
  revision: number;
  data: Data;
}

export type StudioProjectSummary = Omit<StudioProject, 'data'>;

/** `stale`: another tab saved this project since it was opened here; nothing was written. */
export type ProjectSaveState = 'saved' | 'failed' | 'stale';

/** The projects of one person in one space. */
export interface ProjectStore {
  /** Newest first. */
  list(): Promise<StudioProjectSummary[]>;
  open<Data>(id: string): Promise<StudioProject<Data> | null>;
  /** `project.revision` is the one it was opened or last saved with; 0 for a new one. */
  save<Data>(
    project: Omit<StudioProject<Data>, 'updatedAt'>
  ): Promise<{ state: ProjectSaveState; revision: number }>;
  remove(id: string): Promise<void>;
  /** Told when a project was saved or removed here. */
  subscribe(listener: () => void): () => void;
}
