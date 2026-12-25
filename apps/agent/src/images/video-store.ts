import { randomUUID } from 'node:crypto';
import { constants, createWriteStream } from 'node:fs';
import { access, mkdir, stat, unlink } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import type { Readable } from 'node:stream';
import path from 'node:path';
import { RESTITCH_TAIL_VIDEO_EXTENSIONS, type VideoAsset } from '@video-compressor/shared';
import { isMediaToolUnavailableError, probeText } from '../ffmpeg/tools.js';
import { applicationSupportRoot } from '../files/support-dir.js';
import { TAIL_VIDEOS_DIR } from '../files/tail-video-cache.js';

/**
 * The videos a person chose as the compressor's tail (086), kept as files of their own.
 *
 * Like `ImageAssetStore`, and for the same reason: the settings name an asset by id and the
 * bytes live here, so a source folder that is moved or emptied does not take the tail with it.
 * They sit beside the tail caches but in their own folder, which neither cache ever trims — a
 * cache may forget a copy, a person's choice must not be forgotten.
 */

/** One file; a tail is cut from its first minutes, but people keep whole recordings. */
export const MAX_END_VIDEO_BYTES = 4 * 1024 ** 3;

export class VideoAssetError extends Error {
  constructor(public readonly code: string) {
    super(code);
  }
}

export function defaultEndVideoRoot() {
  return (
    process.env.AGENT_END_VIDEO_PATH ??
    path.join(applicationSupportRoot(), TAIL_VIDEOS_DIR, 'local')
  );
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

type VideoExtension = VideoAsset['extension'];

function videoExtension(fileName: string): VideoExtension | null {
  const extension = path.extname(fileName).toLowerCase();
  return (RESTITCH_TAIL_VIDEO_EXTENSIONS as readonly string[]).includes(extension)
    ? (extension as VideoExtension)
    : null;
}

export function isSupportedVideoFile(fileName: string) {
  return videoExtension(fileName) !== null;
}

interface VideoFacts {
  width: number;
  height: number;
  durationSeconds: number | null;
}

/** What the file is, or null when ffprobe cannot find a picture in it. */
export async function probeEndVideo(file: string): Promise<VideoFacts | null> {
  const text = await probeText([
    '-v',
    'error',
    '-select_streams',
    'v:0',
    '-show_entries',
    'stream=width,height,duration:stream_tags=rotate:stream_side_data=rotation:format=duration',
    '-of',
    'json',
    file
  ]);
  if (!text) return null;
  try {
    const json = JSON.parse(text) as {
      streams?: Array<Record<string, any>>;
      format?: { duration?: string };
    };
    const stream = json.streams?.[0];
    const positive = (value: unknown) => {
      const number = Number(value);
      return Number.isFinite(number) && number > 0 ? number : null;
    };
    const width = positive(stream?.width);
    const height = positive(stream?.height);
    if (!width || !height) return null;
    const rotation = Math.abs(
      Number(
        stream?.side_data_list?.find(
          (entry: Record<string, unknown>) => entry.rotation !== undefined
        )?.rotation ??
          stream?.tags?.rotate ??
          0
      ) || 0
    );
    const rotated = rotation % 180 === 90;
    return {
      width: rotated ? height : width,
      height: rotated ? width : height,
      durationSeconds: positive(stream?.duration) ?? positive(json.format?.duration)
    };
  } catch {
    return null;
  }
}

export class VideoAssetStore {
  constructor(private readonly root = defaultEndVideoRoot()) {}

  async import(
    stream: Readable & { truncated?: boolean },
    originalName: string,
    preferredId?: string
  ): Promise<VideoAsset> {
    const extension = videoExtension(originalName);
    if (!extension) {
      stream.resume();
      throw new VideoAssetError('VIDEO_UNSUPPORTED_FORMAT');
    }
    if (preferredId && !UUID.test(preferredId)) {
      stream.resume();
      throw new VideoAssetError('VIDEO_UNAVAILABLE');
    }
    await mkdir(this.root, { recursive: true });
    const id = preferredId ?? randomUUID();
    const destination = path.join(this.root, `${id}${extension}`);
    try {
      await pipeline(stream, createWriteStream(destination, { flags: 'wx' }));
      if (stream.truncated) throw new VideoAssetError('VIDEO_TOO_LARGE');
      const details = await stat(destination);
      if (!details.size || details.size > MAX_END_VIDEO_BYTES)
        throw new VideoAssetError('VIDEO_TOO_LARGE');
      const facts = await probeEndVideo(destination);
      if (!facts) throw new VideoAssetError('VIDEO_DAMAGED');
      return {
        id,
        fileName: path.basename(originalName).slice(0, 255) || `video${extension}`,
        size: details.size,
        durationSeconds: facts.durationSeconds,
        width: facts.width,
        height: facts.height,
        extension
      };
    } catch (error) {
      // `wx` refusing an existing id must not delete the video that already has it.
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST')
        await unlink(destination).catch(() => {});
      if (stream.truncated) throw new VideoAssetError('VIDEO_TOO_LARGE');
      if (error instanceof VideoAssetError) throw error;
      if (isMediaToolUnavailableError(error)) throw new VideoAssetError('TOOL_UNAVAILABLE');
      throw new VideoAssetError('VIDEO_IMPORT_FAILED');
    }
  }

  pathFor(asset: VideoAsset): string {
    if (
      !UUID.test(asset.id) ||
      !(RESTITCH_TAIL_VIDEO_EXTENSIONS as readonly string[]).includes(asset.extension)
    )
      throw new VideoAssetError('VIDEO_UNAVAILABLE');
    const candidate = path.resolve(this.root, `${asset.id}${asset.extension}`);
    if (path.dirname(candidate) !== path.resolve(this.root))
      throw new VideoAssetError('VIDEO_UNAVAILABLE');
    return candidate;
  }

  async exists(asset: VideoAsset) {
    try {
      await access(this.pathFor(asset), constants.R_OK);
      return true;
    } catch {
      return false;
    }
  }

  /** The path of a video that is still there with the size it was added with. */
  async validate(asset: VideoAsset) {
    const filePath = this.pathFor(asset);
    const details = await stat(filePath).catch(() => null);
    if (!details?.isFile()) throw new VideoAssetError('VIDEO_UNAVAILABLE');
    if (details.size !== asset.size) throw new VideoAssetError('VIDEO_DAMAGED');
    return filePath;
  }

  async remove(asset: VideoAsset) {
    await unlink(this.pathFor(asset)).catch(() => {});
  }
}
