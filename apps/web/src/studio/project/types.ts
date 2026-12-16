/**
 * A Studio project: one piece of work, whatever tool it was made with. The list, the names, the
 * pictures and the saving are the Studio's; `data` is the tool's own, and only the tool reads it.
 */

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
