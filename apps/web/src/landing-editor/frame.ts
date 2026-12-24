import {
  blockPieces,
  hasSize,
  LANDING_BRIDGE_VERSION,
  readFrameMessage,
  scaleCss,
  type LandingBlock,
  type LandingBox,
  type LandingEditState,
  type LandingFrameMessage,
  type LandingHighlight,
  type LandingMediaFile,
  type LandingPageMessage
} from '@video-compressor/shared';

/** What goes to the preview frame, and how its messages are taken in (097). */

const encodePath = (path: string) => path.split('/').map(encodeURIComponent).join('/');

/** `still`: with none of the landing's own scripts. */
export const pageUrl = (previewUrl: string, page: string, channel: string, still = false) =>
  `${previewUrl}p/${encodePath(page)}?soty-channel=${encodeURIComponent(channel)}${
    still ? '&soty-still=1' : ''
  }`;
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

export interface FrameContent {
  state: LandingEditState;
  /** Blocks of the page in the frame. */
  blocks: readonly LandingBlock[];
  boxes: Record<string, LandingBox[]>;
  files: Record<string, LandingMediaFile>;
  language: string;
  query: string;
  previewUrl: string;
}

type Replaced = { url: string; poster: string | null };

/** The size of one picture while its slider moves. */
export interface SizeTrial {
  id: string;
  scale: number;
  /** Its original box here, when the unseen frame has not measured it yet. */
  box: LandingBox | null;
}

/** Under the slider a size is there at once: a transition of the page's own would lag behind it. */
const sizeOf = (id: string, scale: number, boxes: readonly LandingBox[], replaced: boolean) => {
  const picture = `[data-soty-media="${id}"]`;
  const css = scaleCss(picture, scale, boxes, replaced);
  return css && `${css}${picture}{transition:none!important}`;
};

/** Remembers what the frame shows and says only what differs from it. */
export class FrameDiff {
  private blocks = new Map<string, string>();
  private media = new Map<string, string>();
  private css = '';
  private language = '';

  /** The frame loaded anew: it shows the landing as it came. */
  reset(): void {
    this.blocks.clear();
    this.media.clear();
    this.css = '';
    this.language = '';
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
    const { state, language, previewUrl, files, boxes } = content;
    const blocks: Extract<LandingPageMessage, { type: 'render' }>['blocks'] = {};
    for (const block of content.blocks) {
      if (block.attribute) continue;
      const pieces = blockPieces(state, block, language, content.query);
      const text = JSON.stringify(pieces);
      if (this.blocks.get(block.id) === text) continue;
      this.blocks.set(block.id, text);
      blocks[block.id] = pieces;
    }

    const media: Record<string, Replaced | null> = {};
    const replaced = new Map<string, string>();
    let css = '';
    for (const [id, { file, scale }] of Object.entries(state.media)) {
      if (file) {
        const poster = files[file]?.poster;
        const change: Replaced = {
          url: mediaUrl(previewUrl, file),
          poster: poster ? mediaUrl(previewUrl, poster) : null
        };
        replaced.set(id, JSON.stringify(change));
        if (this.media.get(id) !== replaced.get(id)) media[id] = change;
      }
      if (scale && id !== trial?.id) css += sizeOf(id, scale, boxes[id] ?? [], Boolean(file));
    }
    if (trial)
      css += sizeOf(
        trial.id,
        trial.scale,
        boxes[trial.id]?.some(hasSize) ? boxes[trial.id]! : trial.box ? [trial.box] : [],
        Boolean(state.media[trial.id]?.file)
      );
    for (const id of this.media.keys()) if (!replaced.has(id)) media[id] = null;
    this.media = replaced;

    const same =
      css === this.css &&
      language === this.language &&
      !Object.keys(blocks).length &&
      !Object.keys(media).length;
    if (same) return null;
    this.css = css;
    this.language = language;
    return { type: 'render', blocks, media, css, language };
  }
}

export interface FrameMode {
  outline: boolean;
  highlight: LandingHighlight[];
}
