import { createHash, randomBytes } from 'node:crypto';
import { createReadStream, readFileSync } from 'node:fs';
import { lstat, mkdir, open, readdir, readFile, realpath, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import {
  emptyLandingState,
  isAddedId,
  isLandingLanguage,
  LANDING_MAX_ADDED,
  LANDING_PROJECT_VERSION,
  LANDING_UNKNOWN_LANGUAGE,
  readLandingBoxes,
  readLandingPlace,
  readLandingState,
  sourceLanguage,
  type LandingBox,
  type LandingEditState,
  type LandingMediaChange,
  type LandingPictureWords,
  type LandingMediaFile,
  type LandingPlace,
  type LandingProjectView,
  type LandingRecentProject,
  type LandingSaveRequest
} from '@video-compressor/shared';
import {
  UPLOADED_LANDING_OUTPUT_FOLDER,
  writableUploadedOutputDir
} from '../files/output-destination.js';
import { replaceFile } from '../files/replace-file.js';
import { applicationSupportRoot } from '../files/support-dir.js';
import { detectLandingRoot } from '../landing/scan.js';
import { landingNameFromSource } from '../landing/workspace.js';
import { sanitizeFileName } from '../platform/platform.js';
import { isNotWritable, LandingFailure, saveFailure } from './errors.js';
import { baseFile, readLanding, type Landing } from './landing.js';
import { MEDIA_NAME, startPreview, type PreviewServer } from './serve.js';
import { THUMBNAILS } from './thumbnail.js';
import { buildLanding } from './build.js';
import { copyLanding, listFolder, PROJECT_SUFFIX, unpackLanding } from './unpack.js';

/**
 * A project is a folder beside the landing: `source/` as it came and never written to again,
 * `media/` with a person's own files, and `project.json` with what was changed.
 */

const PROJECT_FILE = 'project.json';
const MAX_PROJECT_BYTES = 64 * 1024 * 1024;
const MAX_NAME_CHARS = 120;
/** Each open project holds a preview server and the landing's text in memory. */
const MAX_OPEN = 8;
const MAX_RECENT = 20;

/** What an edit was made on, to find the same text if a later version reads the page otherwise. */
interface StoredBlock {
  id: string;
  page: string;
  source: string;
  attribute?: string;
}

interface StoredMedia {
  id: string;
  kind: string;
  page: string;
  file: string | null;
}

interface StoredLink {
  id: string;
  page: string;
  href: string;
}

/** What a person, or a paid step, made for one text. */
interface KeptBlock {
  template?: string;
  translations?: Record<string, string>;
  edits?: Record<string, string>;
}

interface KeptMedia {
  change?: LandingMediaChange;
  picture?: boolean;
  drawn?: LandingPictureWords;
  boxes?: LandingBox[];
  place?: LandingPlace;
}

/** A field a person added to a page that is not read now. */
interface KeptAdded {
  page: string;
  change?: LandingMediaChange;
  place?: LandingPlace;
}

/**
 * What the newest reading of the landing has no piece for. It waits under the piece's own name (what
 * it was, and which of the equal ones) and goes back when a later reading has that piece again.
 */
interface LostWork {
  blocks: Record<string, KeptBlock>;
  media: Record<string, KeptMedia>;
  links: Record<string, string>;
  added?: Record<string, KeptAdded>;
}

interface ProjectFile {
  version: number;
  id: string;
  name: string;
  revision: number;
  /** The landing's own folder inside `source/`, when the archive wraps it in one. */
  root: string;
  /** Tells the same landing opened again; the file's content, not its place. */
  fingerprint: string;
  blocks: StoredBlock[];
  media: StoredMedia[];
  /** null for a project saved before links were read. */
  links: StoredLink[] | null;
  state: LandingEditState;
  boxes: Record<string, LandingBox[]>;
  files: Record<string, LandingMediaFile>;
  lost?: LostWork;
  /** Files of the archive that could not keep their names; the person is told. */
  renamed?: { from: string; to: string }[];
  /** The folder of an earlier project of this name whose file could not be read. */
  damaged?: string;
}

async function hashFile(file: string, hash = createHash('sha256')) {
  await pipeline(createReadStream(file), async function (source) {
    for await (const chunk of source) hash.update(chunk as Buffer);
  });
  return hash;
}

/** Writes beside the file and puts the new one in its place, so a cut-off write loses nothing. */
async function writeFileSafely(file: string, text: string): Promise<void> {
  const temporary = `${file}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    const handle = await open(temporary, 'wx', 0o600);
    try {
      await handle.writeFile(text, 'utf8');
      await handle.sync();
    } finally {
      await handle.close();
    }
    await replaceFile(temporary, file);
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => {});
    throw error;
  }
}

function readMediaFiles(value: unknown): Record<string, LandingMediaFile> {
  const files: Record<string, LandingMediaFile> = {};
  for (const [name, one] of Object.entries((value ?? {}) as Record<string, LandingMediaFile>)) {
    const { kind, poster, size } = one ?? {};
    if (!MEDIA_NAME.test(name) || (kind !== 'image' && kind !== 'video')) continue;
    if (poster !== null && !(typeof poster === 'string' && MEDIA_NAME.test(poster))) continue;
    files[name] = { file: name, kind, poster, size: Number.isFinite(size) ? size : 0 };
  }
  return files;
}

const isObject = (value: unknown): value is object =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** A language is a key of an object: `__proto__` from a stranger's file would reach them all. */
function readKeptBlock(one: object): KeptBlock {
  const { template, translations, edits } = one as Partial<Record<keyof KeptBlock, unknown>>;
  const texts = (all: unknown) =>
    Object.fromEntries(
      Object.entries(isObject(all) ? all : {}).filter(
        ([language, text]) => isLandingLanguage(language) && typeof text === 'string'
      )
    ) as Record<string, string>;
  return {
    ...(typeof template === 'string' ? { template } : {}),
    ...(translations === undefined ? {} : { translations: texts(translations) }),
    ...(edits === undefined ? {} : { edits: texts(edits) })
  };
}

/** Only the shape: what of it goes back into the state is checked there, like the rest. */
function readLost(value: unknown): LostWork {
  const part = <T>(all: unknown, fits: (one: unknown) => boolean) =>
    Object.fromEntries(
      Object.entries(isObject(all) ? all : {}).filter(([, one]) => fits(one))
    ) as Record<string, T>;
  const { blocks, media, links, added } = (isObject(value) ? value : {}) as Partial<LostWork>;
  // A place that makes no sense goes alone: the file and the size it came with are still work.
  const placed = <T extends { place?: LandingPlace }>(all: Record<string, T>) =>
    Object.fromEntries(
      Object.entries(all).map(([name, { place, ...rest }]) => {
        const read = place === undefined ? null : readLandingPlace(place);
        return [name, (read ? { ...rest, place: read } : rest) as T];
      })
    );
  const fields = Object.entries(placed(part<KeptAdded>(added, isObject))).filter(
    ([id, { page }]) => isAddedId(id) && typeof page === 'string'
  );
  return {
    blocks: Object.fromEntries(
      Object.entries(part<object>(blocks, isObject)).map(([name, one]) => [
        name,
        readKeptBlock(one)
      ])
    ),
    media: placed(part<KeptMedia>(media, isObject)),
    links: part<string>(links, one => typeof one === 'string'),
    ...(fields.length ? { added: Object.fromEntries(fields) } : {})
  };
}

const MAX_RENAMED_SHOWN = 100;

/** The name goes into the results' own: whatever the file says, it is one plain name. */
const plainName = (name: string) =>
  sanitizeFileName(path.posix.basename(name.replace(/\\/gu, '/')).slice(0, MAX_NAME_CHARS)) ||
  'landing';

/**
 * A project may have been handed over by somebody. A link in it would read, or write over, any file
 * of this computer, so its own folders have to be folders and its files plain files.
 */
async function refuseLinks(folder: string, { root, files }: ProjectFile): Promise<void> {
  const folders = ['source', 'media', THUMBNAILS];
  let inside = 'source';
  for (const part of root.split(/[\\/]/u).filter(Boolean))
    folders.push((inside = path.join(inside, part)));
  const names = Object.values(files).flatMap(({ file, poster }) =>
    poster ? [file, poster] : [file]
  );
  const check = async (name: string, directory: boolean) => {
    const info = await lstat(path.join(folder, name)).catch(() => null);
    if (info && !(directory ? info.isDirectory() : info.isFile()))
      throw new LandingFailure('LANDING_UNREADABLE');
  };
  for (const name of folders) await check(name, true);
  for (const name of names) await check(path.join('media', name), false);
}

async function readProjectFile(folder: string): Promise<ProjectFile> {
  const file = path.join(folder, PROJECT_FILE);
  const info = await lstat(file);
  if (!info.isFile() || info.size > MAX_PROJECT_BYTES)
    throw new LandingFailure('LANDING_UNREADABLE');
  let source: Partial<ProjectFile>;
  try {
    source = JSON.parse(await readFile(file, 'utf8')) as Partial<ProjectFile>;
  } catch {
    throw new LandingFailure('LANDING_UNREADABLE');
  }
  if (typeof source?.version === 'number' && source.version > LANDING_PROJECT_VERSION)
    throw new LandingFailure('LANDING_PROJECT_VERSION');
  const state = readLandingState(source?.state);
  const { id, name, revision, root, fingerprint, blocks, media, links } = source ?? {};
  if (
    !state ||
    typeof id !== 'string' ||
    !/^[a-f0-9]{32}$/u.test(id) ||
    typeof name !== 'string' ||
    !Number.isSafeInteger(revision) ||
    typeof root !== 'string' ||
    // The folder may have been handed over by somebody: it must not lead out of itself.
    path.isAbsolute(root) ||
    root.split(/[\\/]/u).includes('..') ||
    typeof fingerprint !== 'string' ||
    !Array.isArray(blocks) ||
    !Array.isArray(media)
  )
    throw new LandingFailure('LANDING_UNREADABLE');
  return {
    version: LANDING_PROJECT_VERSION,
    id,
    name: plainName(name),
    revision: revision!,
    root,
    fingerprint,
    blocks,
    media,
    links: Array.isArray(links) ? links : null,
    state,
    boxes: readLandingBoxes(source.boxes) ?? {},
    files: readMediaFiles(source.files),
    lost: readLost(source.lost),
    ...(typeof source.damaged === 'string' ? { damaged: source.damaged } : {}),
    ...(Array.isArray(source.renamed)
      ? {
          renamed: source.renamed.filter(
            one => typeof one?.from === 'string' && typeof one.to === 'string'
          )
        }
      : {})
  };
}

const storedBlocks = (landing: Landing): StoredBlock[] =>
  landing.blocks.map(({ id, page, source, attribute }) => ({
    id,
    page,
    source,
    ...(attribute ? { attribute } : {})
  }));

const storedMedia = (landing: Landing): StoredMedia[] =>
  landing.media.map(({ id, kind, page, file }) => ({ id, kind, page, file }));

const storedLinks = (landing: Landing): StoredLink[] =>
  landing.links.map(({ id, page, href }) => ({ id, page, href }));

/** Each piece by a name a new reading keeps: the second of two equal texts stays the second. */
function named<T extends { id: string }>(
  items: readonly T[],
  what: (item: T) => unknown[]
): Map<string, string> {
  const seen = new Map<string, number>();
  return new Map(
    items.map(item => {
      const key = JSON.stringify(what(item));
      const count = seen.get(key) ?? 0;
      seen.set(key, count + 1);
      return [`${count} ${key}`, item.id] as const;
    })
  );
}

/**
 * Takes what hangs on the old ids, and what waited since an earlier reading, to the new ids. What
 * finds no piece is not thrown away: it goes on waiting.
 */
function carry<Kept>(
  before: ReadonlyMap<string, string>,
  after: ReadonlyMap<string, string>,
  of: (id: string) => Kept | undefined,
  lost: Record<string, Kept> = {}
): { found: [string, Kept][]; left: Record<string, Kept> } {
  const all = new Map(Object.entries(lost));
  for (const [name, id] of before) {
    const kept = of(id);
    if (kept !== undefined) all.set(name, kept);
  }
  const found: [string, Kept][] = [];
  const left: [string, Kept][] = [];
  for (const [name, kept] of all) {
    const id = after.get(name);
    if (id === undefined) left.push([name, kept]);
    else found.push([id, kept]);
  }
  return { found, left: Object.fromEntries(left) };
}

function only<Kept, Value>(
  found: readonly [string, Kept][],
  read: (kept: Kept) => Value | undefined
): Record<string, Value> {
  return Object.fromEntries(
    found.flatMap(([id, kept]) => {
      const value = read(kept);
      return value === undefined ? [] : [[id, value]];
    })
  ) as Record<string, Value>;
}

function keptBlock(state: LandingEditState, id: string): KeptBlock | undefined {
  const inLanguages = (all: LandingEditState['edits']) => {
    const own = Object.entries(all).flatMap(([language, texts]) =>
      texts[id] === undefined ? [] : [[language, texts[id]] as const]
    );
    return own.length ? Object.fromEntries(own) : undefined;
  };
  const template = state.templates[id];
  const translations = inLanguages(state.translations);
  const edits = inLanguages(state.edits);
  if (template === undefined && !translations && !edits) return undefined;
  return {
    ...(template === undefined ? {} : { template }),
    ...(translations ? { translations } : {}),
    ...(edits ? { edits } : {})
  };
}

function keptMedia({ state, boxes }: ProjectFile, id: string): KeptMedia | undefined {
  const kept: KeptMedia = {
    ...(state.media[id] ? { change: state.media[id] } : {}),
    ...(state.pictures[id] === undefined ? {} : { picture: state.pictures[id] }),
    ...(state.drawn[id] ? { drawn: state.drawn[id] } : {}),
    ...(boxes[id] ? { boxes: boxes[id] } : {}),
    ...(state.places[id] ? { place: state.places[id] } : {})
  };
  return Object.keys(kept).length ? kept : undefined;
}

/** Texts by language and then by block, out of what each block kept. */
function textsOf(
  found: readonly [string, KeptBlock][],
  field: 'translations' | 'edits',
  state: LandingEditState
): LandingEditState['edits'] {
  const all: LandingEditState['edits'] = {};
  for (const [id, kept] of found)
    for (const [language, text] of Object.entries(kept[field] ?? {})) {
      // Typed before the landing's language was known, and found out while it waited.
      const into = language === LANDING_UNKNOWN_LANGUAGE ? sourceLanguage(state) : language;
      (all[into] ??= {})[id] = text;
    }
  return all;
}

/**
 * Added fields hang on their page alone. One whose page is not read now waits with the rest, and
 * gets a new number when its own was given to another meanwhile.
 */
function carryAdded({ state, lost }: ProjectFile, landing: Landing) {
  const all = Object.entries(state.added).map(([id, { page }]): [string, KeptAdded] => [
    id,
    {
      page,
      ...(state.media[id] ? { change: state.media[id] } : {}),
      ...(state.places[id] ? { place: state.places[id] } : {})
    }
  ]);
  const taken = new Set(all.map(([id]) => id));
  let number = 0;
  for (const [id, kept] of Object.entries(lost?.added ?? {})) {
    let free = id;
    while (taken.has(free)) free = `n${(number += 1)}`;
    taken.add(free);
    all.push([free, kept]);
  }
  // More than a project holds would not open at all: the rest wait on.
  const here = all.filter(([, { page }]) => landing.pages.has(page)).slice(0, LANDING_MAX_ADDED);
  const found = new Set(here.map(([id]) => id));
  return { found: here, left: Object.fromEntries(all.filter(([id]) => !found.has(id))) };
}

/** A newer app may read the same page into other pieces: edits move to the same words. */
function followLanding(file: ProjectFile, landing: Landing): ProjectFile | null {
  const blocks = storedBlocks(landing);
  const media = storedMedia(landing);
  const links = storedLinks(landing);
  const same = (before: unknown, after: unknown) =>
    JSON.stringify(before) === JSON.stringify(after);
  if (
    same(blocks, file.blocks) &&
    same(media, file.media) &&
    (file.links === null || same(links, file.links)) &&
    Object.values(file.state.added).every(({ page }) => landing.pages.has(page))
  )
    return null;
  const { state, lost } = file;
  const blockName = (one: StoredBlock) => [one.page, one.source, one.attribute];
  const mediaName = (one: StoredMedia) => [one.page, one.kind, one.file];
  const linkName = (one: StoredLink) => [one.page, one.href];
  const texts = carry(
    named(file.blocks, blockName),
    named(blocks, blockName),
    id => keptBlock(state, id),
    lost?.blocks
  );
  const [mediaBefore, mediaNow] = [named(file.media, mediaName), named(media, mediaName)];
  const shown = carry(mediaBefore, mediaNow, id => keptMedia(file, id), lost?.media);
  const added = carryAdded(file, landing);
  const led = carry(
    named(file.links ?? [], linkName),
    named(links, linkName),
    id => state.links[id],
    lost?.links
  );
  // Those put beside one piece stand in the order of the list, so the order goes along as well.
  const turns = new Map(Object.keys(state.places).map((id, turn) => [id, turn]));
  const idsBefore = new Map(
    [...mediaBefore].flatMap(([name, id]) =>
      mediaNow.has(name) ? [[mediaNow.get(name)!, id]] : []
    )
  );
  const turnOf = (id: string) => turns.get(idsBefore.get(id) ?? id) ?? Infinity;
  const placed = [...shown.found, ...(added.found as [string, KeptMedia][])]
    .filter(([, kept]) => kept.place)
    .sort(([a], [b]) => (turnOf(a) === turnOf(b) ? 0 : turnOf(a) - turnOf(b)));
  return {
    ...file,
    blocks,
    media,
    links,
    boxes: readLandingBoxes(only(shown.found, kept => kept.boxes)) ?? {},
    state: {
      ...state,
      templates: only(texts.found, kept => kept.template),
      translations: textsOf(texts.found, 'translations', state),
      edits: textsOf(texts.found, 'edits', state),
      media: {
        ...only(shown.found, kept => kept.change),
        ...only(added.found, kept => kept.change)
      },
      pictures: only(shown.found, kept => kept.picture),
      drawn: only(shown.found, kept => kept.drawn),
      links: Object.fromEntries(led.found),
      places: only(placed, kept => kept.place),
      added: only(added.found, ({ page }) => ({ page }))
    },
    lost: {
      blocks: texts.left,
      media: shown.left,
      links: led.left,
      ...(Object.keys(added.left).length ? { added: added.left } : {})
    }
  };
}

/** Whether something a person made waits for a piece; a model's look at a picture is not that. */
const lostWork = ({ blocks, media, links, added = {} }: LostWork) =>
  Object.keys(blocks).length > 0 ||
  Object.keys(links).length > 0 ||
  Object.keys(added).length > 0 ||
  Object.values(media).some(one => one.change ?? one.place);

/**
 * 1 for as long as an older Soty loses nothing by opening the project: it would drop the places
 * and the width of the original given to another file without a word, and refuse the whole project
 * for a video in place of a picture.
 */
function versionOf({ state, media, files, lost }: ProjectFile): number {
  const strange = (kind: string | undefined, change: LandingMediaChange | undefined) => {
    const file = change?.file === undefined ? undefined : files[change.file];
    return file !== undefined && (file.kind !== fileKindFor(kind) || change?.scale === 100);
  };
  const kinds = new Map(media.map(({ id, kind }) => [id, kind]));
  const waiting = Object.entries(lost?.media ?? {});
  const newer =
    Object.keys(state.places).length > 0 ||
    Object.keys(state.added).length > 0 ||
    Object.keys(lost?.added ?? {}).length > 0 ||
    Object.entries(state.media).some(([id, change]) => strange(kinds.get(id), change)) ||
    waiting.some(([name, { place, change }]) => place || strange(kindInName(name), change));
  return newer ? LANDING_PROJECT_VERSION : 1;
}

const fileKindFor = (kind: string | undefined) =>
  kind === 'video' || kind === 'embed' ? 'video' : 'image';

/** Lost pieces are known by what they were: `0 ["index.html","video","v/a.mp4"]`. */
function kindInName(name: string): string | undefined {
  try {
    const what = JSON.parse(name.slice(name.indexOf(' ') + 1)) as unknown;
    return Array.isArray(what) && typeof what[1] === 'string' ? what[1] : undefined;
  } catch {
    return undefined;
  }
}

/** A state may name only what this landing has: an export must not meet a stranger. */
function fitsLanding(
  landing: Landing,
  state: LandingEditState,
  files: Record<string, LandingMediaFile>
): boolean {
  const known = (all: object, ids: { has: (id: string) => boolean }) =>
    Object.keys(all).every(id => ids.has(id));
  const blocks = new Set(landing.blocks.map(block => block.id));
  const media = new Map(landing.media.map(one => [one.id, one]));
  const shown = new Set([...media.keys(), ...Object.keys(state.added)]);
  const texts = [
    state.templates,
    ...Object.values(state.translations),
    ...Object.values(state.edits)
  ];
  return (
    texts.every(one => known(one, blocks)) &&
    known(state.links, new Set(landing.links.map(link => link.id))) &&
    known(state.pictures, shown) &&
    known(state.drawn, shown) &&
    known(state.places, shown) &&
    Object.values(state.added).every(({ page }) => landing.pages.has(page)) &&
    Object.entries(state.media).every(([id, { file }]) => {
      if (!shown.has(id) || file === undefined) return shown.has(id);
      if (!Object.hasOwn(files, file)) return false;
      const one = media.get(id);
      return !one?.sprite && (one?.kind !== 'background' || files[file]!.kind === 'image');
    })
  );
}

/** What a project's folder holds, fitted to its landing as it reads now. Nothing is written. */
async function readProject(folder: string) {
  const file = await readProjectFile(folder);
  await refuseLinks(folder, file);
  const landing = await readLanding(path.join(folder, 'source', file.root));
  if (!landing.pages.size)
    throw new LandingFailure(landing.unread.length ? 'LANDING_UNREADABLE' : 'LANDING_NO_HTML');
  const moved = followLanding(file, landing);
  if (moved && !readLandingState(moved.state)) throw new LandingFailure('LANDING_UNREADABLE');
  const next = { ...(moved ?? { ...file, links: storedLinks(landing) }) };
  // What a model said of a picture is no loss; older apps kept it for pictures that are gone.
  const shown = new Set([...landing.media.map(({ id }) => id), ...Object.keys(next.state.added)]);
  const here = <Value>(all: Record<string, Value>) =>
    Object.fromEntries(Object.entries(all).filter(([id]) => shown.has(id)));
  next.state = {
    ...next.state,
    pictures: here(next.state.pictures),
    drawn: here(next.state.drawn)
  };
  if (!fitsLanding(landing, next.state, next.files)) throw new LandingFailure('LANDING_UNREADABLE');
  next.version = versionOf(next);
  return { file, landing, moved, next };
}

export class LandingProject {
  usedAt = Date.now();
  private last: Promise<unknown> = Promise.resolve();
  private closed = false;

  private constructor(
    readonly folder: string,
    /** The same folder however it was reached: over a link, or in other letters. */
    readonly place: string,
    readonly landing: Landing,
    private file: ProjectFile,
    private readonly preview: PreviewServer
  ) {}

  static async load(
    folder: string,
    frameAncestors: readonly string[],
    freshId = false
  ): Promise<LandingProject> {
    const read = await readProject(folder);
    let { file } = read;
    const { landing, moved } = read;
    const next = freshId ? { ...read.next, id: randomBytes(16).toString('hex') } : read.next;
    if (moved || freshId) {
      const target = path.join(folder, PROJECT_FILE);
      try {
        if (moved && file.revision > 0)
          await writeFileSafely(`${target}.before`, await readFile(target, 'utf8'));
        await writeFileSafely(target, JSON.stringify(next));
      } catch (error) {
        throw saveFailure(error);
      }
    }
    file = next;
    const mediaDir = path.join(folder, 'media');
    await mkdir(mediaDir, { recursive: true });
    await sweep(folder, LEFT_IN_PROJECT);
    await sweep(mediaDir, LEFT_IN_MEDIA);
    await sweep(path.join(folder, THUMBNAILS), LEFT_IN_MEDIA);
    await sweep(path.dirname(folder), LEFT_BESIDE);
    const opened: { project?: LandingProject } = {};
    const state = () => opened.project?.state ?? next.state;
    const preview = await startPreview({ landing, mediaDir, frameAncestors, state });
    return (opened.project = new LandingProject(
      folder,
      await realpath(folder),
      landing,
      file,
      preview
    ));
  }

  get id() {
    return this.file.id;
  }
  get name() {
    return this.file.name;
  }
  get state() {
    return this.file.state;
  }
  get boxes() {
    return this.file.boxes;
  }
  get files() {
    return this.file.files;
  }
  get previewUrl() {
    return this.preview.url;
  }
  get mediaDir() {
    return path.join(this.folder, 'media');
  }

  view(): LandingProjectView {
    const { id, revision, name, boxes, files, state, renamed, damaged, lost } = this.file;
    const { pages, links, blocks, media, spots } = this.landing;
    return {
      id,
      revision,
      name,
      previewUrl: this.preview.url,
      pages: [...pages.values()].map(({ page, title, base }) => {
        // A base of another site goes once a link is changed, and leaves the page's own folder.
        const from = base === null ? null : baseFile(page, base);
        const folder = from === null ? null : path.posix.dirname(from);
        return {
          path: page,
          title: title || path.posix.basename(page),
          ...(folder === null ? {} : { base: folder === '.' ? '' : folder })
        };
      }),
      links,
      blocks,
      media,
      spots,
      ...(this.landing.partial ? { partial: true as const } : {}),
      ...(lost && lostWork(lost) ? { lost: true as const } : {}),
      ...(renamed?.length ? { renamed } : {}),
      ...(this.landing.hidden.length ? { hidden: this.landing.hidden } : {}),
      // Said until the person starts on the new one.
      ...(damaged && !revision ? { damaged } : {}),
      boxes,
      files,
      state
    };
  }

  /** One write at a time, each from what the one before it left. */
  private update(change: (file: ProjectFile) => ProjectFile): Promise<ProjectFile> {
    // The folder may be opened anew by now, and that one writes the file.
    if (this.closed) return Promise.reject(new LandingFailure('LANDING_NOT_FOUND'));
    const next = this.last
      .catch(() => {})
      .then(async () => {
        const changed = change(this.file);
        const file = { ...changed, version: versionOf(changed) };
        try {
          await writeFileSafely(path.join(this.folder, PROJECT_FILE), JSON.stringify(file));
        } catch (error) {
          throw saveFailure(error);
        }
        this.file = file;
        return file;
      });
    this.last = next;
    return next;
  }

  async save({ revision, state, boxes }: LandingSaveRequest): Promise<number> {
    const saved = await this.update(file => {
      if (file.revision !== revision) throw new LandingFailure('REVISION_CONFLICT');
      if (!fitsLanding(this.landing, state, file.files))
        throw new LandingFailure('LANDING_STATE_INVALID');
      return { ...file, state, boxes: boxes ?? file.boxes, revision: revision + 1 };
    });
    return saved.revision;
  }

  async addFile(file: LandingMediaFile): Promise<void> {
    await this.update(before => ({ ...before, files: { ...before.files, [file.file]: file } }));
  }

  /** Everything asked for so far is on the disk. */
  async settled(): Promise<void> {
    await this.last.catch(() => {});
  }

  /** What was asked for before is still written; nothing after it is. */
  async close(): Promise<void> {
    this.closed = true;
    await this.settled();
    await this.preview.close();
  }
}

export interface LandingSourceFile {
  /** What it was called where the person has it. */
  name: string;
  kind: 'zip' | 'folder';
  path: string;
  /** The folder the project goes to; null when nobody knows where the landing came from. */
  beside: string | null;
}

/** What a project says it was made from; null when its file is there and cannot be read. */
async function fingerprintIn(folder: string): Promise<string | null | undefined> {
  try {
    const text = await readFile(path.join(folder, PROJECT_FILE), 'utf8');
    const { fingerprint } = JSON.parse(text) as Partial<ProjectFile>;
    return typeof fingerprint === 'string' ? fingerprint : null;
  } catch (error) {
    // No file at all: a folder that only has such a name.
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? undefined : null;
  }
}

/** The landing's projects in this folder: `<name>.soty-landing`, `<name> 2.soty-landing`… */
async function findProject(
  parent: string,
  name: string,
  fingerprint: string
): Promise<{ existing: string } | { free: string; damaged: string | undefined }> {
  let damaged: string | undefined;
  for (let n = 1; ; n += 1) {
    const folder = path.join(parent, `${name}${n > 1 ? ` ${n}` : ''}${PROJECT_SUFFIX}`);
    try {
      await stat(folder);
    } catch {
      return { free: folder, damaged };
    }
    const found = await fingerprintIn(folder);
    if (found === fingerprint) return { existing: folder };
    if (found === null) damaged ??= path.basename(folder);
  }
}

/** Under these names lie things half made: a project, a result, a saved file, a replacement. */
const LEFT_BESIDE = /^\.[a-f0-9]{12}\.soty-landing-(?:new|export)$/u;
const LEFT_IN_PROJECT = /^project\.json(?:\.before)?\.[a-f0-9]{12}\.tmp$/u;
const LEFT_IN_MEDIA = /^\.[a-f0-9]{16}\.[a-z0-9.]+$/u;

/** Removes what an app that was stopped half way left; a day old, so nobody is at it any more. */
async function sweep(folder: string, left: RegExp): Promise<void> {
  for (const name of await readdir(folder).catch(() => [])) {
    if (!left.test(name)) continue;
    const file = path.join(folder, name);
    const info = await lstat(file).catch(() => null);
    if (info && Date.now() - info.mtimeMs > 24 * 60 * 60 * 1000)
      await rm(file, { recursive: true, force: true }).catch(() => {});
  }
}

async function createProject(
  source: LandingSourceFile,
  name: string,
  fingerprint: string,
  parent: string,
  folder: string,
  damaged: string | undefined
): Promise<void> {
  await sweep(parent, LEFT_BESIDE);
  const temporary = path.join(parent, `.${randomBytes(6).toString('hex')}.soty-landing-new`);
  await mkdir(temporary);
  try {
    const inside = path.join(temporary, 'source');
    let renamed: ProjectFile['renamed'] = [];
    if (source.kind === 'zip') renamed = await unpackLanding(source.path, inside);
    else await copyLanding(source.path, await listFolder(source.path), inside);
    const root = await detectLandingRoot(inside);
    const landing = await readLanding(root);
    if (!landing.pages.size)
      throw new LandingFailure(landing.unread.length ? 'LANDING_UNREADABLE' : 'LANDING_NO_HTML');
    await mkdir(path.join(temporary, 'media'));
    const file: ProjectFile = {
      version: 1,
      id: randomBytes(16).toString('hex'),
      name,
      revision: 0,
      root: path.relative(inside, root),
      fingerprint,
      blocks: storedBlocks(landing),
      media: storedMedia(landing),
      links: storedLinks(landing),
      state: emptyLandingState(),
      boxes: {},
      files: {},
      ...(renamed.length ? { renamed: renamed.slice(0, MAX_RENAMED_SHOWN) } : {}),
      ...(damaged ? { damaged } : {})
    };
    await writeFileSafely(path.join(temporary, PROJECT_FILE), JSON.stringify(file));
    await replaceFile(temporary, folder);
  } catch (error) {
    await rm(temporary, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
}

async function fingerprintOf({ kind, path: from }: LandingSourceFile): Promise<string> {
  if (kind === 'zip') return `zip:${(await hashFile(from)).digest('hex')}`;
  const hash = createHash('sha256');
  for (const { name, size } of await listFolder(from)) {
    hash.update(`${JSON.stringify(name)}${size}\n`);
    await hashFile(path.join(from, name), hash);
  }
  return `folder:${hash.digest('hex')}`;
}

/**
 * Finds the landing's project, or makes one; the folder it is in. `known` are the projects opened
 * before: the same landing under another name, or from another folder, has its work there.
 */
async function projectFolder(
  source: LandingSourceFile,
  known: () => Promise<readonly { folder: string }[]>
): Promise<string> {
  // A person may choose the project itself instead of the landing.
  if (source.kind === 'folder' && source.path.endsWith(PROJECT_SUFFIX)) {
    const own = await lstat(path.join(source.path, PROJECT_FILE)).catch(() => null);
    if (own?.isFile()) return source.path;
  }
  const name = landingNameFromSource(source.name).slice(0, MAX_NAME_CHARS).trim() || 'landing';
  const fingerprint = await fingerprintOf(source);
  const downloads = () => writableUploadedOutputDir(UPLOADED_LANDING_OUTPUT_FOLDER);
  const openIn = async (parent: string) => {
    const found = await findProject(parent, name, fingerprint);
    if ('existing' in found) return found.existing;
    for (const { folder } of await known())
      if ((await fingerprintIn(folder)) === fingerprint) return folder;
    await createProject(source, name, fingerprint, parent, found.free, found.damaged);
    return found.free;
  };
  if (source.beside === null) return openIn(await downloads());
  try {
    return await openIn(source.beside);
  } catch (error) {
    // A disk one can only read from: the project goes where results without a place go.
    if (!isNotWritable(error)) throw error;
    return openIn(await downloads());
  }
}

interface RecentEntry extends LandingRecentProject {
  folder: string;
}

/** Projects opened on this computer; the projects themselves lie beside their landings. */
class RecentProjects {
  private last: Promise<unknown> = Promise.resolve();

  private get file() {
    return path.join(applicationSupportRoot(), 'landing-editor.json');
  }

  private async read(): Promise<RecentEntry[]> {
    const text = await readFile(this.file, 'utf8').catch(() => '');
    try {
      const { projects } = JSON.parse(text) as { projects: RecentEntry[] };
      return projects.filter(one =>
        [one.id, one.name, one.openedAt, one.folder].every(value => typeof value === 'string')
      );
    } catch {
      return [];
    }
  }

  async list(): Promise<(RecentEntry & { savedAt: number })[]> {
    const entries = await this.read();
    const saved = await Promise.all(
      entries.map(({ folder }) =>
        stat(path.join(folder, PROJECT_FILE)).then(
          info => (info.isFile() ? Math.round(info.mtimeMs) : null),
          () => null
        )
      )
    );
    return entries.flatMap((entry, at) => {
      const savedAt = saved[at];
      return savedAt == null ? [] : [{ ...entry, savedAt }];
    });
  }

  add({ id, name, folder }: { id: string; name: string; folder: string }): Promise<void> {
    const next = this.last
      .catch(() => {})
      .then(async () => {
        const others = (await this.read()).filter(one => one.id !== id && one.folder !== folder);
        const entry = { id, name, folder, openedAt: new Date().toISOString() };
        const projects = [entry, ...others].slice(0, MAX_RECENT);
        await mkdir(path.dirname(this.file), { recursive: true });
        await writeFileSafely(this.file, JSON.stringify({ projects }));
      });
    this.last = next;
    return next;
  }
}

export class LandingProjects {
  private readonly opened = new Map<string, LandingProject>();
  private readonly recent = new RecentProjects();
  /** Projects writing their last word: the same folder is not read before it is there. */
  private readonly closing = new Set<Promise<void>>();
  private last: Promise<unknown> = Promise.resolve();
  private opening = 0;

  constructor(
    private readonly frameAncestors: readonly string[],
    /** A project with an export or a replacement under way is not closed to make room. */
    private readonly inUse: (id: string) => boolean
  ) {}

  busy(): boolean {
    return this.opening > 0;
  }

  get(id: string): LandingProject {
    const project = this.opened.get(id);
    if (!project) throw new LandingFailure('LANDING_NOT_FOUND');
    project.usedAt = Date.now();
    return project;
  }

  async list(): Promise<LandingRecentProject[]> {
    return (await this.recent.list()).map(({ id, name, openedAt, savedAt }) => ({
      id,
      name,
      openedAt,
      savedAt
    }));
  }

  /** A landing of the list: its id there is the only way a folder is named from outside. */
  async recentEntry(id: string) {
    return (await this.recent.list()).find(one => one.id === id) ?? null;
  }

  /**
   * The first page of a landing as it was last saved, served for its card alone: the project is
   * not opened, nothing is written and the list keeps its order.
   */
  async show(folder: string): Promise<{ preview: PreviewServer; page: string }> {
    const { landing, next } = await readProject(folder);
    const changes = buildLanding(landing, next, sourceLanguage(next.state), false, name =>
      readFileSync(path.join(landing.root, ...name.split('/')))
    );
    const preview = await startPreview({
      landing,
      mediaDir: path.join(folder, 'media'),
      frameAncestors: this.frameAncestors,
      changes
    });
    return { preview, page: landing.pages.keys().next().value! };
  }

  open(source: LandingSourceFile): Promise<LandingProject> {
    return this.inOrder(async () =>
      this.openFolder(await projectFolder(source, () => this.recent.list()))
    );
  }

  openRecent(id: string): Promise<LandingProject> {
    return this.inOrder(async () => {
      const entry = (await this.recent.list()).find(one => one.id === id);
      if (!entry) throw new LandingFailure('LANDING_NOT_FOUND');
      return this.openFolder(entry.folder);
    });
  }

  /** One at a time: the same landing dropped twice must not make two projects. */
  private inOrder<T>(work: () => Promise<T>): Promise<T> {
    this.opening += 1;
    const next = this.last.catch(() => {}).then(work);
    this.last = next;
    return next.finally(() => {
      this.opening -= 1;
    });
  }

  private async openFolder(folder: string): Promise<LandingProject> {
    await Promise.allSettled(this.closing);
    const place = await realpath(folder);
    let project = [...this.opened.values()].find(one => one.place === place);
    if (!project) {
      project = await LandingProject.load(folder, this.frameAncestors);
      if (this.opened.has(project.id)) {
        // A copy of a project's folder is a project of its own.
        await project.close();
        project = await LandingProject.load(folder, this.frameAncestors, true);
      }
      this.opened.set(project.id, project);
    }
    project.usedAt = Date.now();
    // Not finding it in the list next time is no reason to refuse it now.
    await this.recent.add(project).catch(() => {});
    const idle = [...this.opened.values()]
      .filter(one => one !== project && !this.inUse(one.id))
      .sort((a, b) => a.usedAt - b.usedAt);
    while (this.opened.size > MAX_OPEN && idle.length) await this.close(idle.shift()!.id);
    return project;
  }

  async close(id: string): Promise<void> {
    const project = this.opened.get(id);
    if (!project) return;
    this.opened.delete(id);
    const closing = project.close();
    this.closing.add(closing);
    try {
      await closing;
    } finally {
      this.closing.delete(closing);
    }
  }

  async settled(): Promise<void> {
    await Promise.all([...this.opened.values()].map(project => project.settled()));
  }

  async shutdown(): Promise<void> {
    await this.last.catch(() => {});
    await Promise.all([...this.opened.keys()].map(id => this.close(id)));
  }
}
