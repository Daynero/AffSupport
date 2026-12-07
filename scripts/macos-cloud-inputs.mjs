#!/usr/bin/env node
/**
 * The approved runtime inputs of the Mac packages, carried to the hosted build.
 *
 * A Mac package ships binaries nobody builds during a release: Node, FFmpeg,
 * whisper, the voice model and the source archives the licences require. They
 * were approved once, as exact bytes, and live on the release machine
 * (`release/inputs-*` for Apple silicon, `release/inputs/x64` for Intel). They
 * are too large for git and must not be rebuilt in the cloud -- a rebuilt
 * FFmpeg is a different FFmpeg, and nobody approved it.
 *
 * So the exact files travel as two assets of one GitHub release, and what is
 * pinned in the repository (`packaging/macos/cloud-inputs.json`) is a digest of
 * their *content*: every file's path, mode and SHA-256. An archive's own digest
 * would change with a timestamp; this one changes only when a byte that ships
 * does. The hosted build recomputes it after unpacking and stops on any
 * difference, so the asset is a courier and never a source of truth.
 *
 *   digest --arch=<arm64|x64> <directory>          print the content digest
 *   pack   --arch=<arch> --source=<dir> --out=<f>  archive a set that matches its pin
 *   fetch  --arch=<arch> --dir=<directory>         download, unpack, verify, bind
 *
 * `fetch` prints the variables the packager reads, as `KEY=value` lines, and
 * appends them to `$GITHUB_ENV` when there is one.
 */
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { appendFile, lstat, mkdir, mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { pathToFileURL } from 'node:url';

const exec = promisify(execFile);
const PIN_FILE = path.join('packaging', 'macos', 'cloud-inputs.json');
/** Finder leaves these wherever it has looked; they are not inputs. */
const NOISE = new Set(['.DS_Store']);

const sha256 = file =>
  new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    const input = createReadStream(file);
    input.on('data', chunk => hash.update(chunk));
    input.once('error', reject);
    input.once('end', () => resolve(hash.digest('hex')));
  });

/**
 * Every regular file below `root`, as `[posix path, absolute path, executable]`,
 * sorted by path. A link or a device is refused: an input is a file somebody
 * approved, not a pointer to wherever one might be.
 */
async function inputFiles(root) {
  const found = [];
  const walk = async directory => {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      if (NOISE.has(entry.name)) continue;
      const absolute = path.join(directory, entry.name);
      if (entry.isDirectory()) await walk(absolute);
      else if (entry.isFile()) {
        const info = await lstat(absolute);
        found.push([
          path.relative(root, absolute).split(path.sep).join('/'),
          absolute,
          Boolean(info.mode & 0o111)
        ]);
      } else throw new Error(`MACOS_CLOUD_INPUT_UNSUPPORTED: ${path.relative(root, absolute)}`);
    }
  };
  await walk(root);
  return found.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
}

/**
 * The digest of a set's content: path, executable bit and SHA-256 of each file.
 *
 * @param {string} root
 * @returns {Promise<{contentSha256: string, files: number, bytes: number}>}
 */
export async function contentDigest(root) {
  const files = await inputFiles(root);
  if (!files.length) throw new Error('MACOS_CLOUD_INPUT_EMPTY');
  const digest = createHash('sha256');
  let bytes = 0;
  for (const [relative, absolute, executable] of files) {
    digest.update(`${executable ? 'x' : '-'} ${await sha256(absolute)} ${relative}\n`);
    bytes += (await lstat(absolute)).size;
  }
  return { contentSha256: digest.digest('hex'), files: files.length, bytes };
}

/**
 * The pin of one target, validated: a file that is half filled in must not be
 * read as "nothing to check".
 *
 * @param {string} cwd
 * @param {string} arch
 */
export async function readPin(cwd, arch) {
  const pins = JSON.parse(await readFile(path.join(cwd, PIN_FILE), 'utf8'));
  const pin = pins?.targets?.[arch];
  if (
    pins?.schemaVersion !== 1 ||
    !/^[a-z0-9][a-z0-9.-]{0,62}$/u.test(pins.release ?? '') ||
    !pin ||
    !/^[A-Za-z0-9][A-Za-z0-9._-]{0,120}\.tar\.gz$/u.test(pin.asset ?? '') ||
    !/^[a-f0-9]{64}$/u.test(pin.contentSha256 ?? '') ||
    !pin.env ||
    Object.entries(pin.env).some(
      ([key, relative]) =>
        !/^[A-Z][A-Z0-9_]*$/u.test(key) ||
        typeof relative !== 'string' ||
        path.posix.normalize(relative) !== relative ||
        relative.startsWith('/') ||
        relative.startsWith('..')
    )
  )
    throw new Error(`MACOS_CLOUD_INPUT_PIN_INVALID: ${arch}`);
  return { release: pins.release, ...pin };
}

/** Stops unless `directory` holds exactly what the pin describes. */
export async function verifyAgainstPin(directory, pin) {
  const actual = await contentDigest(directory);
  if (actual.contentSha256 !== pin.contentSha256)
    throw new Error(
      `MACOS_CLOUD_INPUT_MISMATCH: ${directory} is ${actual.contentSha256}, the pin says ${pin.contentSha256}`
    );
  return actual;
}

/** The variables the packager reads, bound to files inside the unpacked set. */
export function bindings(directory, pin) {
  return {
    ...(pin.root ? { [pin.root]: directory } : {}),
    ...Object.fromEntries(
      Object.entries(pin.env).map(([key, relative]) => [key, path.join(directory, relative)])
    )
  };
}

const option = (args, name) =>
  args.find(arg => arg.startsWith(`--${name}=`))?.slice(name.length + 3) ?? null;

async function main(argv) {
  const [action, ...args] = argv;
  const arch = option(args, 'arch');
  if (!['arm64', 'x64'].includes(arch ?? '')) throw new Error('MACOS_CLOUD_INPUT_ARCH_REQUIRED');
  const cwd = process.cwd();

  if (action === 'digest') {
    const directory = args.find(arg => !arg.startsWith('--'));
    if (!directory) throw new Error('MACOS_CLOUD_INPUT_DIRECTORY_REQUIRED');
    process.stdout.write(`${JSON.stringify(await contentDigest(path.resolve(directory)))}\n`);
    return;
  }

  const pin = await readPin(cwd, arch);

  if (action === 'pack') {
    const source = option(args, 'source');
    const out = option(args, 'out');
    if (!source || !out) throw new Error('MACOS_CLOUD_INPUT_PACK_ARGUMENTS');
    // Only a set that is the approved one is ever archived.
    await verifyAgainstPin(path.resolve(source), pin);
    await mkdir(path.dirname(path.resolve(out)), { recursive: true });
    await exec(
      'tar',
      ['-czf', path.resolve(out), '--exclude', '.DS_Store', '-C', path.resolve(source), '.'],
      // No AppleDouble companions: they are this Mac's metadata, not inputs.
      { env: { ...process.env, COPYFILE_DISABLE: '1' }, maxBuffer: 16 * 1024 * 1024 }
    );
    // And the archive is opened once more, because what is uploaded is the
    // archive, not the directory it was made from.
    const check = await mkdtemp(path.join(os.tmpdir(), 'soty-inputs-check-'));
    try {
      await exec('tar', ['-xzf', path.resolve(out), '-C', check], { maxBuffer: 16 * 1024 * 1024 });
      await verifyAgainstPin(check, pin);
    } finally {
      await rm(check, { recursive: true, force: true });
    }
    process.stdout.write(`${pin.release} ${pin.asset} ${await sha256(path.resolve(out))}\n`);
    return;
  }

  if (action === 'fetch') {
    const destination = option(args, 'dir');
    if (!destination || !path.isAbsolute(destination))
      throw new Error('MACOS_CLOUD_INPUT_DIRECTORY_REQUIRED');
    const directory = path.join(destination, arch);
    await rm(directory, { recursive: true, force: true });
    await mkdir(directory, { recursive: true });
    const download = await mkdtemp(path.join(os.tmpdir(), 'soty-inputs-'));
    try {
      await exec(
        'gh',
        [
          'release',
          'download',
          pin.release,
          '--pattern',
          pin.asset,
          '--dir',
          download,
          ...(process.env.GITHUB_REPOSITORY ? ['--repo', process.env.GITHUB_REPOSITORY] : [])
        ],
        { maxBuffer: 16 * 1024 * 1024 }
      );
      await exec('tar', ['-xzf', path.join(download, pin.asset), '-C', directory], {
        maxBuffer: 16 * 1024 * 1024
      });
    } finally {
      await rm(download, { recursive: true, force: true });
    }
    const verified = await verifyAgainstPin(directory, pin);
    const bound = bindings(directory, pin);
    for (const [key, file] of Object.entries(bound))
      await lstat(file).catch(() => {
        throw new Error(`MACOS_CLOUD_INPUT_BINDING_MISSING: ${key}`);
      });
    const lines = Object.entries(bound)
      .map(([key, value]) => `${key}=${value}\n`)
      .join('');
    if (process.env.GITHUB_ENV) await appendFile(process.env.GITHUB_ENV, lines);
    process.stdout.write(lines);
    process.stderr.write(
      `macos-cloud-inputs: ${arch} verified (${verified.files} files, ${verified.bytes} bytes, ${verified.contentSha256})\n`
    );
    return;
  }

  throw new Error('MACOS_CLOUD_INPUT_ACTION_INVALID');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main(process.argv.slice(2)).catch(error => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  });
