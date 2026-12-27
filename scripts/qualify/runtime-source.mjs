/**
 * The runtime a hosted fixture build borrows, in the shape the beta packager reads.
 *
 * scripts/package-beta-mac.sh takes node, the media tools and their licenses from
 * a «source app» (BETA_RUNTIME_SOURCE_APP): on the release machine that is the
 * last production app. A hosted Mac has no production app, only the approved
 * runtime inputs scripts/macos-cloud-inputs.mjs fetched and verified. The x64
 * set is already laid out like an app. The arm64 set is flat, so it is laid out
 * here -- the same files, the places an app keeps them in.
 *
 * Usage (after `macos-cloud-inputs.mjs fetch`, whose bindings are in the env):
 *   node scripts/qualify/runtime-source.mjs --out=<dir>     prints the source app's path
 */
import { chmodSync, copyFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PLACES = Object.freeze({
  NODE_BINARY: 'runtime/node',
  FFMPEG_BINARY: 'runtime/bin/ffmpeg',
  FFPROBE_BINARY: 'runtime/bin/ffprobe',
  WHISPER_BINARY: 'runtime/bin/whisper-cli',
  WHISPER_VAD_MODEL: 'runtime/models/ggml-silero-v5.1.2.bin'
});
const SOURCES = Object.freeze([
  'FFMPEG_SOURCE_ARCHIVE',
  'X264_SOURCE_ARCHIVE',
  'DAV1D_SOURCE_ARCHIVE'
]);

/** @returns {string} the directory to give the beta packager as its source app */
export function runtimeSource(env, out) {
  // An app-shaped set carries its own provenance and is verified as such by the packager.
  if (env.MACOS_RUNTIME_INPUT_ROOT) return path.resolve(env.MACOS_RUNTIME_INPUT_ROOT);
  const resources = path.join(out, 'Contents/Resources');
  for (const [name, place] of Object.entries(PLACES)) {
    if (!env[name]) throw new Error(`QUALIFY_RUNTIME_INPUT_MISSING ${name}`);
    const target = path.join(resources, place);
    mkdirSync(path.dirname(target), { recursive: true });
    copyFileSync(env[name], target);
    if (!place.includes('/models/')) chmodSync(target, 0o755);
  }
  for (const name of SOURCES) {
    if (!env[name]) throw new Error(`QUALIFY_RUNTIME_INPUT_MISSING ${name}`);
    const target = path.join(resources, 'licenses/sources', path.basename(env[name]));
    mkdirSync(path.dirname(target), { recursive: true });
    copyFileSync(env[name], target);
  }
  return path.resolve(out);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const out = process.argv.find(value => value.startsWith('--out='))?.slice(6);
  if (!out) throw new Error('QUALIFY_RUNTIME_SOURCE_OUT_REQUIRED');
  process.stdout.write(`${runtimeSource(process.env, path.resolve(out))}\n`);
}
