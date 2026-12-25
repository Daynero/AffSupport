// Apart from `media-metadata.ts`, so that asking about a name does not load the cleaner.

/**
 * File names whose contents can carry identifying metadata and are cleaned on the way out:
 * pictures and video. Everything else (documents, archives, text) leaves as it is.
 */
const METADATA_BEARING_EXTENSIONS = new Set([
  'jpg',
  'jpeg',
  'jfif',
  'png',
  'apng',
  'webp',
  'gif',
  'heic',
  'heif',
  'avif',
  'mp4',
  'm4v',
  'mov',
  'qt',
  '3gp',
  '3g2',
  'mkv',
  'webm',
  'avi',
  'flv',
  'wmv',
  'asf',
  'mpg',
  'mpeg',
  'ts',
  'm2ts',
  'mts',
  'ogv'
]);

export function isMetadataBearingFileName(fileName: string): boolean {
  const dot = fileName.lastIndexOf('.');
  return dot >= 0 && METADATA_BEARING_EXTENSIONS.has(fileName.slice(dot + 1).toLowerCase());
}
