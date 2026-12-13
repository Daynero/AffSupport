/**
 * Where the sound in a file actually stops.
 *
 * A creative that has been through the stitcher carries its final photo for thirty to sixty
 * minutes, and under that photo is silence this application generated itself. Measured on one
 * real file: fifty-nine minutes of audio, of which seventy seconds is speech and fifty-eight
 * minutes is the held screen. Whisper listened to all of it — about two hours of work on an M1
 * to recover seventy seconds of text.
 *
 * So the tail is cut before whisper is asked anything. This is not a quality trade: what is
 * removed is below the noise floor for half a minute or more, at the very end of the file.
 * There is no speech in it to lose — the only thing a model can produce from silence is the
 * invented subtitle credit that VAD exists to prevent.
 *
 * Three rules keep it honest:
 *
 * - **Only the tail.** A gap in the middle is left exactly where it is, so every timestamp the
 *   transcript carries still lines up with the source.
 * - **Only a long one.** A pause between sentences is not a tail; the run has to be long enough
 *   that no one could mistake it for one.
 * - **With room to spare.** The cut lands a couple of seconds after the last sound, so a word
 *   trailing off into quiet keeps its ending.
 */

import { open } from 'node:fs/promises';

/** 16-bit mono PCM at 16 kHz — what `runExtract` writes, and all this reads. */
const BYTES_PER_SAMPLE = 2;
const SAMPLE_RATE = 16_000;

/**
 * Finds the PCM samples inside a RIFF/WAVE file.
 *
 * FFmpeg does not write the canonical forty-four bytes: it puts a `LIST/INFO` chunk with an
 * encoder tag before `data`, so the samples start later than the textbook says. Reading
 * from byte forty-four treated that chunk as audio — loud enough to count as sound, which
 * meant a file of pure silence was never recognised as one — and shifted every sample
 * position by the chunk's length. Walking the chunks is the only reading that is right for
 * every writer.
 */
async function locateDataChunk(
  handle: import('node:fs/promises').FileHandle,
  size: number
): Promise<{ offset: number; bytes: number }> {
  const header = Buffer.alloc(12);
  const { bytesRead } = await handle.read(header, 0, 12, 0);
  if (
    bytesRead < 12 ||
    header.toString('ascii', 0, 4) !== 'RIFF' ||
    header.toString('ascii', 8, 12) !== 'WAVE'
  ) {
    throw new Error('Prepared audio is not a RIFF/WAVE file.');
  }
  const chunk = Buffer.alloc(8);
  let position = 12;
  while (position + 8 <= size) {
    const read = await handle.read(chunk, 0, 8, position);
    if (read.bytesRead < 8) break;
    const id = chunk.toString('ascii', 0, 4);
    const length = chunk.readUInt32LE(4);
    if (id === 'data') {
      // A streamed WAV may carry a placeholder length; the file's own size is the truth.
      const available = size - (position + 8);
      if (length !== 0xffff_ffff && (length > available || length % BYTES_PER_SAMPLE !== 0)) {
        throw new Error('Prepared audio PCM data is truncated or misaligned.');
      }
      return { offset: position + 8, bytes: length === 0xffff_ffff ? available : length };
    }
    // Chunks are word-aligned: an odd length is followed by one pad byte.
    position += 8 + length + (length % 2);
  }
  throw new Error('Prepared audio has no readable PCM data chunk.');
}

/**
 * Only exact digital silence is safe to trim without a speech detector.
 * A fixed -50 dB cutoff can discard a quiet final sentence before normalization.
 * Generated silent holds are zero; low-level room noise is retained deliberately.
 */
const SILENCE_PEAK = 0;
/** How much quiet must sit at the end before any of it is treated as a tail. */
export const MIN_TAIL_SECONDS = 30;
/** Kept after the last sound, so a fading word is not clipped. */
export const TAIL_PAD_SECONDS = 2;
/** Read backwards in blocks rather than loading an hour of audio into memory. */
const BLOCK_SAMPLES = 1 << 16;

export interface SpeechExtent {
  /** Total length of the audio, in seconds. */
  durationSeconds: number;
  /** Where the last sound is, in seconds; 0 when the file is silent throughout. */
  lastSoundSeconds: number;
  /**
   * What whisper should be given, in seconds — the whole file when there is no tail worth
   * removing, so the caller can pass this on without deciding anything itself.
   */
  audibleSeconds: number;
  /** How much was cut. Zero means nothing was. */
  trimmedSeconds: number;
}

/**
 * Scans backwards from the end of a PCM WAV for the last sample that is not silence.
 *
 * Backwards on purpose: the answer is almost always in the last few seconds of a normal file,
 * and in a stitched one it is an hour away from the end — either way the scan stops as soon as
 * it finds sound, rather than reading the whole file to learn what it already knew.
 */
export async function measureSpeechExtent(wavPath: string): Promise<SpeechExtent> {
  const handle = await open(wavPath, 'r');
  try {
    const { size } = await handle.stat();
    const data = await locateDataChunk(handle, size);
    const totalSamples = Math.floor(data.bytes / BYTES_PER_SAMPLE);
    const durationSeconds = totalSamples / SAMPLE_RATE;
    if (totalSamples === 0) {
      return { durationSeconds: 0, lastSoundSeconds: 0, audibleSeconds: 0, trimmedSeconds: 0 };
    }

    const threshold = Math.round(SILENCE_PEAK * 32_767);
    const buffer = Buffer.allocUnsafe(BLOCK_SAMPLES * BYTES_PER_SAMPLE);
    let lastSoundSample = -1;
    for (let end = totalSamples; end > 0 && lastSoundSample < 0; end -= BLOCK_SAMPLES) {
      const start = Math.max(0, end - BLOCK_SAMPLES);
      const count = end - start;
      const { bytesRead } = await handle.read(
        buffer,
        0,
        count * BYTES_PER_SAMPLE,
        data.offset + start * BYTES_PER_SAMPLE
      );
      const samples = Math.floor(bytesRead / BYTES_PER_SAMPLE);
      for (let index = samples - 1; index >= 0; index -= 1) {
        if (Math.abs(buffer.readInt16LE(index * BYTES_PER_SAMPLE)) > threshold) {
          lastSoundSample = start + index;
          break;
        }
      }
    }

    const lastSoundSeconds = lastSoundSample < 0 ? 0 : lastSoundSample / SAMPLE_RATE;
    const tail = durationSeconds - lastSoundSeconds;
    // A file with nothing in it at all is left alone: whisper returning nothing is the right
    // answer, and a zero-length input is not.
    if (lastSoundSample < 0 || tail < MIN_TAIL_SECONDS) {
      return {
        durationSeconds,
        lastSoundSeconds,
        audibleSeconds: durationSeconds,
        trimmedSeconds: 0
      };
    }
    const audibleSeconds = Math.min(durationSeconds, lastSoundSeconds + TAIL_PAD_SECONDS);
    return {
      durationSeconds,
      lastSoundSeconds,
      audibleSeconds,
      trimmedSeconds: durationSeconds - audibleSeconds
    };
  } finally {
    await handle.close();
  }
}

/** Only exact digital zero can justify suppressing text without speech evidence. */
export async function isDigitalSilence(
  wavPath: string,
  startSeconds: number,
  durationSeconds: number
): Promise<boolean> {
  const handle = await open(wavPath, 'r');
  try {
    const data = await locateDataChunk(handle, (await handle.stat()).size);
    let position = Math.floor(startSeconds * SAMPLE_RATE) * BYTES_PER_SAMPLE;
    const end = Math.min(
      data.bytes,
      Math.ceil((startSeconds + durationSeconds) * SAMPLE_RATE) * BYTES_PER_SAMPLE
    );
    const buffer = Buffer.alloc(BLOCK_SAMPLES * BYTES_PER_SAMPLE);
    while (position < end) {
      const count = Math.min(buffer.length, end - position);
      const read = await handle.read(buffer, 0, count, data.offset + position);
      if (read.bytesRead === 0) throw new Error('Audio ended before its reported PCM range.');
      if (buffer.subarray(0, read.bytesRead).some(byte => byte !== 0)) return false;
      position += read.bytesRead;
    }
    return true;
  } finally {
    await handle.close();
  }
}

/** A stretch without words this long is checked for sound. */
const GAP_SECONDS = 4;
/** A word's end is not trusted past this: whisper stretches one over what it skipped. */
const LONGEST_WORD_MS = 2_000;
/** Frames are a quarter of a second, loud when within 12 dB of the worded audio. */
const FRAME_SAMPLES = SAMPLE_RATE / 4;
const LOUD_SHARE = 0.25;

/**
 * Whether sound that could be speech was left without words. The check for a run without a
 * speech detector: a real pause is quiet, a passage the decoder skipped is not.
 */
export async function hasAudibleGap(
  wavPath: string,
  words: readonly { startMs: number; endMs: number }[],
  durationSeconds: number
): Promise<boolean> {
  const handle = await open(wavPath, 'r');
  try {
    const data = await locateDataChunk(handle, (await handle.stat()).size);
    const pcm = Buffer.alloc(data.bytes);
    await handle.read(pcm, 0, data.bytes, data.offset);
    const frames: number[] = [];
    for (let start = 0; start + FRAME_SAMPLES * BYTES_PER_SAMPLE <= pcm.length; ) {
      let sum = 0;
      for (let i = 0; i < FRAME_SAMPLES; i += 1, start += BYTES_PER_SAMPLE)
        sum += pcm.readInt16LE(start) ** 2;
      frames.push(Math.sqrt(sum / FRAME_SAMPLES));
    }
    const perSecond = SAMPLE_RATE / FRAME_SAMPLES;
    const worded = new Set<number>();
    for (const word of words) {
      const end = Math.min(word.endMs, word.startMs + LONGEST_WORD_MS);
      for (
        let frame = Math.floor((word.startMs / 1000) * perSecond);
        frame <= Math.floor((end / 1000) * perSecond);
        frame += 1
      )
        worded.add(frame);
    }
    const spoken = frames.filter((_, index) => worded.has(index)).sort((a, b) => a - b);
    const loud = Math.max(1, (spoken[spoken.length >> 1] ?? 0) * LOUD_SHARE);
    const total = Math.min(frames.length, Math.floor(durationSeconds * perSecond));
    let gap = 0;
    let loudInGap = 0;
    for (let index = 0; index <= total; index += 1) {
      if (index < total && !worded.has(index)) {
        gap += 1;
        if (frames[index] > loud) loudInGap += 1;
        continue;
      }
      if (gap >= GAP_SECONDS * perSecond && loudInGap * 2 >= gap) return true;
      gap = 0;
      loudInGap = 0;
    }
    return false;
  } finally {
    await handle.close();
  }
}
