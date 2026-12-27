import { LANDING_SCALE_MAX, LANDING_SCALE_MIN, readLandingRoom, type LandingBox } from './size.js';
import { landingHref } from './site.js';
import {
  LANDING_ALIGNS,
  LANDING_CASES,
  LANDING_ENTITY_KEYS,
  LANDING_MAX_ADDED,
  LANDING_MAX_FREE,
  LANDING_MAX_BLOCK_CHARS,
  LANDING_MAX_BLOCKS,
  LANDING_MAX_DRAWN_CHARS,
  LANDING_MAX_LANGUAGES,
  LANDING_MAX_LINKS,
  LANDING_MAX_MEDIA,
  LANDING_MAX_VALUE_CHARS,
  LANDING_SIDES,
  LANDING_UNKNOWN_LANGUAGE,
  type LandingBlock,
  type LandingEntities,
  type LandingEntity,
  type LandingForms,
  type LandingHiddenField,
  type LandingLink,
  type LandingMedia,
  type LandingMediaChange,
  type LandingPage,
  type LandingPictureWords,
  type LandingFreeOn,
  type LandingPlace,
  type LandingSpot,
  type LandingEditState
} from './types.js';
import { isAddedId } from './place.js';
import { isLandingId } from './view.js';

/** The local app's answers and requests under `/api/landing-editor/`. */

export interface LandingProjectView {
  id: string;
  /** Goes up by one with each saved state; a save with an older one is refused. */
  revision: number;
  /** The landing's name, without the folder it lies in. */
  name: string;
  /** The preview server's address, secret included. Pages and media are under it. */
  previewUrl: string;
  /** The first one opens first. */
  pages: LandingPage[];
  links: LandingLink[];
  blocks: LandingBlock[];
  media: LandingMedia[];
  /**
   * Not all of the landing is here: a page could not be read, or it has more texts, media or links
   * than a project holds. What is missing stays in the export as it was.
   */
  partial?: true;
  /** Some of the person's changes found no piece in this reading; the project keeps them. */
  lost?: true;
  /** Files of the archive that could not keep their names, under new ones now. */
  renamed?: { from: string; to: string }[];
  /** An earlier project of this name could not be read: its folder, left where it is. */
  damaged?: string;
  /** Hidden fields of the forms: shown to a person, never changed. */
  hidden?: LandingHiddenField[];
  /** Where a picture or a video can be put. An older agent does not say. */
  spots?: LandingSpot[];
  /** Original boxes of the media by id; empty until the page has measured them. */
  boxes: Record<string, LandingBox[]>;
  /** Files a person brought in, by their name in `media/`. A state names them; Undo may too. */
  files: Record<string, LandingMediaFile>;
  state: LandingEditState;
}

/** The answer to a file dropped on a picture or a video; the page then writes it into the state. */
export interface LandingMediaFile {
  /** Its name in `media/`, for `changeMedia` and for `<previewUrl>m/<file>`. */
  file: string;
  kind: 'image' | 'video';
  /** A video's own frame, a file in `media/` too. */
  poster: string | null;
  size: number;
}

/** A project opened before on this computer, newest first. */
export interface LandingRecentProject {
  id: string;
  name: string;
  openedAt: string;
  /** When the project was last written. A Soty that says it also draws the card's picture. */
  savedAt?: number;
}

export type LandingExportStatus = 'waiting' | 'running' | 'done' | 'failed' | 'canceled';

export interface LandingExportItem {
  language: string;
  status: LandingExportStatus;
  /** 0–100 while running. */
  progress: number;
  /** The result's name without the folder; null until it is there. */
  output: string | null;
  originalBytes: number | null;
  outputBytes: number | null;
  error: LandingEditorError | null;
}

/** The last export of a project; the page asks for it while it is running. */
export interface LandingExportView {
  running: boolean;
  items: LandingExportItem[];
}

export interface LandingSaveRequest {
  revision: number;
  state: LandingEditState;
  boxes?: Record<string, LandingBox[]>;
}

export interface LandingExportRequest {
  languages: string[];
  images: 'optimal' | 'high' | 'original';
  videos: 'optimal' | 'high' | 'original';
  archive: boolean;
  stripMetadata: boolean;
  renameMedia: boolean;
}

export const LANDING_EDITOR_ERRORS = [
  'LANDING_NOT_FOUND',
  'LANDING_NO_HTML',
  'LANDING_UNSAFE_ARCHIVE',
  'LANDING_TOO_LARGE',
  'LANDING_UNREADABLE',
  'LANDING_PROJECT_VERSION',
  'REVISION_CONFLICT',
  'LANDING_STATE_INVALID',
  'LANDING_MEDIA_TYPE',
  'LANDING_MEDIA_FAILED',
  'LANDING_EXPORT_FAILED',
  'LANDING_EXPORT_RUNNING',
  'LANDING_NO_SPACE',
  'LANDING_SAVE_FAILED'
] as const;
export type LandingEditorError = (typeof LANDING_EDITOR_ERRORS)[number];

type Dict = Record<string, unknown>;

function dict(value: unknown, max: number): Dict | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  return Object.keys(value).length <= max ? (value as Dict) : null;
}

const LANGUAGE = /^[a-z]{2,3}(?:-(?:[A-Z]{2}|[A-Z][a-z]{3}))?$/u;

export function isLandingLanguage(value: unknown): value is string {
  return typeof value === 'string' && LANGUAGE.test(value);
}

function mapValues<Value>(
  value: unknown,
  max: number,
  key: (name: string) => boolean,
  read: (item: unknown) => Value | null
): Record<string, Value> | null {
  const source = dict(value, max);
  if (!source) return null;
  const result: Record<string, Value> = {};
  for (const [name, item] of Object.entries(source)) {
    const next = key(name) ? read(item) : null;
    if (next === null) return null;
    result[name] = next;
  }
  return result;
}

const text = (max: number) => (value: unknown) =>
  typeof value === 'string' && value.length <= max ? value : null;

/** Tokens and marks make a stored template a little longer than the text it came from. */
const readTemplates = (value: unknown) =>
  mapValues(value, LANDING_MAX_BLOCKS, isLandingId, text(LANDING_MAX_BLOCK_CHARS * 2));

const readForms = (value: unknown): LandingForms | null =>
  mapValues(
    value,
    LANDING_CASES.length,
    name => (LANDING_CASES as readonly string[]).includes(name),
    text(LANDING_MAX_VALUE_CHARS)
  );

const languageKey = (name: string) => name === LANDING_UNKNOWN_LANGUAGE || isLandingLanguage(name);

function readEntity(value: unknown): LandingEntity | null {
  const source = dict(value, 8);
  const shortText = text(LANDING_MAX_VALUE_CHARS);
  const found = source?.found === null ? null : shortText(source?.found);
  const current = shortText(source?.value);
  const forms = mapValues(source?.forms, LANDING_MAX_LANGUAGES, languageKey, readForms);
  if (!source || current === null || !forms || (found === null && source.found !== null))
    return null;
  if (source.first === undefined) return { found, value: current, forms };
  const kept = dict(source.first, 2);
  const firstForms = mapValues(kept?.forms, LANDING_MAX_LANGUAGES, languageKey, readForms);
  const firstShort = mapValues(kept?.short, LANDING_MAX_LANGUAGES, languageKey, readForms);
  if (!firstForms || !firstShort) return null;
  return { found, value: current, forms, first: { forms: firstForms, short: firstShort } };
}

const MEDIA_FILE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,120}$/u;

function readMediaChange(value: unknown): LandingMediaChange | null {
  const source = dict(value, 2);
  if (!source) return null;
  const { file, scale } = source;
  // A plain name inside the project's `media/` folder: never a path.
  if (file !== undefined && (typeof file !== 'string' || !MEDIA_FILE.test(file))) return null;
  if (
    scale !== undefined &&
    (!Number.isInteger(scale) ||
      (scale as number) < LANDING_SCALE_MIN ||
      (scale as number) > LANDING_SCALE_MAX)
  )
    return null;
  return {
    ...(file === undefined ? {} : { file: file as string }),
    ...(scale === undefined || (scale === 100 && file === undefined)
      ? {}
      : { scale: scale as number })
  };
}

/** The landing's own media and the added ones; each may have a file, a size and a place. */
const MAX_PLACES = LANDING_MAX_MEDIA + LANDING_MAX_ADDED;
const MAX_AT = 1e8;

/**
 * One place, field by field. Anything it does not know is refused rather than dropped: a project of
 * a newer Soty must not lose a part of its layout by being saved here.
 */
export function readLandingPlace(value: unknown): LandingPlace | null {
  const source = dict(value, 5);
  if (!source) return null;
  const { to, align, free, phone, gone, ...unknown } = source;
  if (Object.keys(unknown).length) return null;
  const place: LandingPlace = {};
  if (to !== undefined) {
    const { at, side, ...more } = dict(to, 2) ?? {};
    const known = LANDING_SIDES.find(one => one === side);
    if (Object.keys(more).length || !known) return null;
    if (!Number.isInteger(at) || (at as number) < 0 || (at as number) > MAX_AT) return null;
    place.to = { at: at as number, side: known };
  }
  if (align !== undefined) {
    const known = LANDING_ALIGNS.find(one => one === align);
    if (!known) return null;
    place.align = known;
  }
  for (const [on, given] of Object.entries({ free, phone })) {
    if (given === undefined) continue;
    const { x, y, ...more } = dict(given, 2) ?? {};
    const within = (one: unknown): one is number =>
      typeof one === 'number' && Number.isFinite(one) && Math.abs(one) <= LANDING_MAX_FREE;
    if (Object.keys(more).length || !within(x) || !within(y)) return null;
    place[on as LandingFreeOn] = { x, y };
  }
  if (gone !== undefined) {
    if (gone !== true) return null;
    place.gone = true;
  }
  return place;
}

function readAdded(value: unknown): { page: string } | null {
  const { page, ...more } = dict(value, 1) ?? {};
  if (Object.keys(more).length || typeof page !== 'string') return null;
  return page && page.length <= 1_000 ? { page } : null;
}

export function readPictureWords(value: unknown): LandingPictureWords | null {
  const source = dict(value, 4);
  const words = text(LANDING_MAX_DRAWN_CHARS)(source?.text);
  if (!words?.trim()) return null;
  const { language } = source!;
  if (language !== null && !isLandingLanguage(language)) return null;
  return { text: words, language };
}

/** Reads a state from a request or a project file; null when any part of it does not fit. */
export function readLandingState(value: unknown): LandingEditState | null {
  const source = dict(value, 20);
  if (!source) return null;
  const { language, languages } = source;
  if (language !== null && !isLandingLanguage(language)) return null;
  if (
    !Array.isArray(languages) ||
    languages.length > LANDING_MAX_LANGUAGES ||
    !languages.every(isLandingLanguage) ||
    new Set(languages).size !== languages.length
  )
    return null;
  const templates = readTemplates(source.templates);
  const translations = mapValues(
    source.translations,
    LANDING_MAX_LANGUAGES,
    isLandingLanguage,
    readTemplates
  );
  const edits = mapValues(source.edits, LANDING_MAX_LANGUAGES + 1, languageKey, readTemplates);
  const media = mapValues(source.media, MAX_PLACES, isLandingId, readMediaChange);
  // A project saved before pictures were looked at has no such field.
  const pictures =
    source.pictures === undefined
      ? {}
      : mapValues(source.pictures, MAX_PLACES, isLandingId, item =>
          typeof item === 'boolean' ? item : null
        );
  const drawn =
    source.drawn === undefined
      ? {}
      : mapValues(source.drawn, MAX_PLACES, isLandingId, readPictureWords);
  // Nor has one saved before links could be changed.
  const links =
    source.links === undefined
      ? {}
      : mapValues(source.links, LANDING_MAX_LINKS, isLandingId, landingHref);
  // Nor one saved before pictures could be moved and added.
  const places =
    source.places === undefined
      ? {}
      : mapValues(source.places, MAX_PLACES, isLandingId, readLandingPlace);
  const added =
    source.added === undefined
      ? {}
      : mapValues(source.added, LANDING_MAX_ADDED, isAddedId, readAdded);
  const given = dict(source.entities, LANDING_ENTITY_KEYS.length);
  const person = readEntity(given?.person);
  const product = readEntity(given?.product);
  const price = readEntity(given?.price);
  const oldPrice = readEntity(given?.oldPrice);
  const short = mapValues(
    dict(given?.person, 8)?.short,
    LANDING_MAX_LANGUAGES,
    languageKey,
    readForms
  );
  if (!templates || !translations || !edits || !media || !links) return null;
  if (!pictures || !drawn || !places || !added) return null;
  if (!person || !product || !price || !oldPrice || !short) return null;
  const entities: LandingEntities = { person: { ...person, short }, product, price, oldPrice };
  return {
    language,
    languages,
    templates,
    translations,
    edits,
    entities,
    media,
    pictures,
    drawn,
    links,
    places,
    added
  };
}

export function readLandingBoxes(value: unknown): Record<string, LandingBox[]> | null {
  return mapValues(value, MAX_PLACES, isLandingId, item => {
    if (!Array.isArray(item) || item.length > 20) return null;
    const boxes: LandingBox[] = [];
    for (const one of item) {
      const box = dict(one, 6);
      const numbers = [box?.v, box?.w, box?.h, box?.x];
      if (!numbers.every(n => typeof n === 'number' && Number.isFinite(n) && Math.abs(n) <= 1e6))
        return null;
      const [v, w, h, x] = numbers as [number, number, number, number];
      if (v <= 0 || w < 0 || h < 0) return null;
      boxes.push({ v, w, h, x, ...readLandingRoom(box!) });
    }
    return boxes;
  });
}

export function readLandingExport(value: unknown): LandingExportRequest | null {
  const source = dict(value, 10);
  if (!source) return null;
  const { languages, images, videos, archive, stripMetadata, renameMedia } = source;
  const quality = (one: unknown): one is LandingExportRequest['images'] =>
    one === 'optimal' || one === 'high' || one === 'original';
  const ok =
    Array.isArray(languages) &&
    languages.length > 0 &&
    languages.length <= LANDING_MAX_LANGUAGES &&
    languages.every(code => typeof code === 'string' && languageKey(code)) &&
    new Set(languages).size === languages.length;
  if (!ok || !quality(images) || !quality(videos)) return null;
  if (typeof archive !== 'boolean' || typeof stripMetadata !== 'boolean') return null;
  if (typeof renameMedia !== 'boolean') return null;
  return { languages, images, videos, archive, stripMetadata, renameMedia };
}
