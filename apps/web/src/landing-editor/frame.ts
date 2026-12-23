import {
  blockPieces,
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

/** Remembers what the frame shows and says only what differs from it. */
export class FrameDiff {
  private blocks = new Map<string, string>();
  private media = new Map<string, string>();
  private css = '';
  private language = '';
  private touched = false;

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

  /** A size was tried on: the next message goes even if it says nothing new, and clears it. */
  touch(): void {
    this.touched = true;
  }

  next(content: FrameContent): Extract<LandingPageMessage, { type: 'render' }> | null {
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
      if (scale)
        css += scaleCss(`[data-soty-media="${id}"]`, scale, boxes[id] ?? [], Boolean(file));
    }
    for (const id of this.media.keys()) if (!replaced.has(id)) media[id] = null;
    this.media = replaced;

    const same =
      !this.touched &&
      css === this.css &&
      language === this.language &&
      !Object.keys(blocks).length &&
      !Object.keys(media).length;
    if (same) return null;
    this.touched = false;
    this.css = css;
    this.language = language;
    return { type: 'render', blocks, media, css, language };
  }
}

export interface FrameMode {
  outline: boolean;
  highlight: LandingHighlight[];
}
