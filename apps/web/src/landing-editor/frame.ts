import {
  blockPieces,
  changeMedia,
  isAddedId,
  isGone,
  isLaid,
  isPlaced,
  LANDING_BRIDGE_VERSION,
  mediaNow,
  onPage,
  placeCss,
  readFrameMessage,
  scaleCss,
  type LandingBlock,
  type LandingBox,
  type LandingEditState,
  type LandingFrameMessage,
  type LandingFreeOn,
  type LandingHighlight,
  type LandingMedia,
  type LandingMediaFile,
  type LandingPageMessage,
  type LandingShown,
  type LandingSpot,
  type LandingTarget
} from '@video-compressor/shared';

/** What goes to the preview frame, and how its messages are taken in (097). */

const encodePath = (path: string) => path.split('/').map(encodeURIComponent).join('/');

/** `still`: with none of the landing's own scripts; `original`: with everything where it came. */
export const pageUrl = (
  previewUrl: string,
  page: string,
  channel: string,
  { still = false, original = false } = {}
) =>
  `${previewUrl}p/${encodePath(page)}?soty-channel=${encodeURIComponent(channel)}${
    still ? '&soty-still=1' : ''
  }${original ? '&original=1' : ''}`;
/** A file of the landing itself. */
export const sourceUrl = (previewUrl: string, file: string) => `${previewUrl}p/${encodePath(file)}`;
/** A file a person brought in. */
export const mediaUrl = (previewUrl: string, file: string) =>
  `${previewUrl}m/${encodeURIComponent(file)}`;

/** Only the names: no token, path or account ever goes into the frame. */
export function postToFrame(
  frame: HTMLIFrameElement | null,
  channel: string,
  message: LandingPageMessage
): void {
  // An isolated document has no origin to name; the window itself is the address.
  frame?.contentWindow?.postMessage({ ...message, v: LANDING_BRIDGE_VERSION, channel }, '*');
}

/** A message of this very frame and this very load of it; null for everything else. */
export function takeFrameMessage(
  event: MessageEvent,
  frame: HTMLIFrameElement | null,
  channel: string
): LandingFrameMessage | null {
  if (!frame?.contentWindow || event.source !== frame.contentWindow) return null;
  return readFrameMessage(event.data, channel);
}

/** What of one page stands where, and may be carried where. */
export interface FrameLayout {
  /** The media the page came with. */
  own: readonly LandingMedia[];
  spots: readonly LandingSpot[];
  /** Media that may be carried. */
  media: readonly string[];
  /** Media that were: those of one place in their order. */
  placed: Readonly<Record<string, LandingTarget>>;
  /** Media over the page, by the kind of screen. */
  free: Readonly<Record<LandingFreeOn, string[]>>;
}

/** A background is not a thing to carry, and a piece of a common picture is not one by itself. */
export const isCarried = ({ kind, sprite, fixed }: LandingMedia) =>
  kind !== 'background' && !sprite && !fixed;

export function frameLayout(
  state: LandingEditState,
  media: readonly LandingMedia[],
  spots: readonly LandingSpot[],
  page: string
): FrameLayout {
  const own = media.filter(item => onPage(item, page));
  const carried = mediaNow(own, state)
    .filter(item => isCarried(item) && onPage(item, page) && !isGone(state, item.id))
    .map(({ id }) => id);
  const known = new Set(carried);
  const placed = Object.entries(state.places).flatMap(([id, { to }]) =>
    to && known.has(id) ? [[id, to] as const] : []
  );
  const here = spots.filter(spot => spot.page === page);
  return {
    own,
    spots: here,
    media: here.length ? carried : [],
    placed: Object.fromEntries(placed),
    free: {
      free: carried.filter(id => state.places[id]?.free),
      phone: carried.filter(id => state.places[id]?.phone)
    }
  };
}

export interface FrameContent {
  state: LandingEditState;
  /** Blocks of the page in the frame. */
  blocks: readonly LandingBlock[];
  boxes: Record<string, LandingBox[]>;
  files: Record<string, LandingMediaFile>;
  language: string;
  query: string;
  previewUrl: string;
  layout: FrameLayout;
}

/** The size of one picture while its slider moves. */
export interface SizeTrial {
  id: string;
  scale: number;
  /** Its original box here, when the unseen frame has not measured it yet. */
  box: LandingBox | null;
}

const pictureOf = (id: string) => `[data-soty-media="${id}"]`;
const AT_ONCE = '{transition:none!important}';

/** Under the slider a size is there at once: a transition of the page's own would lag behind it. */
const sizeOf = (id: string, scale: number, boxes: readonly LandingBox[], replaced: boolean) => {
  const picture = pictureOf(id);
  const css = scaleCss(picture, scale, boxes, replaced);
  return css && `${css}${picture}${AT_ONCE}`;
};

/** Remembers what the frame shows and says only what differs from it. */
export class FrameDiff {
  private blocks = new Map<string, string>();
  private media = new Map<string, string>();
  private css = '';
  private language = '';
  private placed = new Map<string, string>();
  private sides: string | null = null;

  /** `opened`: the landing as it was laid out when the frame opened; the rest is told to it. */
  constructor(private readonly opened: LandingEditState | null = null) {}

  /** The frame loaded anew: it shows the landing as it came. */
  reset(): void {
    this.blocks.clear();
    this.media.clear();
    this.css = '';
    this.language = '';
    this.placed.clear();
    this.sides = null;
    for (const [id, { to }] of Object.entries(this.opened?.places ?? {}))
      if (to) this.placed.set(id, `${to.at} ${to.side}`);
  }

  /** Moved since: put there at once. One that went back home waits for the frame to open anew. */
  private moved({ layout }: FrameContent): Record<string, LandingTarget> | null {
    const { opened } = this;
    if (!opened) return null;
    const places = Object.entries(layout.placed).filter(([id, { at, side }]) => {
      const where = `${at} ${side}`;
      const there = this.placed.get(id) === where;
      this.placed.set(id, where);
      return !there && (!isAddedId(id) || opened.added[id]) && !isGone(opened, id);
    });
    return places.length ? Object.fromEntries(places) : null;
  }

  /** Gone since the frame opened: out of sight at once. */
  private hidden({ state }: FrameContent): string {
    const { opened } = this;
    if (!opened) return '';
    const gone = [
      ...Object.keys(state.places).filter(id => isGone(state, id) && !isGone(opened, id)),
      ...Object.keys(opened.added).filter(id => !state.added[id])
    ];
    return gone
      .map(id => `[data-soty-put="${id}"],${pictureOf(id)}{display:none!important}`)
      .join('');
  }

  /** The person typed into it: what stands there now is theirs, not what was sent. */
  forget(blockId: string): void {
    this.blocks.delete(blockId);
  }

  /** `trial`: the size under a moving slider, drawn by the very rules it will be written with. */
  next(
    content: FrameContent,
    trial: SizeTrial | null = null
  ): Extract<LandingPageMessage, { type: 'render' }> | null {
    const { state, language, previewUrl, files } = content;
    const blocks: Extract<LandingPageMessage, { type: 'render' }>['blocks'] = {};
    for (const block of content.blocks) {
      if (block.attribute) continue;
      const pieces = blockPieces(state, block, language, content.query);
      const text = JSON.stringify(pieces);
      if (this.blocks.get(block.id) === text) continue;
      this.blocks.set(block.id, text);
      blocks[block.id] = pieces;
    }

    const media: Record<string, LandingShown | null> = {};
    const replaced = new Map<string, string>();
    for (const [id, { file }] of Object.entries(state.media)) {
      if (file) {
        const poster = files[file]?.poster;
        const change: LandingShown = {
          url: mediaUrl(previewUrl, file),
          poster: poster ? mediaUrl(previewUrl, poster) : null,
          ...(files[file] ? { kind: files[file].kind } : {})
        };
        replaced.set(id, JSON.stringify(change));
        if (this.media.get(id) !== replaced.get(id)) media[id] = change;
      }
    }
    const css = this.sizes(content, trial);
    for (const id of this.media.keys()) if (!replaced.has(id)) media[id] = null;
    this.media = replaced;

    const places = this.moved(content);
    const same =
      !places &&
      css === this.css &&
      language === this.language &&
      !Object.keys(blocks).length &&
      !Object.keys(media).length;
    if (same) return null;
    const sides = JSON.stringify(
      Object.entries(state.places).map(([id, { align, free, phone }]) => [id, align, free, phone])
    );
    const turn = this.sides !== null && this.sides !== sides;
    this.sides = sides;
    this.css = css;
    this.language = language;
    return {
      type: 'render',
      blocks,
      media,
      css,
      language,
      ...(turn ? { turn } : {}),
      ...(places ? { places } : {})
    };
  }

  /** Every size and side of the page, as one text. */
  sizes(content: FrameContent, trial: SizeTrial | null = null): string {
    const { state, boxes } = content;
    let css = this.hidden(content);
    for (const [id, { file, scale }] of Object.entries(state.media))
      if (scale && id !== trial?.id && !isPlaced(state, id))
        css += sizeOf(id, scale, boxes[id] ?? [], Boolean(file));
    if (trial && !isPlaced(state, trial.id))
      css += sizeOf(
        trial.id,
        trial.scale,
        [...(boxes[trial.id] ?? []), ...(trial.box ? [trial.box] : [])],
        Boolean(state.media[trial.id]?.file)
      );
    return css + this.places(content, trial);
  }

  /** The sizes of those that were moved, aligned or added. */
  private places({ state, layout, boxes }: FrameContent, trial: SizeTrial | null): string {
    const tried = trial ? changeMedia(state, trial.id, { scale: trial.scale }) : state;
    const known = trial?.box
      ? { ...boxes, [trial.id]: [...(boxes[trial.id] ?? []), trial.box] }
      : boxes;
    const css = placeCss(tried, layout.own, known, pictureOf);
    const placed = mediaNow(layout.own, state).filter(({ id }) => isLaid(state, id));
    return css && `${css}${placed.map(({ id }) => pictureOf(id)).join()}${AT_ONCE}`;
  }
}

export interface FrameMode {
  outline: boolean;
  highlight: LandingHighlight[];
}
