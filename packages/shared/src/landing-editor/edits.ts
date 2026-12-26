import { isAddedId } from './place.js';
import {
  entitySurfaces,
  escapeLandingText,
  parseTemplate,
  printTemplate,
  sameTemplateShape,
  templateText,
  tokenize,
  tokenValue,
  type LandingNode
} from './template.js';
import {
  LANDING_ENTITY_KEYS,
  LANDING_MAX_TITLE_CHARS,
  LANDING_UNKNOWN_LANGUAGE,
  type LandingBlock,
  type LandingEntities,
  type LandingEntityKey,
  type LandingForms,
  type LandingMediaChange,
  type LandingPage,
  type LandingPictureWords,
  type LandingEditState
} from './types.js';

function without<T>(all: Readonly<Record<string, T>>, key: string): Record<string, T> {
  return Object.fromEntries(Object.entries(all).filter(([one]) => one !== key));
}

/** Every function here returns a new state and shares what did not change: Undo keeps them all. */

export function sourceLanguage(state: LandingEditState): string {
  return state.language ?? LANDING_UNKNOWN_LANGUAGE;
}

/**
 * The block without a person's own edit in this language: its translation, or the original as the
 * person left it. A text corrected before translating is what the other languages start from.
 */
export function baseTemplate(
  state: LandingEditState,
  block: LandingBlock,
  language: string
): string {
  const source = sourceLanguage(state);
  if (language === source) return state.templates[block.id] ?? block.source;
  return state.translations[language]?.[block.id] ?? blockTemplate(state, block, source);
}

/** What the block says in this language: a person's edit, else the translation, else the original. */
export function blockTemplate(
  state: LandingEditState,
  block: LandingBlock,
  language: string
): string {
  return state.edits[language]?.[block.id] ?? baseTemplate(state, block, language);
}

/** The language the block's words are in: an untranslated block still reads in the original. */
export function blockLanguage(
  state: LandingEditState,
  block: LandingBlock,
  language: string
): string {
  const own =
    state.edits[language]?.[block.id] !== undefined ||
    state.translations[language]?.[block.id] !== undefined;
  return own ? language : sourceLanguage(state);
}

export function blockNodes(
  state: LandingEditState,
  block: LandingBlock,
  language: string
): LandingNode[] {
  return parseTemplate(blockTemplate(state, block, language), block.marks);
}

export function blockText(state: LandingEditState, block: LandingBlock, language: string): string {
  return templateText(
    blockNodes(state, block, language),
    state.entities,
    blockLanguage(state, block, language)
  );
}

/** Whether the block reads differently from the landing as it came. */
export function blockChanged(
  state: LandingEditState,
  block: LandingBlock,
  language: string
): boolean {
  const filled = printTemplate(
    fillTokens(
      blockNodes(state, block, language),
      state.entities,
      blockLanguage(state, block, language)
    )
  );
  return filled !== printTemplate(parseTemplate(block.source, block.marks));
}

function joinText(nodes: LandingNode[]): LandingNode[] {
  const joined: LandingNode[] = [];
  for (const node of nodes) {
    const last = joined[joined.length - 1];
    if (node.type === 'text' && last?.type === 'text')
      joined[joined.length - 1] = { type: 'text', text: last.text + node.text };
    else joined.push(node);
  }
  return joined;
}

/** Tokens replaced by the words they stand for; marks stay. */
export function fillTokens(
  nodes: readonly LandingNode[],
  entities: LandingEntities,
  language: string
): LandingNode[] {
  return joinText(
    nodes.map((node): LandingNode => {
      if (node.type === 'token')
        return { type: 'text', text: tokenValue(node, entities, language) };
      if (node.type === 'mark')
        return { ...node, children: fillTokens(node.children, entities, language) };
      return node;
    })
  );
}

function put(
  all: Record<string, Record<string, string>>,
  language: string,
  id: string,
  template: string | null
): Record<string, Record<string, string>> {
  const rest = without(all[language] ?? {}, id);
  const next = template === null ? rest : { ...rest, [id]: template };
  const others = without(all, language);
  return Object.keys(next).length ? { ...others, [language]: next } : others;
}

const DISPOSABLE_ATOMS = new Set(['br', 'wbr']);

/** Deleting words must not delete a picture or a field standing among them: those come back. */
function keepAtoms(template: string, block: LandingBlock): string {
  const nodes = parseTemplate(template, block.marks);
  const there = new Set<number>();
  const look = (list: readonly LandingNode[]) => {
    for (const node of list) {
      if (node.type === 'atom') there.add(node.n);
      if (node.type === 'mark') look(node.children);
    }
  };
  look(nodes);
  for (const mark of block.marks)
    if (mark.atom && !DISPOSABLE_ATOMS.has(mark.tag) && !there.has(mark.n))
      nodes.push({ type: 'atom', n: mark.n });
  return printTemplate(nodes);
}

/** Words with marks the way the preview reads them back: one space for a run of them. */
const asRead = (template: string) =>
  template.replace(/[\s\u00a0]+/gu, run => (run.includes('\u00a0') ? '\u00a0' : ' ')).trim();

/** A person typed into the block. `typed` has marks and escaped words, as the preview reports it. */
export function editBlock(
  state: LandingEditState,
  block: LandingBlock,
  into: string,
  typed: string
): LandingEditState {
  // The landing's language was found while the person was typing.
  const language = into === LANDING_UNKNOWN_LANGUAGE ? sourceLanguage(state) : into;
  const before = blockTemplate(state, block, language);
  // Clicked and left as it was: the tokens keep the case each stands in.
  const shown = fillTokens(
    parseTemplate(before, block.marks),
    state.entities,
    blockLanguage(state, block, language)
  );
  if (asRead(printTemplate(parseTemplate(typed, block.marks))) === asRead(printTemplate(shown)))
    return state;
  // An edit is read in the language it is made in, whatever the block was showing until then.
  const surfaces = [
    ...entitySurfaces(state.entities, language),
    ...(language === blockLanguage(state, block, language)
      ? []
      : entitySurfaces(state.entities, sourceLanguage(state)))
  ];
  const next = keepAtoms(tokenize(typed, block.marks, surfaces, before), block);
  if (next === before) return state;
  const same = next === baseTemplate(state, block, language);
  return { ...state, edits: put(state.edits, language, block.id, same ? null : next) };
}

export function resetBlock(
  state: LandingEditState,
  blockId: string,
  language: string
): LandingEditState {
  if (state.edits[language]?.[blockId] === undefined) return state;
  return { ...state, edits: put(state.edits, language, blockId, null) };
}

export interface LandingFoundEntity {
  value: string;
  forms: LandingForms;
}

/** What the AI (or the stand-in) found in the landing's own text. */
export interface LandingAnalysis {
  language: string;
  person: (LandingFoundEntity & { short: LandingForms }) | null;
  product: LandingFoundEntity | null;
  price: LandingFoundEntity | null;
  oldPrice: LandingFoundEntity | null;
}

/**
 * Puts tokens into the original text. A block takes them only if it still reads exactly as it did:
 * finding a name must not change one letter of the landing.
 */
export function applyAnalysis(
  state: LandingEditState,
  blocks: readonly LandingBlock[],
  analysis: LandingAnalysis
): LandingEditState {
  const { language } = analysis;
  const from = sourceLanguage(state);
  const entity = (found: LandingFoundEntity | null) =>
    found
      ? { found: found.value, value: found.value, forms: { [language]: found.forms } }
      : { found: null, value: '', forms: {} };
  const entities: LandingEntities = {
    person: {
      ...entity(analysis.person),
      short: analysis.person ? { [language]: analysis.person.short } : {}
    },
    product: entity(analysis.product),
    price: entity(analysis.price),
    oldPrice: entity(analysis.oldPrice)
  };
  const surfaces = entitySurfaces(entities, language);
  const templates: Record<string, string> = {};
  const edits: Record<string, string> = {};
  for (const block of blocks) {
    const marked = tokenize(block.source, block.marks, surfaces);
    const read = printTemplate(fillTokens(parseTemplate(marked, block.marks), entities, language));
    const original = printTemplate(parseTemplate(block.source, block.marks));
    if (marked !== original && read === original) templates[block.id] = marked;
    const typed = state.edits[from]?.[block.id];
    if (typed !== undefined) edits[block.id] = tokenize(typed, block.marks, surfaces, marked);
  }
  const otherEdits = without(state.edits, from);
  return {
    ...state,
    language,
    languages: [language, ...state.languages.filter(code => code !== from && code !== language)],
    templates,
    edits: Object.keys(edits).length ? { ...otherEdits, [language]: edits } : otherEdits,
    entities
  };
}

export interface LandingEntityForms {
  person?: { forms: LandingForms; short: LandingForms };
  product?: { forms: LandingForms };
}

export interface LandingTranslation {
  language: string;
  blocks: Record<string, string>;
  forms: LandingEntityForms;
}

/**
 * Takes a translation in. It writes only translations, so a person's edits stay on top; a block
 * whose marks or tokens came back broken is left as it was and counted.
 */
export function applyTranslation(
  state: LandingEditState,
  blocks: readonly LandingBlock[],
  translation: LandingTranslation
): { state: LandingEditState; rejected: string[] } {
  const { language, forms } = translation;
  const rejected: string[] = [];
  const accepted: Record<string, string> = { ...state.translations[language] };
  for (const block of blocks) {
    const text = translation.blocks[block.id];
    if (text === undefined) continue;
    const asked = blockTemplate(state, block, sourceLanguage(state));
    if (sameTemplateShape(asked, text, block.marks)) accepted[block.id] = text;
    else rejected.push(block.id);
  }
  const { person, product } = state.entities;
  const entities: LandingEntities = {
    ...state.entities,
    person: forms.person
      ? {
          ...person,
          forms: { ...person.forms, [language]: forms.person.forms },
          short: { ...person.short, [language]: forms.person.short }
        }
      : person,
    product: forms.product
      ? { ...product, forms: { ...product.forms, [language]: forms.product.forms } }
      : product
  };
  return {
    state: {
      ...state,
      languages: state.languages.includes(language)
        ? state.languages
        : [...state.languages, language],
      translations: { ...state.translations, [language]: accepted },
      entities
    },
    rejected
  };
}

/**
 * Another name or price for the whole landing, in every language. The old forms belong to the old
 * name, so they go; `forms` brings the new ones where they are known.
 */
export function replaceEntity(
  state: LandingEditState,
  key: LandingEntityKey,
  value: string,
  forms: Record<string, LandingForms> = {},
  short: Record<string, LandingForms> = {}
): LandingEditState {
  const entity = state.entities[key];
  const next = value.trim();
  if (!next || (next === entity.value && !Object.keys(forms).length)) return state;
  const first = entity.first ?? {
    forms: entity.forms,
    short: key === 'person' ? state.entities.person.short : {}
  };
  // The landing's own name again: with the forms its text was found in.
  const back = next === entity.found && !Object.keys(forms).length;
  const { found } = entity;
  const changed = back
    ? { found, value: next, forms: first.forms }
    : { found, value: next, forms, first };
  return {
    ...state,
    entities: {
      ...state.entities,
      [key]: key === 'person' ? { ...changed, short: back ? first.short : short } : changed
    }
  };
}

/** How many times each card's name or price stands on the landing in this language. */
export function countEntities(
  state: LandingEditState,
  blocks: readonly LandingBlock[],
  language: string
): Record<LandingEntityKey, number> {
  const counts = Object.fromEntries(LANDING_ENTITY_KEYS.map(key => [key, 0])) as Record<
    LandingEntityKey,
    number
  >;
  const look = (nodes: readonly LandingNode[]) => {
    for (const node of nodes) {
      if (node.type === 'token') counts[node.name === 'short' ? 'person' : node.name] += 1;
      if (node.type === 'mark') look(node.children);
    }
  };
  for (const block of blocks) look(blockNodes(state, block, language));
  return counts;
}

/** Changes one picture or video; `undefined` takes a field back to the original. */
export function changeMedia(
  state: LandingEditState,
  mediaId: string,
  change: { file?: string | undefined; scale?: number | undefined }
): LandingEditState {
  // A file may still be on its way to a field already removed, and no state with it can be saved.
  if (isAddedId(mediaId) && !state.added[mediaId]) return state;
  const before = state.media[mediaId] ?? {};
  const file = 'file' in change ? change.file : before.file;
  const scale = 'scale' in change ? change.scale : before.scale;
  const next: LandingMediaChange = {
    ...(file ? { file } : {}),
    // Of another file a hundred is a size too: as wide as the original was.
    ...(scale !== undefined && (scale !== 100 || file) ? { scale } : {})
  };
  if (next.file === before.file && next.scale === before.scale) return state;
  const others = without(state.media, mediaId);
  return { ...state, media: Object.keys(next).length ? { ...others, [mediaId]: next } : others };
}

/** Back to the very first file and size. */
export function resetMedia(state: LandingEditState, mediaId: string): LandingEditState {
  return changeMedia(state, mediaId, { file: undefined, scale: undefined });
}

/** What is drawn on the pictures, null for no words; a newer look replaces an older one. */
export function applyPictures(
  state: LandingEditState,
  found: Record<string, LandingPictureWords | null>
): LandingEditState {
  const entries = Object.entries(found);
  const known = ([mediaId, words]: (typeof entries)[number]) =>
    state.pictures[mediaId] === Boolean(words) &&
    state.drawn[mediaId]?.text === words?.text &&
    state.drawn[mediaId]?.language === words?.language;
  if (entries.every(known)) return state;
  const pictures = { ...state.pictures };
  const drawn = { ...state.drawn };
  for (const [mediaId, words] of entries) {
    pictures[mediaId] = Boolean(words);
    if (words) drawn[mediaId] = words;
    else delete drawn[mediaId];
  }
  return { ...state, pictures, drawn };
}

/** The pages with their `<title>` as it reads now: after a replacement, or in another language. */
export function pagesNow(
  state: LandingEditState,
  pages: readonly LandingPage[],
  blocks: readonly LandingBlock[],
  language: string
): LandingPage[] {
  return pages.map(page => {
    const source = escapeLandingText(page.title);
    // The head stands first, so the first block with these words is the title itself.
    const cut = page.title.length === LANDING_MAX_TITLE_CHARS;
    const title = blocks.find(
      one =>
        one.page === page.path &&
        !one.attribute &&
        (one.source === source || (cut && one.source.startsWith(source)))
    );
    return title ? { ...page, title: blockText(state, title, language) || page.title } : page;
  });
}
