import { describe, expect, it } from 'vitest';
import type { InsertWord } from '@video-compressor/shared';
import { cuesOfDoc, previewSourceOf } from '../apps/web/src/studio/montage/document';
import type { MontageDoc } from '../apps/web/src/studio/montage/types';

/*
 * The export draws its captions from `cuesOfDoc`, the same function the preview's source is
 * made with: the person's lines are in the file because they are in the picture.
 */

const words: InsertWord[] = [
  { text: 'cok', startMs: 0, endMs: 300 },
  { text: 'iyi', startMs: 400, endMs: 700 }
];
const doc: MontageDoc = {
  placements: [],
  hook: null,
  hookText: '',
  music: null,
  voiceVolume: 1,
  musicVolume: 1,
  captions: 'bold',
  captionLayout: { y: null, scale: 1 },
  tracks: { voiceMuted: false, insertsMuted: false, musicMuted: false, insertsHidden: false },
  captionFixes: [{ startMs: 0, endMs: 700, text: 'çok iyi ışık' }]
};

describe('captions of an export', () => {
  it('take the words the person wrote, in the language of what they wrote', () => {
    const cues = cuesOfDoc(doc, { words });
    expect(cues.map(cue => cue.words)).toEqual([['ÇOK', 'İYİ', 'IŞIK']]);
  });

  it("are the preview's captions, cue for cue", () => {
    const source = previewSourceOf(doc, {
      main: 'm',
      totalMs: 1000,
      width: 720,
      height: 1280,
      words,
      facts: () => null
    });
    expect(source.captions?.cues).toEqual(cuesOfDoc(doc, { words }));
  });

  it('are the recognised ones when nothing was written', () => {
    const plain = { ...doc, captionFixes: undefined };
    expect(cuesOfDoc(plain, { words })[0]?.words).toEqual(['COK', 'IYI']);
  });
});
