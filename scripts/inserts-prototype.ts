/**
 * Auto-inserts render prototype, no AI: every slot is filled from the wish proportions.
 *
 * Measures how long one variation takes on this machine, so the timing on a buyer's Mac or
 * Windows laptop is known before the feature ships.
 *
 *   npx tsx scripts/inserts-prototype.ts --main voice.mp4 --folder clips/гроші --folder clips/ліки \
 *     [--hooks clips/хуки] [--music clips/музика] [--music-volume 0.2] [--voice-volume 1] \
 *     [--wish "гроші 70, ліки 30"] [--variations 2] [--captions karaoke] [--out out/]
 *
 * No transcript here, so captions show placeholder words spaced across the voiceover.
 */

import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import {
  DEFAULT_INSERTS_SETTINGS,
  allocateInsertFolders,
  buildInsertSlots,
  hookOffsetMs,
  planInsertsVariations,
  type InsertCaptionStyle,
  type InsertWord,
  type InsertsJobSettings
} from '@video-compressor/shared';
import { probeMedia } from '../apps/agent/src/ffmpeg/tools.js';
import { scanClipFolders } from '../apps/agent/src/inserts/library.js';
import { renderInsertsVariation } from '../apps/agent/src/inserts/render.js';

const { values } = parseArgs({
  options: {
    main: { type: 'string' },
    folder: { type: 'string', multiple: true },
    hooks: { type: 'string' },
    music: { type: 'string' },
    'music-volume': { type: 'string', default: '0.2' },
    'voice-volume': { type: 'string', default: '1' },
    wish: { type: 'string', default: '' },
    variations: { type: 'string', default: '2' },
    captions: { type: 'string', default: 'karaoke' },
    out: { type: 'string', default: 'inserts-out' },
    preset: { type: 'string', default: 'medium' }
  }
});

async function main(): Promise<void> {
  if (!values.main || !values.folder?.length) {
    console.error('Usage: --main <video> --folder <dir> [--folder <dir> ...]');
    process.exit(2);
  }
  const mainPath = values.main;
  const folderPaths = values.folder;

  const info = await probeMedia(mainPath);
  const durationMs = Math.round(info.duration * 1000);
  const library = await scanClipFolders(folderPaths);
  const hooks = values.hooks ? (await scanClipFolders([values.hooks])).clips : [];
  const music = values.music
    ? (await scanClipFolders([values.music], { kind: 'music' })).clips
    : [];
  console.log(
    `main ${info.width}x${info.height} ${info.duration.toFixed(1)}s, ${library.clips.length} clips in ${library.folders.length} folders, ${hooks.length} hooks`
  );

  // Placeholder transcript: one word every 400 ms, so slots and captions have something to snap to.
  const words: InsertWord[] = [];
  for (let at = 200, n = 1; at + 300 < durationMs; at += 400, n++) {
    words.push({ text: `слово${n}`, startMs: at, endMs: at + 300 });
  }

  const settings: InsertsJobSettings = {
    ...DEFAULT_INSERTS_SETTINGS,
    captions: values.captions as InsertCaptionStyle,
    variations: Number(values.variations),
    // A hooks folder, or clips whose note says "хук".
    hook:
      hooks.length || library.clips.some(clip => clip.hints?.hook)
        ? {
            ...DEFAULT_INSERTS_SETTINGS.hook,
            source: 'folder',
            mode: 'prepend',
            durationSeconds: 3
          }
        : DEFAULT_INSERTS_SETTINGS.hook,
    music: {
      enabled: music.length > 0,
      path: values.music ?? null,
      musicVolume: Number(values['music-volume']),
      voiceVolume: Number(values['voice-volume'])
    }
  };
  const slots = buildInsertSlots(words, durationMs, settings.timing, settings.seed);

  // "гроші 70, ліки 30" → shares; without a wish every folder gets an equal share.
  const wish = values.wish
    ? values.wish.split(',').map(part => {
        const match = /^\s*(.+?)\s+(\d+)\s*%?\s*$/.exec(part);
        return { folder: match?.[1] ?? part.trim(), share: Number(match?.[2] ?? 1) };
      })
    : library.folders.map(folder => ({ folder: folder.name, share: 1 }));
  const assignments = allocateInsertFolders(
    slots,
    { slots: slots.map(slot => ({ index: slot.index, folder: '', kind: 'fill' as const })), wish },
    library.folders
  );

  const variations = planInsertsVariations({
    slots,
    assignments,
    clips: library.clips,
    hooks,
    music,
    settings,
    journal: [],
    now: Date.now()
  });

  await mkdir(values.out, { recursive: true });
  const byKey = new Map([...library.clips, ...hooks, ...music].map(clip => [clip.key, clip]));

  for (const variation of variations) {
    const hookClip = variation.hook ? byKey.get(variation.hook.clipKey) : undefined;
    const hookStartMs = variation.hook?.offsetMs ?? 0;
    const hookMs = hookClip
      ? Math.min(hookClip.durationMs - hookStartMs, settings.hook.durationSeconds * 1000)
      : 0;
    const offsetMs = hookOffsetMs(settings.hook, hookMs);
    const outputPath = path.join(values.out, `variation-${variation.variation + 1}.mp4`);
    const render = await renderInsertsVariation({
      mainPath,
      outputPath,
      width: info.width,
      height: info.height,
      frameRate: Math.round(info.frameRate || 30),
      hasAudio: info.hasAudio,
      inserts: variation.placements.map(placement => ({
        ...placement,
        clipPath: byKey.get(placement.clipKey)!.absolutePath
      })),
      hook: hookClip
        ? {
            path: hookClip.absolutePath,
            mode: settings.hook.mode,
            durationMs: hookMs,
            offsetMs: hookStartMs,
            hasAudio: true
          }
        : null,
      music: variation.music
        ? {
            path: byKey.get(variation.music.clipKey)!.absolutePath,
            volume: settings.music.musicVolume,
            offsetMs: variation.music.offsetMs,
            outputMs: durationMs + offsetMs
          }
        : null,
      voiceVolume: settings.music.voiceVolume,
      crf: settings.crf,
      preset: values.preset,
      words,
      captions: settings.captions,
      captionOffsetMs: offsetMs,
      totalMs: durationMs + offsetMs,
      onProgress: fraction => process.stdout.write(`\r  ${Math.round(fraction * 100)}%   `)
    });
    process.stdout.write('\n');
    const used = variation.placements.map(p => `${(p.startMs / 1000).toFixed(1)}s ${p.clipKey}`);
    console.log(
      `${outputPath}: ${render.ok ? 'ok' : 'FAILED'} in ${(render.elapsedMs / 1000).toFixed(1)}s` +
        (render.captionsSkipped ? ' (captions skipped: this FFmpeg has no libass)' : '')
    );
    console.log(
      `  hook: ${variation.hook?.clipKey ?? 'none'}, music: ${variation.music?.clipKey ?? 'none'}\n  ${used.join('\n  ')}`
    );
    if (!render.ok) console.log(render.result.stderr);
  }
}

void main();
