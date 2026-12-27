/**
 * The filter that cuts rows out of a frame as raw RGB, exactly as many as asked for.
 *
 * A plain `crop` on a video with halved colour (every phone's and editor's) rounds an odd height
 * down to an even one. The reader counts bytes, so each strip would come a row short, and every
 * next one would start a row further into the picture: colours read from there are of nothing.
 */
export const cropRows = (width: number, rows: number, top: number): string =>
  `crop=${width}:${rows}:0:${top}:exact=1`;
