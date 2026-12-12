import { randomBytes } from 'node:crypto';
import { access, constants, link, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { TranscriptionDocument } from '@video-compressor/shared';

/**
 * A pause between two segments at least this long starts a new paragraph.
 *
 * One segment per line keeps the file easy to skim; a blank line where the speaker actually
 * stopped is what makes it read as speech rather than as a list.
 */
const PARAGRAPH_GAP_MS = 2_500;

/** How many `name (n).txt` candidates are tried before giving up. */
const MAX_NAME_ATTEMPTS = 1_000;

/** The transcript as plain text: one segment per line, paragraphs at long pauses. */
export function transcriptPlainText(document: Pick<TranscriptionDocument, 'segments'>): string {
  const lines: string[] = [];
  let previousEndMs: number | null = null;
  for (const segment of document.segments) {
    const text = segment.sourceText.replace(/\s+/gu, ' ').trim();
    if (!text) continue;
    if (
      previousEndMs !== null &&
      lines.length > 0 &&
      segment.startMs - previousEndMs >= PARAGRAPH_GAP_MS
    ) {
      lines.push('');
    }
    lines.push(text);
    previousEndMs = segment.endMs;
  }
  return lines.length ? `${lines.join('\n')}\n` : '';
}

/** `clip.mp4` → `clip.txt`, then `clip (2).txt`, `clip (3).txt`, … */
export function transcriptSidecarCandidate(inputPath: string, attempt: number): string {
  const parsed = path.parse(inputPath);
  const suffix = attempt <= 1 ? '' : ` (${attempt})`;
  return path.join(parsed.dir, `${parsed.name}${suffix}.txt`);
}

async function exists(candidate: string): Promise<boolean> {
  try {
    await access(candidate, constants.F_OK);
    return true;
  } catch {
    return false;
  }
}

function errorCode(error: unknown): string {
  return (error as NodeJS.ErrnoException | null)?.code ?? '';
}

/**
 * Writes the transcript next to its source and answers with the path it took.
 *
 * Never overwrites. The text goes to a temporary file in the same folder first, so a crash
 * or a full disk leaves no half-written transcript under the real name. It is then put in
 * place with `link`, which refuses an existing name atomically — a file that appeared since
 * the name was chosen is never replaced. Volumes without hard links (exFAT, many network
 * shares) fall back to a fresh existence check and `rename`, which narrows the window to the
 * instant between the two calls.
 */
export async function writeTranscriptSidecar(inputPath: string, text: string): Promise<string> {
  const directory = path.dirname(inputPath);
  const temporary = path.join(
    directory,
    `.${path.parse(inputPath).name}.${randomBytes(6).toString('hex')}.soty-transcript.tmp`
  );
  await writeFile(temporary, text, { encoding: 'utf8', flag: 'wx' });
  try {
    for (let attempt = 1; attempt <= MAX_NAME_ATTEMPTS; attempt += 1) {
      const candidate = transcriptSidecarCandidate(inputPath, attempt);
      if (path.resolve(candidate) === path.resolve(inputPath)) continue;
      if (await exists(candidate)) continue;
      try {
        await link(temporary, candidate);
        await unlink(temporary).catch(() => {});
        return candidate;
      } catch (error) {
        if (errorCode(error) === 'EEXIST') continue;
        // No hard links here. Check again right before the rename, which would replace.
        if (await exists(candidate)) continue;
        await rename(temporary, candidate);
        return candidate;
      }
    }
    throw Object.assign(new Error('No free name for the transcript file.'), {
      code: 'OUTPUT_COLLISION'
    });
  } catch (error) {
    await unlink(temporary).catch(() => {});
    throw error;
  }
}
