/**
 * The file-manager action bridge: what a native host (the macOS launcher, later the Windows
 * host) sends to `POST /native/actions`, and what it reads back from `GET /native/activity`
 * to draw its progress widget.
 *
 * Declared here rather than beside the agent's routes because the shape is a contract with a
 * second program that cannot import TypeScript: keeping it in one named place is what lets
 * the Swift side be checked against something other than memory.
 */

export const NATIVE_ACTION_KINDS = [
  'transcription',
  'compress',
  'compress-trim',
  'image-conversion'
] as const;
export type NativeActionKind = (typeof NATIVE_ACTION_KINDS)[number];

export function isNativeActionKind(value: unknown): value is NativeActionKind {
  return typeof value === 'string' && (NATIVE_ACTION_KINDS as readonly string[]).includes(value);
}

export type NativeActivityStatus =
  'queued' | 'processing' | 'completed' | 'failed' | 'skipped' | 'cancelled';

/** `model` while the whisper model is still downloading; `work` once the file itself runs. */
export type NativeActivityStage = 'model' | 'work';

export interface NativeActivityItem {
  id: string;
  kind: NativeActionKind;
  /** Base name of the input file. */
  name: string;
  inputPath: string;
  /** The written result; null until the item completes. */
  outputPath: string | null;
  status: NativeActivityStatus;
  stage: NativeActivityStage | null;
  /** 0..100, integer. Terminal items read 100. */
  progress: number;
  /** Seconds left for this item, from its own start; a retried item is timed afresh. */
  etaSec: number | null;
  /**
   * Why it did not complete. A file of a type the action cannot take reads
   * `NATIVE_UNSUPPORTED_FORMAT` (status `skipped`) whatever the kind.
   */
  errorCode: string | null;
  error: string | null;
  createdAt: number;
}

/** The one code every kind gives a file it cannot take, so a host has one string to match. */
export const NATIVE_UNSUPPORTED_FORMAT = 'UNSUPPORTED_FORMAT';

/**
 * `idle`: nothing in the list. `running`: something is still queued or in progress.
 * `done`: everything listed has settled.
 */
export type NativeActivityState = 'idle' | 'running' | 'done';

export interface NativeActivitySummary {
  total: number;
  /** completed + failed + skipped + cancelled */
  finished: number;
  running: number;
  /** 0..100: the mean over items, terminal ones counting as 100. */
  progress: number;
  etaSec: number | null;
  state: NativeActivityState;
}

/**
 * The background picture work of R2 spaces (previews of files the browser could not picture).
 * Nobody asked for it from the file manager, so it is not an item of the list: it is one line
 * with a count, and it neither moves `summary` nor can be cancelled.
 */
export interface NativePreviewProgress {
  /** Jobs finished in the current run of work. */
  done: number;
  /** `done` plus the running job plus what the spaces still hold; null while that is unknown. */
  total: number | null;
}

export interface NativeActivitySnapshot {
  items: NativeActivityItem[];
  summary: NativeActivitySummary;
  /** Present only while pictures are being made. */
  previews?: NativePreviewProgress;
}

export interface NativeActionAccepted {
  accepted: number;
  items: Array<{ id: string; kind: NativeActionKind; status: NativeActivityStatus }>;
}

export function isTerminalNativeActivityStatus(status: NativeActivityStatus): boolean {
  return status !== 'queued' && status !== 'processing';
}
