/**
 * Silence, once per audio shape.
 *
 * A screen's audio is always the same thing — nothing — so encoding it per run would be
 * paying repeatedly for a constant. One bank per (sample rate, channels) is built the first
 * time it is needed and then sliced by stream copy, which measured at ~30 ms against ~200 ms
 * to encode.
 */

import { mkdir, mkdtemp, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { ffmpegPath } from '../ffmpeg/tools.js';
import { applicationSupportRoot } from '../files/support-dir.js';
import { buildSilenceBankArgs } from '../ffmpeg/stitch-presets.js';
import { runTool, toolFailureCode, toolSucceeded } from './run.js';

/** The legacy full bank is still used for explicit preparation without a known screen. */
const BANK_SECONDS = 60 * 60 + 60;
// A first-frame-only run must not encode an hour of AAC before making its two samples.
// Fixed tiers bound cache growth while covering short intros and long held end screens.
const BANK_TIERS = [2, 60, 600, BANK_SECONDS] as const;
const DEFAULT_BITRATE_KBPS = 96;

export function silenceRoot(root = applicationSupportRoot()): string {
  return path.join(root, 'stitcher', 'silence');
}

/**
 * The bank's length is part of its name.
 *
 * A bank is only ever read, never inspected, so a shorter one left over from an earlier build
 * is used happily and every slice comes out truncated — which is exactly what happened when
 * the end screen grew from seconds to minutes: the picture ran 48 minutes and the silence 5.
 * Naming the length makes a longer bank a different file.
 */
export function silenceBankPath(
  sampleRate: number,
  channels: number,
  seconds: number,
  root = applicationSupportRoot()
): string {
  return path.join(
    silenceRoot(root),
    `silence-${sampleRate}-${channels}-${Math.ceil(seconds)}.aac`
  );
}

export interface SilenceBankOptions {
  sampleRate: number;
  channels: number;
  bitrateKbps?: number | null;
  /** The longest slice this bank has to serve. The bank is built to cover it with room. */
  neededSeconds?: number;
  root?: string;
  signal?: AbortSignal;
}

/**
 * Returns the bank's path, building it if this is the first time this shape is needed.
 *
 * Installed by staging into a temp directory and renaming, so a bank interrupted halfway
 * through cannot be found and used by the next run.
 */
export async function ensureSilenceBank(
  options: SilenceBankOptions
): Promise<{ ok: true; path: string } | { ok: false; error: string }> {
  const root = options.root ?? applicationSupportRoot();
  const needed = options.neededSeconds;
  const minimum = needed && needed > 0 ? Math.ceil(needed * 1.05) : BANK_SECONDS;
  const seconds = BANK_TIERS.find(tier => tier >= minimum) ?? minimum;
  const target = silenceBankPath(options.sampleRate, options.channels, seconds, root);
  // Reuse a longer bank, including one produced before tiering. Never serve a shorter
  // bank: it would silently truncate the screen's audio on the next longer request.
  for (const length of [seconds, ...BANK_TIERS.filter(tier => tier > seconds)]) {
    const candidate = silenceBankPath(options.sampleRate, options.channels, length, root);
    try {
      const stats = await stat(candidate);
      if (stats.size > 0) return { ok: true, path: candidate };
    } catch {
      // Not built yet.
    }
  }

  await mkdir(path.dirname(target), { recursive: true });
  // Keep publication atomic even when the system temp directory is on another
  // volume: rename from there would fail with EXDEV after successful encoding.
  const staging = await mkdtemp(path.join(path.dirname(target), '.staging-'));
  try {
    const staged = path.join(staging, 'silence.aac');
    const result = await runTool(
      ffmpegPath,
      buildSilenceBankArgs({
        output: staged,
        sampleRate: options.sampleRate,
        channels: options.channels,
        bitrateKbps: options.bitrateKbps || DEFAULT_BITRATE_KBPS,
        seconds
      }),
      { signal: options.signal }
    );
    if (!toolSucceeded(result))
      return {
        ok: false,
        // A cancelled bank stays SILENCE_BANK_FAILED, as before; only a full disk is new.
        error: result.cancelled ? 'SILENCE_BANK_FAILED' : toolFailureCode(result, 'SILENCE_BANK')
      };
    await rename(staged, target);
    return { ok: true, path: target };
  } catch {
    return { ok: false, error: 'SILENCE_BANK_FAILED' };
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}
