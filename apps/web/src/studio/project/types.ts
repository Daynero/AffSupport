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
  /** It came out of a stitch already. */
  stitched?: true;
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

/** Whether what is on the screen is kept. */
export type ProjectSaveState = 'saved' | 'failed';

/** Only the server has the project, and it does not answer now. */
export class ProjectUnreachable extends Error {}

/** The projects of one person in one space. */
export interface ProjectStore {
  /** Newest first. */
  list(): Promise<StudioProjectSummary[]>;
  /** Null when there is no such project. Rejects with `ProjectUnreachable`, or when the browser's storage does. */
  open<Data>(id: string): Promise<StudioProject<Data> | null>;
  /**
   * `project.revision` is the one it was opened or last saved with; 0 for a new one. `stale`:
   * the project was saved elsewhere since, and nothing was written. `aside`: nothing in it is
   * the person's own change, so a removal on another computer is not undone by it.
   */
  save<Data>(
    project: Omit<StudioProject<Data>, 'updatedAt'>,
    how?: { aside?: boolean }
  ): Promise<{ state: ProjectSaveState | 'stale'; revision: number }>;
  /**
   * Keeps another version of a project beside it, as a project of its own. Null when that very
   * version is there already.
   */
  beside(version: StudioProject): Promise<StudioProjectSummary | null>;
  remove(id: string): Promise<void>;
  /** The id of a project that is about to be made: nobody is asked for it when it is opened. */
  begin(): string;
  /** Whether `id` was given out by `begin` in this browser: a project not saved yet is not missing. */
  begun(id: string): boolean;
  /** Looks for what the person did on other computers, unless it looked a moment ago. */
  refresh(): void;
  /**
   * Told when the list has changed. `arrived` is a project that was changed in another tab or
   * on another computer: what is kept now is not what was opened here.
   */
  subscribe(listener: (arrived?: string) => void): () => void;
}
