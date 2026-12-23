import { createHash, randomBytes } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { copyFile, mkdir, open, readdir, readFile, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import {
  emptyLandingState,
  LANDING_PROJECT_VERSION,
  readLandingBoxes,
  readLandingState,
  type LandingBox,
  type LandingEditState,
  type LandingMediaFile,
  type LandingProjectView,
  type LandingRecentProject,
  type LandingSaveRequest
} from '@video-compressor/shared';
import {
  UPLOADED_LANDING_OUTPUT_FOLDER,
  writableUploadedOutputDir
} from '../files/output-destination.js';
import { applicationSupportRoot } from '../files/support-dir.js';
import { detectLandingRoot } from '../landing/scan.js';
import { landingNameFromSource } from '../landing/workspace.js';
import { isNotWritable, LandingFailure } from './errors.js';
import { readLanding, type Landing } from './landing.js';
import { MEDIA_NAME, startPreview, type PreviewServer } from './serve.js';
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
  state: LandingEditState;
  boxes: Record<string, LandingBox[]>;
  files: Record<string, LandingMediaFile>;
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
    await rename(temporary, file);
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

async function readProjectFile(folder: string): Promise<ProjectFile> {
  const file = path.join(folder, PROJECT_FILE);
  if ((await stat(file)).size > MAX_PROJECT_BYTES) throw new LandingFailure('LANDING_UNREADABLE');
  let source: Partial<ProjectFile>;
  try {
    source = JSON.parse(await readFile(file, 'utf8')) as Partial<ProjectFile>;
  } catch {
    throw new LandingFailure('LANDING_UNREADABLE');
  }
  if (typeof source?.version === 'number' && source.version > LANDING_PROJECT_VERSION)
    throw new LandingFailure('LANDING_PROJECT_VERSION');
  const state = readLandingState(source?.state);
  const { id, name, revision, root, fingerprint, blocks, media } = source ?? {};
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
    name: name.slice(0, MAX_NAME_CHARS),
    revision: revision!,
    root,
    fingerprint,
    blocks,
    media,
    state,
    boxes: readLandingBoxes(source.boxes) ?? {},
    files: readMediaFiles(source.files)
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

/** Old id → new id of the same thing; the second of two equal texts stays the second. */
function matchIds<T extends { id: string }>(
  before: readonly T[],
  after: readonly T[],
  what: (item: T) => unknown[]
): Map<string, string> {
  const keyed = (items: readonly T[]) => {
    const seen = new Map<string, number>();
    return items.map(item => {
      const key = JSON.stringify(what(item));
      const count = seen.get(key) ?? 0;
      seen.set(key, count + 1);
      return [`${count} ${key}`, item.id] as const;
    });
  };
  const next = new Map(keyed(after));
  return new Map(
    keyed(before).flatMap(([key, id]) => {
      const found = next.get(key);
      return found ? [[id, found] as const] : [];
    })
  );
}

function renameKeys<T>(all: Record<string, T>, ids: ReadonlyMap<string, string>) {
  return Object.fromEntries(
    Object.entries(all).flatMap(([id, value]) => (ids.has(id) ? [[ids.get(id)!, value]] : []))
  ) as Record<string, T>;
}

/** A newer app may read the same page into other pieces: edits move to the same words. */
function followLanding(file: ProjectFile, landing: Landing): ProjectFile | null {
  const blocks = storedBlocks(landing);
  const media = storedMedia(landing);
  if (
    JSON.stringify(blocks) === JSON.stringify(file.blocks) &&
    JSON.stringify(media) === JSON.stringify(file.media)
  )
    return null;
  const blockIds = matchIds(file.blocks, blocks, one => [one.page, one.source, one.attribute]);
  const mediaIds = matchIds(file.media, media, one => [one.page, one.kind, one.file]);
  const { state } = file;
  const byLanguage = (all: LandingEditState['edits']) =>
    Object.fromEntries(
      Object.entries(all).map(([language, texts]) => [language, renameKeys(texts, blockIds)])
    );
  return {
    ...file,
    blocks,
    media,
    boxes: renameKeys(file.boxes, mediaIds),
    state: {
      ...state,
      templates: renameKeys(state.templates, blockIds),
      translations: byLanguage(state.translations),
      edits: byLanguage(state.edits),
      media: renameKeys(state.media, mediaIds)
    }
  };
}

export class LandingProject {
  usedAt = Date.now();
  private last: Promise<unknown> = Promise.resolve();

  private constructor(
    readonly folder: string,
    readonly landing: Landing,
    private file: ProjectFile,
    private readonly preview: PreviewServer
  ) {}

  static async load(
    folder: string,
    frameAncestors: readonly string[],
    freshId = false
  ): Promise<LandingProject> {
    let file = await readProjectFile(folder);
    const landing = await readLanding(path.join(folder, 'source', file.root));
    if (!landing.pages.size)
      throw new LandingFailure(landing.unread.length ? 'LANDING_UNREADABLE' : 'LANDING_NO_HTML');
    const moved = followLanding(file, landing);
    if (moved || freshId) {
      const target = path.join(folder, PROJECT_FILE);
      if (moved && file.revision > 0) await copyFile(target, `${target}.before`);
      file = { ...(moved ?? file), ...(freshId ? { id: randomBytes(16).toString('hex') } : {}) };
      await writeFileSafely(target, JSON.stringify(file));
    }
    const mediaDir = path.join(folder, 'media');
    await mkdir(mediaDir, { recursive: true });
    const preview = await startPreview({ landing, mediaDir, frameAncestors });
    return new LandingProject(folder, landing, file, preview);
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
  get mediaDir() {
    return path.join(this.folder, 'media');
  }

  view(): LandingProjectView {
    const { id, revision, name, boxes, files, state } = this.file;
    const { pages, blocks, media } = this.landing;
    return {
      id,
      revision,
      name,
      previewUrl: this.preview.url,
      // Titles and links are read from the pages in the next step (ROUND2-A).
      pages: [...pages.keys()].map(page => ({ path: page, title: page })),
      links: [],
      blocks,
      media,
      boxes,
      files,
      state
    };
  }

  /** One write at a time, each from what the one before it left. */
  private update(change: (file: ProjectFile) => ProjectFile): Promise<ProjectFile> {
    const next = this.last
      .catch(() => {})
      .then(async () => {
        const file = change(this.file);
        await writeFileSafely(path.join(this.folder, PROJECT_FILE), JSON.stringify(file));
        this.file = file;
        return file;
      });
    this.last = next;
    return next;
  }

  async save({ revision, state, boxes }: LandingSaveRequest): Promise<number> {
    const saved = await this.update(file => {
      if (file.revision !== revision) throw new LandingFailure('REVISION_CONFLICT');
      this.check(state);
      return { ...file, state, boxes: boxes ?? file.boxes, revision: revision + 1 };
    });
    return saved.revision;
  }

  /** A state may name only what this landing has: an export must not meet a stranger. */
  private check(state: LandingEditState): void {
    const invalid = () => new LandingFailure('LANDING_STATE_INVALID');
    const blocks = new Set(this.landing.blocks.map(block => block.id));
    for (const texts of [
      state.templates,
      ...Object.values(state.translations),
      ...Object.values(state.edits)
    ])
      if (!Object.keys(texts).every(id => blocks.has(id))) throw invalid();
    const media = new Map(this.landing.media.map(one => [one.id, one]));
    for (const [id, change] of Object.entries(state.media)) {
      const one = media.get(id);
      if (!one) throw invalid();
      if (change.file === undefined) continue;
      const kind = one.kind === 'video' || one.kind === 'embed' ? 'video' : 'image';
      if (one.sprite || this.file.files[change.file]?.kind !== kind) throw invalid();
    }
  }

  async addFile(file: LandingMediaFile): Promise<void> {
    await this.update(before => ({ ...before, files: { ...before.files, [file.file]: file } }));
  }

  /** Everything asked for so far is on the disk. */
  async settled(): Promise<void> {
    await this.last.catch(() => {});
  }

  async close(): Promise<void> {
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

/** The landing's projects in this folder: `<name>.soty-landing`, `<name> 2.soty-landing`… */
async function findProject(
  parent: string,
  name: string,
  fingerprint: string
): Promise<{ existing: string } | { free: string }> {
  for (let n = 1; ; n += 1) {
    const folder = path.join(parent, `${name}${n > 1 ? ` ${n}` : ''}${PROJECT_SUFFIX}`);
    try {
      await stat(folder);
    } catch {
      return { free: folder };
    }
    const file = await readFile(path.join(folder, PROJECT_FILE), 'utf8')
      .then(text => JSON.parse(text) as Partial<ProjectFile>)
      .catch(() => null);
    if (file?.fingerprint === fingerprint) return { existing: folder };
  }
}

const TEMPORARY = /^\.[a-f0-9]{12}\.soty-landing-new$/u;

/** A project that was being made when the app was stopped: a copy of the landing nobody opened. */
async function removeLeftovers(parent: string): Promise<void> {
  for (const name of await readdir(parent).catch(() => [])) {
    if (!TEMPORARY.test(name)) continue;
    const folder = path.join(parent, name);
    const info = await stat(folder).catch(() => null);
    if (info && Date.now() - info.mtimeMs > 24 * 60 * 60 * 1000)
      await rm(folder, { recursive: true, force: true }).catch(() => {});
  }
}

async function createProject(
  source: LandingSourceFile,
  name: string,
  fingerprint: string,
  parent: string,
  folder: string
): Promise<void> {
  await removeLeftovers(parent);
  const temporary = path.join(parent, `.${randomBytes(6).toString('hex')}.soty-landing-new`);
  await mkdir(temporary);
  try {
    const inside = path.join(temporary, 'source');
    if (source.kind === 'zip') await unpackLanding(source.path, inside);
    else await copyLanding(source.path, await listFolder(source.path), inside);
    const root = await detectLandingRoot(inside);
    const landing = await readLanding(root);
    if (!landing.pages.size)
      throw new LandingFailure(landing.unread.length ? 'LANDING_UNREADABLE' : 'LANDING_NO_HTML');
    await mkdir(path.join(temporary, 'media'));
    const file: ProjectFile = {
      version: LANDING_PROJECT_VERSION,
      id: randomBytes(16).toString('hex'),
      name,
      revision: 0,
      root: path.relative(inside, root),
      fingerprint,
      blocks: storedBlocks(landing),
      media: storedMedia(landing),
      state: emptyLandingState(),
      boxes: {},
      files: {}
    };
    await writeFileSafely(path.join(temporary, PROJECT_FILE), JSON.stringify(file));
    await rename(temporary, folder);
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

/** Finds the landing's project, or makes one; the folder it is in. */
async function projectFolder(source: LandingSourceFile): Promise<string> {
  // A person may choose the project itself instead of the landing.
  if (source.kind === 'folder' && source.path.endsWith(PROJECT_SUFFIX)) {
    const own = await stat(path.join(source.path, PROJECT_FILE)).catch(() => null);
    if (own?.isFile()) return source.path;
  }
  const name = landingNameFromSource(source.name).slice(0, MAX_NAME_CHARS).trim() || 'landing';
  const fingerprint = await fingerprintOf(source);
  const downloads = () => writableUploadedOutputDir(UPLOADED_LANDING_OUTPUT_FOLDER);
  const openIn = async (parent: string) => {
    const found = await findProject(parent, name, fingerprint);
    if ('existing' in found) return found.existing;
    await createProject(source, name, fingerprint, parent, found.free);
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

  async list(): Promise<RecentEntry[]> {
    const entries = await this.read();
    const there = await Promise.all(
      entries.map(({ folder }) =>
        stat(path.join(folder, PROJECT_FILE)).then(
          info => info.isFile(),
          () => false
        )
      )
    );
    return entries.filter((_, at) => there[at]);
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
  private last: Promise<unknown> = Promise.resolve();
  private opening = 0;

  constructor(
    private readonly frameAncestors: readonly string[],
    /** A project whose export runs is not closed to make room. */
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
    return (await this.recent.list()).map(({ id, name, openedAt }) => ({ id, name, openedAt }));
  }

  open(source: LandingSourceFile): Promise<LandingProject> {
    return this.inOrder(async () => this.openFolder(await projectFolder(source)));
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
    let project = [...this.opened.values()].find(one => one.folder === folder);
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
    this.opened.delete(id);
    await project?.close();
  }

  async settled(): Promise<void> {
    await Promise.all([...this.opened.values()].map(project => project.settled()));
  }

  async shutdown(): Promise<void> {
    await this.last.catch(() => {});
    await Promise.all([...this.opened.keys()].map(id => this.close(id)));
  }
}
