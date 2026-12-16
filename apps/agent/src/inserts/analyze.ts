/**
 * What the inserts editor needs to know about a voiceover before it can plan: its length,
 * frame and every spoken word with its time.
 *
 * The web asks for it with a download ticket for the voiceover in the space. The file is read
 * through the content cache, so the export that follows finds it on disk and does not fetch it
 * a second time; Whisper listens to it here, on this computer. The answer is kept by the
 * material's content id, so opening the same voiceover again is instant.
 */

import { randomBytes } from 'node:crypto';
import {
  parseTeamTransferGrant,
  writtenWord,
  type InsertWord,
  type TeamTransferGrant
} from '@video-compressor/shared';
import { probeMedia, type MediaInfo } from '../ffmpeg/tools.js';
import type { TeamProcessTransfer } from '../team-bridge/process.js';
import { defaultQualityForInstalledModels } from '../whisper/tools.js';
import { transcribe, type TranscribeOptions } from '../whisper/transcriber.js';
import type { WhisperWord } from '../whisper/words.js';

export const INSERTS_ANALYSIS_CACHE = 20;
/** A voiceover is a minute or two; a long one is still far under this. */
export const INSERTS_VOICEOVER_MAX_BYTES = 4 * 1024 * 1024 * 1024;

export interface InsertsAnalyzeRequest {
  /** The material's content id: the same voiceover answers from the cache. */
  contentKey: string;
  transferUrl: string;
  grant: TeamTransferGrant;
  /** `auto` or an ISO 639-1 code. */
  language: string;
}

export interface InsertsAnalysis {
  durationMs: number;
  width: number;
  height: number;
  frameRate: number;
  hasAudio: boolean;
  language: string | null;
  words: InsertWord[];
}

export type InsertsAnalyzeState =
  | { state: 'running'; stage: 'downloading' | 'listening'; progress: number }
  | { state: 'done'; analysis: InsertsAnalysis }
  | { state: 'failed'; errorCode: string };

export interface InsertsAnalyzerDependencies {
  transfer: Pick<TeamProcessTransfer, 'downloadSource'>;
  probe?: (file: string) => Promise<MediaInfo>;
  listen?: (options: TranscribeOptions) => Pick<ReturnType<typeof transcribe>, 'done' | 'cancel'>;
}

const KEY = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/u;
const LANGUAGE = /^(auto|[a-z]{2})$/u;

export function parseInsertsAnalyzeRequest(value: unknown): InsertsAnalyzeRequest | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  const grant = parseTeamTransferGrant(row.grant);
  if (
    typeof row.contentKey !== 'string' ||
    !KEY.test(row.contentKey) ||
    typeof row.transferUrl !== 'string' ||
    row.transferUrl.length > 2_000 ||
    !grant ||
    grant.purpose !== 'download_range'
  )
    return null;
  const language = row.language ?? 'auto';
  if (typeof language !== 'string' || !LANGUAGE.test(language)) return null;
  return { contentKey: row.contentKey, transferUrl: row.transferUrl, grant, language };
}

const NO_SPACES =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;

/**
 * The words as they are written, with their times. What Whisper timed are bare runs of letters
 * and digits: "здоров'я" and "3.5" came in two, "$50" and "50%" lost their signs. What stands
 * between two spaces is one word again, and the mark after it is kept beside it; in a script
 * without spaces every timed piece stays a word of its own.
 */
export function writtenWords(text: string, timed: readonly WhisperWord[]): InsertWord[] {
  // Without their places in the text the timed pieces are all there is.
  if (timed.some(word => word.canonicalStart === undefined))
    return timed.flatMap(({ text: piece, startMs, endMs }) => {
      const word = writtenWord(piece);
      return word ? [{ ...word, startMs, endMs }] : [];
    });
  const words: InsertWord[] = [];
  let next = 0;
  // A dash between two words parts them; between two digits ("5–7") it does not.
  for (const { 0: token, index } of text.matchAll(/(?:(?<=\d)[–—](?=\d)|[^\s–—])+|[–—]/gu)) {
    const end = index + token.length;
    const inside: WhisperWord[] = [];
    while (next < timed.length && timed[next].canonicalStart! < end) {
      inside.push(timed[next]);
      next += 1;
    }
    const pieces = NO_SPACES.test(token) ? inside.map(word => [word]) : [inside];
    pieces.forEach((piece, at) => {
      if (!piece.length) return;
      const from = at ? piece[0].canonicalStart : index;
      const word = writtenWord(text.slice(from, pieces[at + 1]?.[0].canonicalStart ?? end));
      if (word) words.push({ ...word, startMs: piece[0].startMs, endMs: piece.at(-1)!.endMs });
    });
    if (/^[–—]$/u.test(token) && words.length) words[words.length - 1].after ??= token;
  }
  return words;
}

interface Job {
  key: string;
  state: InsertsAnalyzeState;
  controller: AbortController;
}

export class InsertsAnalyzer {
  readonly #deps: InsertsAnalyzerDependencies;
  readonly #jobs = new Map<string, Job>();
  /** Finished analyses by content key, newest last. */
  readonly #done = new Map<string, InsertsAnalysis>();

  constructor(deps: InsertsAnalyzerDependencies) {
    this.#deps = deps;
  }

  /** Starts (or joins) the analysis of one voiceover; answers the id to ask about. */
  start(request: InsertsAnalyzeRequest): { id: string } {
    const cached = this.#done.get(request.contentKey);
    for (const [id, job] of this.#jobs)
      if (job.key === request.contentKey && job.state.state === 'running') return { id };
    const id = randomBytes(12).toString('hex');
    const job: Job = {
      key: request.contentKey,
      state: cached
        ? { state: 'done', analysis: cached }
        : { state: 'running', stage: 'downloading', progress: 0 },
      controller: new AbortController()
    };
    this.#jobs.set(id, job);
    this.#trimJobs();
    if (!cached) void this.#run(job, request);
    return { id };
  }

  status(id: string): InsertsAnalyzeState | null {
    return this.#jobs.get(id)?.state ?? null;
  }

  cancel(id: string): boolean {
    const job = this.#jobs.get(id);
    if (!job || job.state.state !== 'running') return false;
    job.controller.abort(new Error('INSERTS_ANALYZE_CANCELED'));
    return true;
  }

  async #run(job: Job, request: InsertsAnalyzeRequest) {
    const signal = job.controller.signal;
    let cleanup: (() => Promise<void>) | null = null;
    try {
      const downloaded = await this.#deps.transfer.downloadSource(
        {
          operationId: `inserts-voice:${request.contentKey.slice(0, 120)}`,
          transferUrl: request.transferUrl,
          grant: request.grant,
          maxTotalBytes: INSERTS_VOICEOVER_MAX_BYTES,
          maxRetries: 2,
          onProgress: (written, total) => {
            if (total)
              job.state = {
                state: 'running',
                stage: 'downloading',
                progress: Math.round((written / total) * 30)
              };
          }
        },
        signal
      );
      cleanup = downloaded.cleanup;
      signal.throwIfAborted();
      const media = await (this.#deps.probe ?? probeMedia)(downloaded.file);
      if (!media.width || !media.height || !media.duration)
        throw new Error('INSERTS_SOURCE_NOT_VIDEO');
      let words: InsertWord[] = [];
      let language: string | null = null;
      if (media.hasAudio) {
        job.state = { state: 'running', stage: 'listening', progress: 30 };
        const handle = (this.#deps.listen ?? transcribe)({
          inputPath: downloaded.file,
          language: request.language,
          durationSeconds: media.duration,
          // Only the word times are needed, and someone is waiting on the page: the turbo
          // model (when installed), loaded once for the whole voiceover.
          quality: defaultQualityForInstalledModels(),
          windows: 'whole',
          onProgress: value => {
            if (value !== null)
              job.state = {
                state: 'running',
                stage: 'listening',
                progress: 30 + Math.round(Math.min(100, Math.max(0, value)) * 0.7)
              };
          }
        });
        const stop = () => handle.cancel();
        signal.addEventListener('abort', stop, { once: true });
        const result = await handle.done.finally(() => signal.removeEventListener('abort', stop));
        signal.throwIfAborted();
        if (result.cancelled || result.code !== 0) throw new Error('INSERTS_LISTEN_FAILED');
        words = writtenWords(result.text, result.words);
        language = result.detectedLanguage;
      }
      const analysis: InsertsAnalysis = {
        durationMs: Math.round(media.duration * 1000),
        width: media.width,
        height: media.height,
        frameRate: Math.round(media.frameRate || 30),
        hasAudio: media.hasAudio,
        language,
        words
      };
      this.#done.delete(request.contentKey);
      this.#done.set(request.contentKey, analysis);
      while (this.#done.size > INSERTS_ANALYSIS_CACHE) {
        const oldest = this.#done.keys().next().value;
        if (oldest === undefined) break;
        this.#done.delete(oldest);
      }
      job.state = { state: 'done', analysis };
    } catch (error) {
      const message = error instanceof Error ? error.message : '';
      job.state = {
        state: 'failed',
        errorCode: signal.aborted
          ? 'INSERTS_ANALYZE_CANCELED'
          : /^INSERTS_[A-Z_]+$/u.test(message)
            ? message
            : 'INSERTS_ANALYZE_FAILED'
      };
    } finally {
      await cleanup?.().catch(() => undefined);
    }
  }

  #trimJobs() {
    while (this.#jobs.size > INSERTS_ANALYSIS_CACHE * 2) {
      const finished = [...this.#jobs].find(([, job]) => job.state.state !== 'running');
      if (!finished) break;
      this.#jobs.delete(finished[0]);
    }
  }
}
