import path from 'node:path';
import {
  LANDING_UNKNOWN_LANGUAGE,
  isGone,
  isLaid,
  isPlaced,
  landingHref,
  placeCss,
  renameFound,
  LANDING_SIZE_LAYER,
  scaleCss,
  sourceLanguage,
  type LandingBox,
  type LandingEditState,
  type LandingEntities,
  type LandingMediaFile
} from '@video-compressor/shared';
import {
  ALL_STANDS,
  cssEdits,
  inlineCssEdits,
  LAZY_CLASS,
  PLAYER,
  PLAYER_STYLE,
  playerCss,
  standCss,
  standRules,
  STANDS
} from './css.js';
import { baseFile, LandingFiles, type Landing } from './landing.js';
import { mediaClass, type LayoutSources } from './layout.js';
import {
  applyEdits,
  attributeText,
  SCHEME,
  writePage,
  type ParsedMedia,
  type ParsedPage,
  type TextEdit
} from './parse.js';
import { MIME } from './serve.js';
import { cssToUtf8, decodeText } from './text.js';

/** The landing in one language, as the files that differ from the ones it came with. */

export interface LandingBuild {
  /** Text files to write over their originals, always in UTF-8. */
  texts: Map<string, string>;
  /** A new file of the landing → its name in the project's `media/`. */
  added: Map<string, string>;
  /** Files of the landing something else took the place of. */
  replaced: Set<string>;
}

export interface LandingChanges {
  state: LandingEditState;
  boxes: Record<string, LandingBox[]>;
  files: Record<string, LandingMediaFile>;
}

const TEXT_FILE = /\.(?:html?|css|m?js|cjs)$/iu;
/** Characters the rewriting of names after compression stops at. */
const UNSAFE = /[\s'"()<>,`]/u;

const encodeName = (name: string) =>
  encodeURIComponent(name).replace(/['()]/gu, char => `%${char.charCodeAt(0).toString(16)}`);
const encodePath = (file: string) => file.split('/').map(encodeName).join('/');

/**
 * New files stand beside the ones they replace, under a name nothing has: the old file may be used
 * by something nobody asked to change.
 */
class Places {
  readonly added = new Map<string, string>();
  /** Taken names in one letter case: most disks do not tell `Hero-2.webp` from `hero-2.webp`. */
  private readonly taken = new Set<string>();
  private readonly known = new Map<string, string>();

  constructor(private readonly files: LandingFiles) {}

  put(file: string, folder: string, original: string | null): string {
    const key = `${folder}\n${file}`;
    const before = this.known.get(key);
    if (before) return before;
    const extension = path.posix.extname(file);
    const stem = path.posix.basename(original ?? '', path.posix.extname(original ?? ''));
    const plain = /^[\w-]{1,60}$/u.test(stem) ? stem : 'media';
    for (let n = 2; ; n += 1) {
      const name = path.posix.join(folder, `${plain}-${n}${extension}`);
      if (this.files.find(name) || this.taken.has(LandingFiles.key(name))) continue;
      this.taken.add(LandingFiles.key(name));
      this.added.set(name, file);
      this.known.set(key, name);
      return name;
    }
  }
}

/** The address of `target` as written in `from`; one from the site's root stays such. */
function addressOf(target: string, from: string, before: string): string {
  if (/^\s*\/(?!\/)/u.test(before)) return `/${encodePath(target)}`;
  const folder = path.posix.dirname(from);
  return encodePath(path.posix.relative(folder === '.' ? '' : folder, target));
}

/**
 * `<base>` of another site, on a page that gets a file of ours: the browser would look for the file
 * over there. The base goes, what the landing has stays as written, and the rest gets the whole
 * address it had. The preview shows the same, since its policy lets no such base in.
 */
function withoutBase(page: ParsedPage, files: LandingFiles): TextEdit[] {
  const { foreign, base } = page;
  if (!foreign || base === null) return [];
  const edits: TextEdit[] = [{ ...foreign.place.span, text: '' }];
  for (const { attribute, span, value, srcset } of foreign.addresses) {
    const whole = (address: string) => wholeAddress(page, files, address) ?? address;
    const next = srcset
      ? // An address runs to a space; a comma inside belongs to it, one at its end does not.
        value.replace(
          /([\s,]*)(\S*[^\s,])([^,]*)/gu,
          (_, gap, one, size) => gap + whole(one) + size
        )
      : whole(value);
    if (next !== value) edits.push({ ...span, text: attributeText(attribute, next) });
  }
  return edits;
}

/** null for an address that needs no base: whole already, a place on the page, a file at hand. */
function wholeAddress({ page, base }: ParsedPage, files: LandingFiles, address: string) {
  const plain = address.trim();
  if (!plain || plain.startsWith('#') || SCHEME.test(plain) || /[{}]/u.test(plain)) return null;
  if (files.resolve(page, plain)) return null;
  try {
    return new URL(plain, new URL(base!.trim(), 'https://landing.invalid')).href;
  } catch {
    return null;
  }
}

/**
 * Today's name and price where no block is. In markup the browser does not show, only the words
 * between the tags and the hints of pictures change: never an address, a class or a field.
 */
function quietEdits({ html, quiet }: ParsedPage, entities: LandingEntities): TextEdit[] {
  const plain = renameFound(entities);
  const written = renameFound(entities, true);
  if (!plain || !written) return [];
  const hint = /(\s(?:alt|title|aria-label)\s*=\s*)("[^"]*"|'[^']*')/giu;
  const PART =
    /<!--[\s\S]*?-->|<(script|style)\b[\s\S]*?<\/\1\s*>|<(?:[^>"'<]|"[^"]*"|'[^']*')*>|[^<]+/giu;
  return quiet.flatMap(place => {
    if (place.kind === 'attribute') {
      const value = plain(place.value);
      return value === place.value
        ? []
        : [{ ...place.span, text: attributeText(place.attribute, value) }];
    }
    const before = html.slice(place.span.start, place.span.end);
    const text = before.replace(PART, (part: string) => {
      if (part[0] !== '<') return written(part);
      if (/^<(?:!|script\b|style\b)/iu.test(part)) return part;
      return part.replace(
        hint,
        (_, head: string, quoted: string) =>
          `${head}${quoted[0]}${written(quoted.slice(1, -1))}${quoted[0]}`
      );
    });
    return text === before ? [] : [{ ...place.span, text }];
  });
}

const afterName = (html: string, start: number) =>
  start + /^<[^\s/>]+/u.exec(html.slice(start, start + 80))![0].length;

export function buildLanding(
  landing: Landing,
  { state, boxes, files }: LandingChanges,
  language: string,
  /** The files are going to be compressed: other names, and every text read as UTF-8. */
  compress: boolean,
  readBytes: (name: string) => Uint8Array
): LandingBuild {
  const places = new Places(landing.files);
  const replaced = new Set<string>();
  const texts = new Map<string, string>();
  const foreign = language !== sourceLanguage(state) && language !== LANDING_UNKNOWN_LANGUAGE;
  const fileFor = (id: string) => {
    const file = isGone(state, id) ? undefined : state.media[id]?.file;
    return file ? files[file] : undefined;
  };
  /** The new file is of another kind, so another element has to show it. */
  const standFor = ({ id, kind }: ParsedMedia) => {
    const change = fileFor(id);
    const now = change && (kind === 'image' ? 'image' : 'video') !== change.kind;
    return now && kind !== 'background' ? kind : null;
  };
  const addedOn = (page: ParsedPage) =>
    Object.keys(state.added).filter(id => state.added[id]!.page === page.page);

  const backgrounds = new Map<string, string>();
  for (const [id, { file }] of landing.backgrounds) {
    const change = fileFor(id);
    if (!change) continue;
    backgrounds.set(file, places.put(change.file, path.posix.dirname(file), file));
    replaced.add(file);
  }
  /** Another address for one in CSS: of the new picture, or the same one in safer letters. */
  const inCss =
    (from: string, base: string | null) =>
    (address: string): string | null => {
      const file = landing.files.resolve(from, address, base);
      if (!file) return null;
      const here = base === null ? from : (baseFile(from, base) ?? from);
      const next = backgrounds.get(file);
      if (next) return addressOf(next, here, address);
      return compress && UNSAFE.test(address) ? addressOf(file, here, address) : null;
    };

  /** Pages whose addresses must not count from another site any more. */
  const freed = new Set(
    [...landing.pages.values()].filter(
      page =>
        page.foreign &&
        (compress ||
          backgrounds.size > 0 ||
          [...page.media.map(({ id }) => id), ...addedOn(page)].some(fileFor) ||
          page.links.some(({ id }) => {
            const href = state.links[id];
            return href !== undefined && !SCHEME.test(href) && !/^[#{]/u.test(href);
          }))
    )
  );

  const changeMedia = (page: ParsedPage, media: ParsedMedia, here: string): TextEdit[] => {
    const edits: TextEdit[] = [];
    const change = fileFor(media.id);
    const name = afterName(page.html, media.tag.start);
    const put = (file: string) =>
      places.put(
        file,
        path.posix.dirname(media.file ?? here),
        media.file ?? path.posix.basename(page.page)
      );
    const scale = state.media[media.id]?.scale;
    const sized =
      isLaid(state, media.id) ||
      (scale && scaleCss('x', scale, boxes[media.id] ?? [], Boolean(change)))
        ? sizeClass(media.id)
        : null;

    const stand = standFor(media);
    if (change && stand) {
      if (media.file) replaced.add(media.file);
      const looks = new Map(media.looks.map(({ attribute, value }) => [attribute, value]));
      const own = (looks.get('class') ?? '').split(/\s+/u).filter(one => !LAZY_CLASS.test(one));
      const style = looks.get('style');
      return [
        {
          ...(media.picture ?? media.element),
          text: standing(change, file => addressOf(put(file), here, ''), {
            class: [...own, STANDS[stand], sized].filter(Boolean).join(' '),
            id: looks.get('id'),
            style: sized && style ? looseStyle(style) : style
          })
        }
      ];
    }
    if (change && media.kind === 'embed') {
      const looks = new Map(media.looks.map(({ attribute, value }) => [attribute, value]));
      looks.set('class', [looks.get('class'), PLAYER, sized].filter(Boolean).join(' '));
      // An iframe nobody gave a width is 300 wide; a video would be as wide as its picture.
      if (!looks.has('width')) looks.set('width', '300');
      const style = sized ? looseStyle(looks.get('style') ?? '') : looks.get('style');
      looks.set('style', [style, PLAYER_STYLE].filter(Boolean).join(';'));
      const attributes = [...looks].map(([key, value]) => ` ${attributeText(key, value)}`).join('');
      const src = attributeText('src', addressOf(put(change.file), here, ''));
      const poster = change.poster
        ? ` ${attributeText('poster', addressOf(put(change.poster), here, ''))}`
        : '';
      return [
        {
          ...media.element,
          text: `<video ${src}${poster}${attributes} controls playsinline></video>`
        }
      ];
    }
    if (sized) {
      const place = media.looks.find(one => one.attribute === 'class');
      edits.push(
        place
          ? { ...place.span, text: attributeText('class', `${place.value} ${sized}`.trim()) }
          : { start: name, end: name, text: ` class="${sized}"` }
      );
      const style = media.looks.find(one => one.attribute === 'style');
      if (style && looseStyle(style.value) !== style.value)
        edits.push({ ...style.span, text: attributeText('style', looseStyle(style.value)) });
    }
    if (!change) {
      if (compress)
        for (const { kind, attribute, span, value } of media.places) {
          const plain = (kind === 'src' || kind === 'poster') && UNSAFE.test(value.trim());
          const file = plain ? landing.files.resolve(page.page, value, page.base) : null;
          if (file)
            edits.push({ ...span, text: attributeText(attribute, addressOf(file, here, value)) });
        }
      return edits;
    }
    if (media.file) replaced.add(media.file);
    const target = put(change.file);
    const type = MIME[path.posix.extname(change.file)] ?? '';
    for (const { kind, attribute, span, value } of media.places) {
      let text = '';
      if (kind === 'type') text = attributeText(attribute, type);
      else if (kind !== 'poster') text = attributeText(attribute, addressOf(target, here, value));
      else if (change.poster)
        text = attributeText(attribute, addressOf(put(change.poster), here, value));
      edits.push({ ...span, text });
    }
    // A picture or a video whose address a script writes: ours has to be there without it.
    if (!media.places.some(({ kind }) => kind === 'src'))
      edits.push({
        start: name,
        end: name,
        text: ` ${attributeText('src', addressOf(target, here, ''))}`
      });
    return edits;
  };

  const allMedia = [...landing.pages.values()].flatMap(page => page.media);
  const players = allMedia.some(
    media => media.kind === 'embed' && fileFor(media.id)?.kind === 'video'
  );
  const stands = ALL_STANDS.filter(stand => allMedia.some(media => standFor(media) === stand));
  for (const { id, file } of allMedia) if (file && isGone(state, id)) replaced.add(file);
  const written = new Map<ParsedPage, TextEdit[]>();
  for (const page of landing.pages.values()) {
    const here = page.base === null ? page.page : (baseFile(page.page, page.base) ?? page.page);
    const edits = page.media.flatMap(media => changeMedia(page, media, here));
    // After the media: one of them may rewrite the whole element a hint is on.
    edits.push(...quietEdits(page, state.entities));
    for (const { id, place, href } of page.links) {
      // Read once more on the way into the file: a script must not get there by any road.
      const next = landingHref(state.links[id]);
      if (next !== null && next !== href)
        edits.push({ ...place.span, text: attributeText(place.attribute, next) });
    }
    const free = freed.has(page);
    // After the changes above: of two for one place the first is taken.
    if (free) edits.push(...withoutBase(page, landing.files));
    const local = inCss(page.page, free ? null : page.base);
    const replace = free
      ? (address: string) => local(address) ?? wholeAddress(page, landing.files, address)
      : local;
    // One place, one edit: a style that lost its important words above gets its addresses here.
    const loose = new Set(edits.filter(({ text }) => text.startsWith('style="')).map(e => e.start));
    for (const css of page.css) {
      if (css.attribute && loose.has(css.span.start))
        edits.unshift(
          ...inlineCssEdits({ ...css, css: looseStyle(css.css) }, replace, attributeText, free)
        );
      else edits.push(...inlineCssEdits(css, replace, attributeText, free));
      if (css.attribute) continue;
      const own = [
        ...(players ? playerCss(css.css) : []),
        ...standRules(css.css, stands, cssEdits(css.css, replace, free))
      ];
      for (const { start, end, text } of own)
        edits.push({ start: start + css.span.start, end: end + css.span.start, text });
    }
    const sizes =
      page.media
        .filter(({ id }) => !isPlaced(state, id) && !isGone(state, id))
        .map(({ id }) =>
          scaleCss(
            `.${sizeClass(id)}`,
            state.media[id]?.scale ?? 100,
            boxes[id] ?? [],
            // As in the preview: another file is as high as its own proportions make it.
            state.media[id]?.scale !== undefined && Boolean(fileFor(id))
          )
        )
        .join('') +
      placeCss(
        {
          ...state,
          added: Object.fromEntries(
            addedOn(page)
              .filter(fileFor)
              .map(id => [id, state.added[id]!])
          )
        },
        page.media,
        boxes,
        id => `.${sizeClass(id)}`
      );
    const strange = standCss(
      stands.filter(stand => page.media.some(media => standFor(media) === stand))
    );
    if (sizes || strange)
      edits.push({
        start: page.headStart,
        end: page.headStart,
        text: `<style>@layer ${LANDING_SIZE_LAYER};${strange}</style>`
      });
    if (sizes)
      edits.push({ start: page.headEnd, end: page.headEnd, text: `<style>${sizes}</style>` });
    if (foreign && page.lang && page.lang.value !== language) {
      const text = attributeText('lang', language);
      edits.push({ ...page.lang.span, text: page.lang.value === null ? ` ${text}` : text });
    }
    written.set(page, edits);
  }
  const layoutOf = (page: ParsedPage): LayoutSources => ({
    state,
    painted: landing.painted,
    field: id => {
      const change = fileFor(id);
      if (!change) return null;
      const here = page.base === null ? page.page : (baseFile(page.page, page.base) ?? page.page);
      const beside = path.posix.basename(page.page);
      const address = (file: string) =>
        addressOf(places.put(file, path.posix.dirname(here), beside), here, '');
      return standing(change, address, { class: sizeClass(id) });
    }
  });
  const pageText = (page: ParsedPage, more: TextEdit[] = []) =>
    writePage(page, state, language, [...more, ...written.get(page)!], layoutOf(page));
  const changed = new Set(
    [...landing.pages.values()].filter(page => pageText(page) !== page.html).map(one => one.page)
  );

  for (const { file, css, utf8 } of landing.stylesheets.values()) {
    const edits = cssEdits(css, inCss(file, null));
    edits.push(...standRules(css, stands, edits), ...(players ? playerCss(css) : []));
    if (edits.length)
      texts.set(file, utf8 ? applyEdits(css, edits) : cssToUtf8(applyEdits(css, edits)));
  }

  // One page in UTF-8 reads its scripts and styles as UTF-8 too, so all of them move together.
  const legacyChanged =
    [...changed].some(name => landing.legacyPages.has(name)) ||
    [...texts.keys()].some(name => !landing.stylesheets.get(name)!.utf8);
  const move = compress || legacyChanged;
  for (const page of landing.pages.values()) {
    const legacy = landing.legacyPages.has(page.page);
    // A script that was read as windows-1251 by the page's word is UTF-8 from now on.
    const files = move
      ? page.charsets
          .filter(({ value }) => !/^\s*utf-?8\s*$/iu.test(value))
          .filter(({ address }) =>
            landing.files.resolve(page.page, address, freed.has(page) ? null : page.base)
          )
          .map(({ attribute, span }) => ({ ...span, text: attributeText(attribute, 'utf-8') }))
      : [];
    if (!changed.has(page.page) && !(move && (legacy || files.length))) continue;
    texts.set(page.page, pageText(page, [...files, ...charsetEdits(page, pageText(page))]));
  }
  if (move)
    for (const name of landing.files.names) {
      if (!TEXT_FILE.test(name) || texts.has(name) || landing.pages.has(name)) continue;
      const { text, utf8 } = decodeText(readBytes(name), landing.encoding);
      if (!utf8) texts.set(name, /\.css$/iu.test(name) ? cssToUtf8(text) : text);
    }
  return { texts, added: places.added, replaced };
}

/** An important word of the element's own would win over the size, wherever that is written. */
const looseStyle = (style: string) => style.replace(/!\s*important/giu, '');
const sizeClass = (mediaId: string) => mediaClass('media-scale', mediaId);

/** The element of a file where the landing had none of that kind. A video there is a living picture. */
function standing(
  { file, kind, poster }: LandingMediaFile,
  address: (file: string) => string,
  looks: Record<string, string | undefined>
): string {
  const own = Object.entries(looks)
    .flatMap(([name, value]) => (value ? [` ${attributeText(name, value)}`] : []))
    .join('');
  const src = attributeText('src', address(file));
  if (kind === 'image') return `<img ${src}${own} alt="">`;
  const still = poster ? ` ${attributeText('poster', address(poster))}` : '';
  return `<video ${src}${still}${own} autoplay muted loop playsinline></video>`;
}

/** What the page says of its encoding has to be true of the file written now. */
function charsetEdits({ html, charset, headStart }: ParsedPage, written: string): TextEdit[] {
  if (charset) {
    if (/^utf-?8$/iu.test(charset.label)) return [];
    const value = charset.value
      .replace(charset.label, 'utf-8')
      .replace(new RegExp(charset.label, 'iu'), 'utf-8');
    return [{ ...charset.span, text: attributeText(charset.attribute, value) }];
  }
  if (html.startsWith('\uFEFF') || /^[\0-\x7f]*$/u.test(written)) return [];
  return [{ start: headStart, end: headStart, text: '<meta charset="utf-8">' }];
}
