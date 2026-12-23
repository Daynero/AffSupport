import { constants } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { access, copyFile, link, lstat, mkdir, realpath, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { PROCESS_INTERRUPTED, type TeamTransferGrant } from '@video-compressor/shared';
import { selectOutputFolder } from '../files/picker.js';
import { REMOVE_WITH_RETRIES } from '../files/replace-file.js';
import { MetadataStripError, stripMetadataInPlace } from '../files/strip-metadata.js';
import { sanitizeFileName, showInFileManager } from '../platform/platform.js';
import type { TeamOperationEvents } from './events.js';
import type { TeamProcessDelegate } from './process.js';
import { fileIdentity, type RunJournal, type SavingFile } from './run-journal.js';
import { discoveryDescribesSource } from './source-integrity.js';
import type { DownloadedTeamSource, TeamSourceDownloadRequest } from './transfer.js';

const MAX_NAME_ATTEMPTS = 1_000;

/**
 * What to do with the file between fetching it and saving it.
 *
 * A discriminated shape rather than a second optional flag, because the two tools want
 * different things: the compressor wants an embed switch and a name ending, a re-stitch wants
 * the space's defaults and — when somebody already looked at this material — what they found.
 */
export type TeamAgentDownloadProcess =
  | { tool: 'compressor'; embed: boolean; suffix: string }
  | {
      tool: 'restitch';
      defaults: unknown;
      prepared?: unknown;
      /** The pictures the server drew from the space's pools, with their grants (030). */
      screens?: unknown;
      /** The space, so the screen cache knows whose pictures these are (030). */
      teamId?: string;
      suffix?: string;
    };

export interface TeamAgentDownloadRequest {
  operationId: string;
  transferUrl: string;
  transferGrant: TeamTransferGrant;
  fileName: string;
  /**
   * A folder the caller already chose for this space.
   *
   * Without it the native picker opens, which is right the first time and wrong every time
   * after: a folder dialog in the middle of a ten-second promise is the thing this feature
   * exists to remove.
   */
  destination?: string | null;
  folders?: readonly unknown[];
  process?: TeamAgentDownloadProcess | null;
  /** 013 (B5)'s spelling, still accepted so a web and an agent build may differ by one step. */
  compress?: { embed: boolean; suffix: string } | null;
  /**
   * 073: `strip` (the default, and what an older web that does not send the field gets) removes
   * every tag from a picture or video before it is saved; `keep` is "Download with metadata",
   * the original byte for byte.
   */
  metadata?: 'strip' | 'keep';
  /**
   * Whether to show the saved file in the file manager. On unless the caller says otherwise:
   * a batch of twenty compressed videos asks for it once, not twenty times, because every
   * reveal brings the file manager to the front over whatever the person went back to.
   */
  reveal?: boolean;
  /** See `TeamAgentProcessRequest.retryOf`. */
  retryOf?: string | null;
}

export interface TeamDownloadTransfer {
  downloadSource(
    request: TeamSourceDownloadRequest,
    signal: AbortSignal
  ): Promise<DownloadedTeamSource>;
}

export type TeamDownloadFailureStage = 'unknown' | 'downloading' | 'processing' | 'finalizing';

export interface TeamDownloadBridgeOptions {
  transfer: TeamDownloadTransfer;
  chooseDestination?: (signal?: AbortSignal) => Promise<string | null>;
  reveal?: (file: string) => void;
  /** Local delegates: 'compressor', 'imageEmbedding', and 015's 'restitch'. */
  delegates?: Readonly<Record<string, TeamProcessDelegate>>;
  /**
   * Where a running delivery's progress goes.
   *
   * A download has never published anything, because there was nothing to watch. A delivery
   * that fetches, inspects, re-stitches and saves is a different thing to wait for, and the
   * row that asked for it shows the phase it is in.
   */
  events?: TeamOperationEvents;
  /** Trusted current-authority check, joined before the final filesystem write. */
  beforeSave?: () => Promise<void>;
  /** Trusted diagnostic seam; receives no file content or paths. */
  onFailureStage?: (stage: TeamDownloadFailureStage) => void;
  /** 073: how a saved file is cleaned; a test substitutes it. */
  stripMetadata?: (file: string, signal: AbortSignal) => Promise<unknown>;
  /** As in `TeamProcessBridgeOptions`. */
  ending?: () => boolean;
  journal?: RunJournal;
}

interface ActiveDownload {
  controller: AbortController;
  completion: Promise<void>;
  /** Somebody asked for the end, as opposed to Soty ending. */
  stopped: boolean;
}

/** Saves an agent-only download after an explicit native destination choice. */
export class TeamDownloadBridge {
  readonly #transfer: TeamDownloadTransfer;
  readonly #chooseDestination: (signal?: AbortSignal) => Promise<string | null>;
  readonly #reveal: (file: string) => void;
  readonly #delegates: Readonly<Record<string, TeamProcessDelegate>> | null;
  readonly #active = new Map<string, ActiveDownload>();
  readonly #events: TeamOperationEvents | null;
  readonly #isEnding: () => boolean;
  readonly #journal: RunJournal | null;
  #closing = false;
  readonly #beforeSave: () => Promise<void>;
  readonly #onFailureStage: TeamDownloadBridgeOptions['onFailureStage'];
  readonly #stripMetadata: (file: string, signal: AbortSignal) => Promise<unknown>;

  constructor(options: TeamDownloadBridgeOptions) {
    this.#transfer = options.transfer;
    this.#onFailureStage = options.onFailureStage;
    this.#isEnding = options.ending ?? (() => false);
    this.#journal = options.journal ?? null;
    this.#delegates = options.delegates ?? null;
    this.#chooseDestination = options.chooseDestination ?? selectOutputFolder;
    // Through the same guarded door as every other reveal: a downloaded file
    // is exactly the kind of path worth checking before handing it to the
    // system's "do whatever this is" verb.
    this.#reveal = options.reveal ?? (target => void showInFileManager(target, { reveal: true }));
    this.#events = options.events ?? null;
    this.#beforeSave = options.beforeSave ?? (async () => {});
    this.#stripMetadata =
      options.stripMetadata ?? ((file, signal) => stripMetadataInPlace(file, { signal }));
  }

  /** Bound per run, so a delegate reports without knowing who is listening. */
  #progress(operationId: string): (progress: number) => void {
    const events = this.#events;
    if (!events) return () => {};
    return progress => {
      events.update(operationId, { state: 'running', stage: 'processing', progress });
    };
  }

  /**
   * The transfer's own share of the wait, in bytes.
   *
   * A delivery is two waits — fetching the source and working on it — and only the second
   * one ever reported anything. Sending the first as its own stage is what lets a row show a
   * bar that moves from the moment the button is pressed.
   */
  #transferProgress(
    operationId: string
  ): (bytesWritten: number, totalBytes: number | null) => void {
    const events = this.#events;
    if (!events) return () => {};
    return (bytesWritten, totalBytes) => {
      if (!totalBytes || totalBytes < 1) return;
      const progress = Math.max(0, Math.min(100, Math.round((bytesWritten / totalBytes) * 100)));
      events.update(operationId, { state: 'running', stage: 'downloading', progress });
    };
  }

  async download(request: TeamAgentDownloadRequest) {
    request = { ...request, transferGrant: { ...request.transferGrant } };
    const fileName = safeDownloadName(request.fileName);
    if (request.folders && request.folders.length > 50) throw new Error('INVALID_INPUT');
    const folders =
      request.folders?.map(segment => {
        if (typeof segment !== 'string') throw new Error('INVALID_INPUT');
        return safeDownloadName(segment);
      }) ?? [];
    // Said before the work is taken: the page waits for the next Soty and hands it over there.
    if (this.#ending()) throw new Error('UPDATE_PENDING');
    if (this.#active.has(request.operationId)) throw new Error('WRONG_STATE');
    if (this.#journal?.finished(request.operationId)) {
      // The answer never reached the page. It is told of the end, and no second copy is saved.
      this.#events?.restoreRuns({ done: [request.operationId], interrupted: [] });
      throw new Error('WRONG_STATE');
    }
    const step = normalizeProcess(request);
    // Register before any wait, including the native destination choice: Stop
    // and shutdown must own the operation while the person is still choosing.
    const controller = new AbortController();
    let complete!: () => void;
    const completion = new Promise<void>(resolve => {
      complete = resolve;
    });
    const active: ActiveDownload = { controller, completion, stopped: false };
    // Own the completion before the chooser or transfer can run/reenter shutdown.
    // Keep the synchronous chooser start expected by the native route.
    this.#active.set(request.operationId, active);
    try {
      return await this.#download(request, fileName, step, active, folders);
    } finally {
      this.#active.delete(request.operationId);
      complete();
    }
  }

  async #download(
    request: TeamAgentDownloadRequest,
    fileName: string,
    step: NormalizedProcess | null,
    active: ActiveDownload,
    folders: string[]
  ) {
    const { controller } = active;
    const journal = request.retryOf === undefined ? null : this.#journal;
    let source: DownloadedTeamSource | null = null;
    let failureStage: TeamDownloadFailureStage = 'unknown';
    const checkCanceled = () => {
      if (controller.signal.aborted) throw new Error('DOWNLOAD_CANCELED');
    };
    try {
      if (journal) await journal.begin(request.operationId, request.retryOf ?? null);
      // A repeat goes where the run it repeats was going, without the picker opening again.
      const known =
        request.destination ?? (request.retryOf ? journal?.destinationOf(request.retryOf) : null);
      const remembered = known ? await existingDirectory(known) : null;
      checkCanceled();
      const destination = remembered ?? (await this.#chooseDestination(controller.signal));
      checkCanceled();
      if (!destination) throw new Error('DOWNLOAD_CANCELED');
      const destinationRoot = await realpath(destination);
      if (!(await lstat(destinationRoot)).isDirectory()) throw new Error('INVALID_INPUT');
      await journal?.note(request.operationId, { destination: destinationRoot });
      checkCanceled();
      failureStage = 'downloading';
      this.#events?.update(request.operationId, {
        state: 'running',
        stage: 'downloading',
        progress: 0
      });
      source = await this.#transfer.downloadSource(
        {
          operationId: request.operationId,
          transferUrl: request.transferUrl,
          grant: request.transferGrant,
          onProgress: this.#transferProgress(request.operationId),
          ...(journal
            ? { onWorkspace: workspace => journal.note(request.operationId, { workspace }) }
            : {})
        },
        controller.signal
      );
      checkCanceled();
      let produced = source.file;
      let producedCleanup: (() => Promise<void>) | null = null;
      let finalName = fileName;
      let discovered: unknown = null;
      if (step) {
        failureStage = 'processing';
        const delegate = this.#delegates?.[step.delegate];
        if (!delegate) throw new Error('UNSUPPORTED_MEDIA');
        const output = await delegate({
          operationId: `local:${request.operationId}`,
          workspace: source.workspace,
          sourceFile: source.file,
          sourceSizeBytes: source.sizeBytes,
          sourceVersion: source.sourceVersion,
          sourceChecksum: source.sourceChecksum,
          options: step.options,
          signal: controller.signal,
          onProgress: this.#progress(request.operationId),
          // A download-and-process has no interface of its own to pause from;
          // the offer is accepted and dropped.
          pausable: () => {}
        });
        produced = output.file;
        producedCleanup = output.cleanup ?? null;
        // The page stores this as the material's preparation record. Only a finding about
        // the file this run downloaded may become one.
        discovered =
          output.discovered && discoveryDescribesSource(output.discovered, source.sizeBytes)
            ? output.discovered
            : null;
        // Never the bare original: the two files land in the same folder, and one of them
        // has half an hour of photograph on the end.
        const extension = path.extname(fileName);
        const stem = fileName.slice(0, fileName.length - extension.length);
        const suffix = sanitizeFileName(step.suffix).slice(0, 60) || step.fallbackSuffix;
        finalName = safeDownloadName(`${stem}${suffix}.mp4`);
      }
      try {
        // Copying a finished file into the chosen folder is the last wait, and on a large
        // video it is not instant: it gets its own stage rather than looking like a hang at
        // a hundred per cent.
        failureStage = 'finalizing';
        this.#events?.update(request.operationId, {
          state: 'running',
          stage: 'finalizing',
          progress: 100
        });
        checkCanceled();
        await this.#beforeSave();
        checkCanceled();
        // Compared by the disk's own spelling: on a case-insensitive disk (macOS, Windows) an
        // existing «Promo» answers for «promo», and macOS may store a Cyrillic name decomposed.
        let fileRoot = folders.length > 0 ? await realpath(destinationRoot) : destinationRoot;
        for (const folder of folders) {
          checkCanceled();
          const child = path.join(fileRoot, folder);
          if (path.dirname(child) !== fileRoot) throw new Error('INVALID_INPUT');
          await mkdir(child).catch(error => {
            if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
          });
          if (!(await lstat(child)).isDirectory()) throw new Error('INVALID_INPUT');
          const real = await realpath(child);
          if (path.dirname(real) !== fileRoot) throw new Error('INVALID_INPUT');
          fileRoot = real;
        }
        checkCanceled();
        const target = await copyWithoutOverwrite(produced, fileRoot, finalName, {
          // Cleaned under its hidden name: the copy is Soty's own file, the source in the
          // workspace stays as fetched, and an MP4 is patched in place rather than rewritten.
          // A file that still says where it was shot never gets the clean name, and one that
          // has the name is finished — which is how the next Soty tells, if this one is killed.
          prepare: async partial => {
            if (request.metadata === 'keep') return;
            try {
              await this.#stripMetadata(partial, controller.signal);
            } catch (error) {
              throw error instanceof MetadataStripError || controller.signal.aborted
                ? error
                : new MetadataStripError('unknown');
            }
            checkCanceled();
          },
          note: saving => journal?.note(request.operationId, { saving })
        });
        await journal?.end(request.operationId, 'done');
        if (request.reveal !== false) this.#reveal(target);
        const written = await lstat(target);
        this.#events?.update(request.operationId, { state: 'succeeded', stage: 'completed' });
        return {
          saved: true as const,
          fileName: path.basename(target),
          sizeBytes: written.size,
          // Where it landed, so the caller can offer the same folder next time instead of
          // opening the picker again. A dialog nobody asked for is most of the wait on a
          // delivery that is otherwise seconds long.
          destination: destinationRoot,
          // Present only when the run had to look for itself; the caller stores it so the
          // next delivery of this material does not.
          ...(discovered ? { discovered } : {})
        };
      } finally {
        await producedCleanup?.().catch(() => undefined);
      }
    } catch (error) {
      try {
        this.#onFailureStage?.(failureStage);
      } catch {
        /* Diagnostics cannot replace the original failure. */
      }
      // The tools end before this bridge does, so the run may see its encoder die first;
      // whatever it saw, the cause is Soty's own end.
      const interrupted =
        (!active.stopped && this.#ending()) ||
        (error instanceof Error && error.message === PROCESS_INTERRUPTED);
      await journal?.end(request.operationId, interrupted ? 'interrupted' : 'over');
      if (interrupted) {
        this.#events?.update(request.operationId, {
          state: 'failed',
          stage: 'failed',
          errorCode: PROCESS_INTERRUPTED
        });
        throw new Error(PROCESS_INTERRUPTED, { cause: error });
      }
      const canceled =
        controller.signal.aborted ||
        (error instanceof Error && error.message === 'DOWNLOAD_CANCELED');
      this.#events?.update(request.operationId, {
        state: canceled ? 'canceled' : 'failed',
        stage: canceled ? 'canceled' : 'failed',
        errorCode: error instanceof Error ? error.message : 'DOWNLOAD_FAILED'
      });
      if (canceled) throw new Error('DOWNLOAD_CANCELED', { cause: error });
      throw error;
    } finally {
      await source?.cleanup().catch(() => undefined);
    }
  }

  cancel(operationId: string): boolean {
    const active = this.#active.get(operationId);
    if (!active) return false;
    active.stopped = true;
    active.controller.abort();
    return true;
  }

  busy(): boolean {
    return this.#active.size > 0;
  }

  #ending(): boolean {
    return this.#closing || this.#isEnding();
  }

  async shutdown(): Promise<void> {
    this.#closing = true;
    const active = [...this.#active.values()];
    for (const run of active) run.controller.abort();
    await Promise.allSettled(active.map(run => run.completion));
  }
}

/** The directory itself, behind any link, when there is one at that path. */
export async function existingDirectory(candidate: string): Promise<string | null> {
  try {
    const resolved = await realpath(candidate);
    return (await lstat(resolved)).isDirectory() ? resolved : null;
  } catch {
    return null;
  }
}

function safeDownloadName(value: string): string {
  if (typeof value !== 'string' || value.length < 1 || value.length > 255) {
    throw new Error('INVALID_INPUT');
  }
  const safe = sanitizeFileName(value);
  if (!safe || safe === '.' || safe === '..') throw new Error('INVALID_INPUT');
  return safe;
}

async function copyWithoutOverwrite(
  source: string,
  destinationRoot: string,
  fileName: string,
  {
    prepare,
    note
  }: {
    /** The last thing done to the copy before it takes its name. */
    prepare: (partial: string) => Promise<void>;
    note: (saving: SavingFile) => Promise<void> | undefined;
  }
) {
  const extension = path.extname(fileName);
  const stem = fileName.slice(0, fileName.length - extension.length);
  for (let attempt = 0; attempt < MAX_NAME_ATTEMPTS; attempt += 1) {
    const candidateName = attempt === 0 ? fileName : `${stem} (${attempt})${extension}`;
    const candidate = path.join(destinationRoot, candidateName);
    if (path.dirname(candidate) !== destinationRoot) throw new Error('INVALID_INPUT');
    if (await exists(candidate)) continue;
    // Copied under a hidden name first: a copy cut short (full disk, unplugged drive) never
    // leaves a truncated file under the clean name. The extension stays: FFmpeg goes by it.
    const kept = /^\.[^./\\]{1,16}$/u.test(extension) ? extension : '';
    const partial = path.join(destinationRoot, `.${randomUUID()}.soty-partial${kept}`);
    try {
      await note({ partial, target: candidate, identity: null });
      await copyFile(source, partial, constants.COPYFILE_EXCL);
      await prepare(partial);
      await note({ partial, target: candidate, identity: await fileIdentity(partial) });
      if (await placeExclusively(partial, candidate)) return candidate;
    } finally {
      await rm(partial, REMOVE_WITH_RETRIES).catch(() => undefined);
    }
  }
  throw new Error('NAME_CONFLICT');
}

async function exists(file: string): Promise<boolean> {
  return access(file).then(
    () => true,
    () => false
  );
}

/** Puts `from` at `to` unless something already holds that name; false when it does. */
export async function placeExclusively(from: string, to: string): Promise<boolean> {
  try {
    await link(from, to);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false;
    // FAT/exFAT drives have no hard links: a rename after the check is the best they allow.
    if (await exists(to)) return false;
    await rename(from, to);
    return true;
  }
}

interface NormalizedProcess {
  delegate: string;
  options: unknown;
  suffix: string;
  fallbackSuffix: string;
}

/**
 * One shape out of two spellings.
 *
 * `compress` is 013's; `process` is this feature's. Both are accepted for a release so that a
 * web build and an agent build may differ by one step, which the tool-contract range already
 * allows for everything else.
 */
function normalizeProcess(request: TeamAgentDownloadRequest): NormalizedProcess | null {
  const step = request.process;
  if (step?.tool === 'restitch') {
    return {
      delegate: 'restitch',
      options: {
        defaults: step.defaults,
        prepared: step.prepared ?? null,
        screens: step.screens ?? null,
        teamId: step.teamId ?? null
      },
      suffix: step.suffix ?? '',
      fallbackSuffix: '_restitched'
    };
  }
  const legacy = step?.tool === 'compressor' ? step : (request.compress ?? null);
  if (!legacy) return null;
  return {
    delegate: legacy.embed ? 'imageEmbedding' : 'compressor',
    options: {},
    suffix: legacy.suffix,
    fallbackSuffix: '_1'
  };
}
