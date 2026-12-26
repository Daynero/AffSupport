/**
 * The landing editor's model (097): what a parsed landing is, and what a person changed in it.
 *
 * Shared by the local app (parses, previews, exports), the page (edits) and the AI function
 * (translates). Pure data: no DOM and no files here, so all three agree on one meaning.
 */

/**
 * The newest project file this version reads. One is written as 1 for as long as an older Soty could
 * read it, and as 2 once it holds a place, an added field or a file of another kind.
 */
export const LANDING_PROJECT_VERSION = 2;
export const LANDING_EDITOR_CAPABILITY = 'landing-editor-v1';
/** Pictures and videos can be moved, aligned, removed, added, and changed into one another. */
export const LANDING_LAYOUT_CAPABILITY = 'landing-layout-v1';

export const LANDING_MAX_BLOCKS = 5_000;
export const LANDING_MAX_MEDIA = 2_000;
/** Fields a person added; they are counted apart from what the landing came with. */
export const LANDING_MAX_ADDED = 200;
export const LANDING_MAX_LINKS = 5_000;
export const LANDING_MAX_BLOCK_CHARS = 5_000;
export const LANDING_MAX_LANGUAGES = 20;
export const LANDING_MAX_VALUE_CHARS = 200;
/** A page is named by its `<title>`, cut to this. */
export const LANDING_MAX_TITLE_CHARS = 200;

/**
 * Nominative, genitive, dative, accusative, instrumental, vocative. The order settles which case a
 * spelling shared by several is: a vocative that reads like the nominative stays the nominative.
 */
export const LANDING_CASES = ['n', 'g', 'd', 'a', 'i', 'v'] as const;
export type LandingCase = (typeof LANDING_CASES)[number];
export type LandingForms = Partial<Record<LandingCase, string>>;

/** `person` is the full name, `short` the way the text calls the same person in passing. */
export const LANDING_TOKEN_NAMES = ['person', 'short', 'product', 'price', 'oldPrice'] as const;
export type LandingTokenName = (typeof LANDING_TOKEN_NAMES)[number];

/** What the panel has a card for. */
export const LANDING_ENTITY_KEYS = ['person', 'product', 'price', 'oldPrice'] as const;
export type LandingEntityKey = (typeof LANDING_ENTITY_KEYS)[number];

/** Markup inside a block, kept in the HTML and shown in the text only by its number. */
export interface LandingMark {
  n: number;
  tag: string;
  /** Has no text of its own (`<br>`, an inline picture): written `<2/>`. */
  atom: boolean;
}

export interface LandingBlock {
  id: string;
  /** The page's path inside the landing, with forward slashes. */
  page: string;
  /** The original text: marks as `<1>…</1>` and `<2/>`, no tokens. */
  source: string;
  marks: LandingMark[];
  /** Set when the text lives in an attribute (`placeholder`, `alt`, a button's `value`). */
  attribute?: string;
}

export const LANDING_MEDIA_KINDS = ['image', 'video', 'background', 'embed'] as const;
export type LandingMediaKind = (typeof LANDING_MEDIA_KINDS)[number];

export interface LandingMedia {
  id: string;
  kind: LandingMediaKind;
  page: string;
  /** Path inside the landing; null when it is on another server or written into the page. */
  file: string | null;
  /** Several pictures cut from one file: only marked, never replaced. */
  sprite: boolean;
  /** Every page it is seen on, when a stylesheet shares it among several. */
  pages?: string[];
  /** It stands among the words of a text: a line of its own there would break the sentence. */
  inline?: true;
  /** Its tag is never closed: nobody knows where it ends, so it can be neither moved nor removed. */
  fixed?: true;
}

export interface LandingPage {
  /** Its path inside the landing, with forward slashes; how blocks and links name it. */
  path: string;
  /** What its `<title>` says, else its file's name. */
  title: string;
  /** The folder a `<base>` counts its addresses from, '' for the landing's own; else its own one. */
  base?: string;
}

/** An address on a page: a link, a form's `action`, or another page shown inside in a frame. */
export interface LandingLink {
  id: string;
  page: string;
  via: 'link' | 'form' | 'frame';
  /** As the landing wrote it. */
  href: string;
  /** The landing's page it opens; null for another site, a file, a place on the same page. */
  to: string | null;
  /** It names a file of the landing that is not there. */
  broken: boolean;
}

export interface LandingEntity {
  /** What the landing said; null when nothing was found. */
  found: string | null;
  /** What it says now. */
  value: string;
  /** Case forms of `value`, by language. A missing form falls back to the nominative. */
  forms: Record<string, LandingForms>;
  /** The forms of `found`, kept while another value stands in its place. */
  first?: { forms: Record<string, LandingForms>; short: Record<string, LandingForms> };
}

export interface LandingEntities {
  person: LandingEntity & { short: Record<string, LandingForms> };
  product: LandingEntity;
  price: LandingEntity;
  oldPrice: LandingEntity;
}

export interface LandingMediaChange {
  /** A file in the project's `media/` folder; absent when only the size changed. */
  file?: string;
  /** Whole per cent of the original size, 10–300; absent at 100. */
  scale?: number;
}

export const LANDING_SIDES = ['before', 'after', 'left', 'right'] as const;
export type LandingSide = (typeof LANDING_SIDES)[number];
export const LANDING_ALIGNS = ['left', 'center', 'right', 'full'] as const;
export type LandingAlign = (typeof LANDING_ALIGNS)[number];

/** How far from its place, per cent or pixels. */
export const LANDING_MAX_FREE = 1e5;
/** Which of the two a screen goes by. */
export type LandingFreeOn = 'free' | 'phone';
/** `x` in per cent of the original width of the picture, `y` in pixels. */
export interface LandingFree {
  x: number;
  y: number;
}

/**
 * Where a picture or a video stands now. `to` names the piece of the page it is put next to by the
 * place of that piece's tag in the landing's own HTML. The HTML never changes, so the piece counts
 * from its first place even when it was moved itself: nothing can go round in a circle.
 */
export interface LandingPlace {
  to?: { at: number; side: LandingSide };
  align?: LandingAlign;
  /** Over the page on a computer, this far from its place; on other screens it stays in the flow. */
  free?: LandingFree;
  /** The same on a phone. */
  phone?: LandingFree;
  /** Taken off the page; its file and size are kept for when it comes back. */
  gone?: true;
}

/** A piece of the page something can be put next to; `at` is where its tag begins. */
export interface LandingSpot {
  page: string;
  at: number;
  sides: LandingSide[];
}

/** The words drawn on a picture, as a model read them. */
export interface LandingPictureWords {
  text: string;
  /** null when the words are of no language: a name, a number. */
  language: string | null;
}
/** Names, prices and the headline are what is asked for; a page of small print is cut. */
export const LANDING_MAX_DRAWN_CHARS = 500;

/** A form's hidden field: ids, tokens, addresses and sums for a payment. It is never rewritten. */
export interface LandingHiddenField {
  page: string;
  name: string;
  value: string;
}

/** Everything Undo goes back over. */
export interface LandingEditState {
  /** The landing's own language; null until it is known. */
  language: string | null;
  /** The original language first, then translations in the order they were made. */
  languages: string[];
  /** The original text with tokens in place of names and prices, by block. */
  templates: Record<string, string>;
  /** Machine translation: language → block → template. */
  translations: Record<string, Record<string, string>>;
  /** What a person typed: language → block → template. Always wins over a translation. */
  edits: Record<string, Record<string, string>>;
  entities: LandingEntities;
  media: Record<string, LandingMediaChange>;
  /**
   * Whether words are drawn on a picture, by media; no key while nobody has looked. It is about the
   * landing's own picture, so a replaced file does not change it.
   */
  pictures: Record<string, boolean>;
  /**
   * What those words are, by media. Beside `pictures` and not in it: an older local app refuses a
   * whole project over an answer it does not know, and drops a field it does not know in silence.
   */
  drawn: Record<string, LandingPictureWords>;
  /** New addresses, by link. */
  links: Record<string, string>;
  /** By media. Of several next to one piece on one side, they stand in the order of these keys. */
  places: Record<string, LandingPlace>;
  /** Fields the landing did not have: `n1`, `n2`… Until one gets a file it is not in the export. */
  added: Record<string, { page: string }>;
}

/** The language key edits are kept under while the landing's own language is unknown. */
export const LANDING_UNKNOWN_LANGUAGE = 'und';

function emptyEntity(): LandingEntity {
  return { found: null, value: '', forms: {} };
}

export function emptyLandingState(): LandingEditState {
  return {
    language: null,
    languages: [],
    templates: {},
    translations: {},
    edits: {},
    entities: {
      person: { ...emptyEntity(), short: {} },
      product: emptyEntity(),
      price: emptyEntity(),
      oldPrice: emptyEntity()
    },
    media: {},
    pictures: {},
    drawn: {},
    links: {},
    places: {},
    added: {}
  };
}
