import { randomBytes } from 'node:crypto';
import { open, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { LandingMedia, LandingMediaFile } from '@video-compressor/shared';
import { ffmpegPath, probeImage, probeMedia, type MediaInfo } from '../ffmpeg/tools.js';
import { replaceFile } from '../files/replace-file.js';
import { encodeImageToWebp } from '../landing/images.js';
import { optimizeVideo } from '../landing/video.js';
import { sanitizeFileName } from '../platform/platform.js';
import { spawnTracked } from '../power/spawn.js';
import { LandingFailure } from './errors.js';

/** Files a person puts in place of the landing's: known by their content, named by us. */

export const MAX_IMAGE_BYTES = 32 * 1024 * 1024;
export const MAX_VIDEO_BYTES = 512 * 1024 * 1024;
const POSTER_EDGE = 1_280;

interface MediaType {
  kind: 'image' | 'video';
  extension: string;
}

const image = (extension: string): MediaType => ({ kind: 'image', extension });
const video = (extension: string): MediaType => ({ kind: 'video', extension });

/** What the file is by its first bytes; its name may say anything. */
export function sniffMedia(head: Buffer): MediaType | null {
  const ascii = (start: number, end: number) => head.toString('latin1', start, end);
  if (head.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) return image('png');
  if (head.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex'))) return image('jpg');
  if (/^GIF8[79]a/u.test(ascii(0, 6))) return image('gif');
  if (ascii(0, 4) === 'RIFF') {
    if (ascii(8, 12) === 'WEBP') return image('webp');
    return ascii(8, 12) === 'AVI ' ? video('avi') : null;
  }
  if (ascii(4, 8) === 'ftyp') {
    const brand = ascii(8, 12);
    if (/^avi[fs]$/u.test(brand)) return image('avif');
    // An iPhone's photo: browsers do not show it.
    if (/^(?:hei[cxms]|hev[cx]|mif1|msf1)$/u.test(brand)) return null;
    return video(brand === 'qt  ' ? 'mov' : 'mp4');
  }
  if (/^(?:moov|mdat|wide|free)$/u.test(ascii(4, 8))) return video('mov');
  if (head.subarray(0, 4).equals(Buffer.from('1a45dfa3', 'hex')))
    return video(ascii(0, 256).includes('webm') ? 'webm' : 'mkv');
  const text = head.toString('utf8').replace(/^\uFEFF/u, '');
  // One way only to read each comment: with two, every next one doubles the time.
  if (/^(?:<\?xml[^>]*\?>|<!--(?:(?!-->)[\s\S])*-->|<!doctype[^>]*>|\s)*<svg[\s>]/iu.test(text))
    return image('svg');
  return null;
}

/** Containers the landing tool compresses and browsers do not play: MPEG streams. */
const isMpegStream = (head: Buffer) =>
  /^000001b[a3]/u.test(head.toString('hex', 0, 4)) ||
  [0, 4].some(at => head[at] === 0x47 && head[at + 188 + at] === 0x47);

/**
 * Whether the file is what its name says. FFmpeg goes by the content: a playlist called `a.mp4`
 * would make it open whatever files and addresses are written in it.
 */
export async function isMedia(file: string, kind: 'image' | 'video'): Promise<boolean> {
  const head = await readHead(file);
  return sniffMedia(head)?.kind === kind || (kind === 'video' && isMpegStream(head));
}

export async function readHead(file: string): Promise<Buffer> {
  const handle = await open(file, 'r');
  try {
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(4_096), 0, 4_096, 0);
    return buffer.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

function ffmpeg(args: string[], signal: AbortSignal): Promise<boolean> {
  return new Promise(resolve => {
    const child = spawnTracked(
      ffmpegPath,
      // A film may not send it anywhere but to the file itself.
      [
        '-nostdin',
        '-hide_banner',
        '-loglevel',
        'error',
        '-protocol_whitelist',
        'file,pipe',
        ...args
      ],
      { toolId: 'landing-editor' }
    );
    // Read and dropped, so ffmpeg never waits on a full pipe.
    child.stdout.resume();
    child.stderr.resume();
    const abort = () => child.kill('SIGTERM');
    if (signal.aborted) abort();
    signal.addEventListener('abort', abort, { once: true });
    const done = (ok: boolean) => {
      signal.removeEventListener('abort', abort);
      resolve(ok && !signal.aborted);
    };
    child.once('error', () => done(false));
    child.once('close', code => done(code === 0));
  });
}

/** Whether every browser plays it as it is. */
function playsAnywhere({ extension }: MediaType, { codec, audioCodec, hasAudio }: MediaInfo) {
  const sound = (...known: string[]) => !hasAudio || known.includes(audioCodec ?? '');
  if (extension === 'webm') return ['vp8', 'vp9', 'av1'].includes(codec ?? '');
  return codec === 'h264' && sound('aac', 'mp3');
}

/** Puts the video at `target`, an MP4 or a WebM; the extension it got. */
async function takeVideo(
  source: string,
  type: MediaType,
  info: MediaInfo,
  target: string,
  signal: AbortSignal
): Promise<string> {
  if (playsAnywhere(type, info)) {
    if (type.extension === 'mp4' || type.extension === 'webm') {
      await replaceFile(source, `${target}.${type.extension}`);
      return type.extension;
    }
    // The same pictures in another box: nothing is lost and it takes a moment.
    const copied = ['-i', source, '-c', 'copy', '-movflags', '+faststart', '-y', `${target}.mp4`];
    if (await ffmpeg(copied, signal)) return 'mp4';
  }
  const { code } = await optimizeVideo(source, `${target}.mp4`, 'high', () => {}, signal);
  if (code !== 0) throw new LandingFailure('LANDING_MEDIA_FAILED');
  return 'mp4';
}

/** A frame a second in, so a fade from black is not the picture; null when none can be read. */
async function makePoster(
  source: string,
  duration: number | null,
  target: string,
  signal: AbortSignal
): Promise<boolean> {
  const frame = `${target}.frame.png`;
  const at = Math.min(1, (duration ?? 0) / 2).toFixed(2);
  const scale = `scale=w='min(${POSTER_EDGE},iw)':h='min(${POSTER_EDGE},ih)':force_original_aspect_ratio=decrease`;
  try {
    const taken = await ffmpeg(
      ['-ss', at, '-i', source, '-frames:v', '1', '-vf', scale, '-c:v', 'png', '-y', frame],
      signal
    );
    if (!taken) return false;
    const { webp } = await encodeImageToWebp(frame, 'optimal');
    await writeFile(`${target}.webp`, webp);
    return true;
  } catch {
    return false;
  } finally {
    await rm(frame, { force: true }).catch(() => {});
  }
}

export const mediaKindOf = (media: LandingMedia): 'image' | 'video' =>
  media.kind === 'video' || media.kind === 'embed' ? 'video' : 'image';

/** Where an upload is written until it is known what it is; the preview never serves the name. */
export const uploadPath = (mediaDir: string) =>
  path.join(mediaDir, `.${randomBytes(8).toString('hex')}.upload`);

/** Takes the uploaded file in, in place of this picture or video. The upload is gone after it. */
export async function takeMedia(
  upload: string,
  media: LandingMedia,
  mediaDir: string,
  signal: AbortSignal
): Promise<LandingMediaFile> {
  const id = randomBytes(8).toString('hex');
  const target = path.join(mediaDir, id);
  // What is not finished stays under a hidden name, and goes away with a failure.
  const draft = path.join(mediaDir, `.${id}`);
  try {
    const type = sniffMedia(await readHead(upload));
    // CSS draws no video, and a sheet of small pictures has no other of its kind.
    if (!type || media.sprite || (media.kind === 'background' && type.kind !== 'image'))
      throw new LandingFailure('LANDING_MEDIA_TYPE');
    const { kind } = type;
    const { size } = await stat(upload);
    if (size > (kind === 'image' ? MAX_IMAGE_BYTES : MAX_VIDEO_BYTES))
      throw new LandingFailure('LANDING_TOO_LARGE');
    if (kind === 'image') {
      // A name with the right beginning and nothing after it would be a hole in the page.
      const real =
        !['png', 'jpg', 'gif'].includes(type.extension) || (await probeImage(upload)) !== null;
      if (!real) throw new LandingFailure('LANDING_MEDIA_FAILED');
      const file = `${id}.${type.extension}`;
      await replaceFile(upload, path.join(mediaDir, file));
      return { file, kind, poster: null, size };
    }
    const info = await probeMedia(upload);
    if (!info.codec || !info.width) throw new LandingFailure('LANDING_MEDIA_FAILED');
    const extension = await takeVideo(upload, type, info, draft, signal);
    const poster = await makePoster(`${draft}.${extension}`, info.duration, draft, signal);
    if (signal.aborted) throw new LandingFailure('LANDING_MEDIA_FAILED');
    const file = `${id}.${extension}`;
    await replaceFile(`${draft}.${extension}`, path.join(mediaDir, file));
    if (poster) await replaceFile(`${draft}.webp`, `${target}.poster.webp`);
    const taken = await stat(path.join(mediaDir, file));
    return { file, kind, poster: poster ? `${id}.poster.webp` : null, size: taken.size };
  } finally {
    await Promise.all(
      [upload, `${draft}.mp4`, `${draft}.webm`, `${draft}.webp`].map(file =>
        rm(file, { force: true }).catch(() => {})
      )
    );
  }
}

/** `attachment` with a name old and new browsers read, whatever letters it has. */
export function attachmentHeader(
  original: string | null,
  file: string,
  extension = path.extname(file).toLowerCase()
): string {
  const stem = path.posix.basename(original ?? file).replace(/\.[^.]*$/u, '');
  const name = `${sanitizeFileName(stem).replace(/^(?=con(?:in|out)\$)/iu, '_') || 'media'}${extension}`;
  const plain = name.replace(/[^\w.() -]/gu, '_');
  const full = encodeURIComponent(name).replace(
    /['()*]/gu,
    char => `%${char.charCodeAt(0).toString(16).toUpperCase()}`
  );
  return `attachment; filename="${plain}"; filename*=UTF-8''${full}`;
}
