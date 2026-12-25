import { packCaptionTrack, type CaptionTrackRequest, type PackedCaptionTrack } from './captionDraw';

/** One track a worker: `drawCaptionTrack` starts it, and lets it go with the answer. */
const scope = self as unknown as {
  onmessage: ((event: MessageEvent<CaptionTrackRequest>) => void) | null;
  postMessage(track: PackedCaptionTrack | null, transfer: Transferable[]): void;
};

scope.onmessage = ({ data }) => {
  let track: PackedCaptionTrack | null = null;
  try {
    track = packCaptionTrack(data);
  } catch {
    /* the page tries it itself, and says what went wrong */
  }
  scope.postMessage(track, track ? [track.pictures] : []);
};
