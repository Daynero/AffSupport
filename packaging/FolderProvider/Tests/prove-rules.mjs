// Builds the core and the app's side of the folders with their tests and runs them. Then it takes the rules of
// `rules.json` away, one at a time, in a copy: the tests named beside a rule must fall without it. A test that no rule
// names is an error too, for nothing says that it can fall.
//
//   node prove-rules.mjs            macOS with the Xcode tools; CI runs it, see space-folder-mac.yml
//   node prove-rules.mjs 2/2        all the tests, and the second half of the rules
import { execFile } from 'node:child_process';
import console from 'node:console';
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const source = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const work = mkdtempSync(path.join(os.tmpdir(), 'soty-rules-'));
const rules = JSON.parse(readFileSync(path.join(source, 'Tests/rules.json'), 'utf8'));
const [part, parts] = (process.argv[2] ?? '1/1').split('/').map(Number);
if (!(Number.isInteger(part) && Number.isInteger(parts) && part >= 1 && part <= parts))
  throw new Error(`Not a part of the rules: ${process.argv[2]}`);
const files = ['Core', 'App', 'Tests'].flatMap(folder =>
  readdirSync(path.join(source, folder))
    .filter(name => name.endsWith('.swift'))
    .map(name => `${folder}/${name}`)
);
// The words of the app, those of the folder among them. In the copies the file lies beside the core.
const words = 'Core/Words.swift';
files.push(words);

/** One object per file: without a rule only its own file is compiled again. */
const objects = Object.fromEntries(
  files.map(file => {
    const stem = `objects/${path.basename(file, '.swift')}`;
    return [file, { object: `${stem}.o`, 'swift-dependencies': `${stem}.swiftdeps` }];
  })
);
objects[''] = { 'swift-dependencies': 'objects/all.swiftdeps' };

function run(command, args, cwd, timeout) {
  return new Promise(resolve => {
    execFile(command, args, { cwd, timeout, maxBuffer: 1 << 26 }, (error, stdout, stderr) =>
      resolve({
        ok: !error,
        output: stdout + stderr,
        end: error ? `code ${error.code}, signal ${error.signal}` : 'code 0'
      })
    );
  });
}
const build = folder =>
  run(
    'xcrun',
    [
      ...['swiftc', '-incremental', '-output-file-map', 'objects.json', '-Onone'],
      ...['-swift-version', '5', '-target', 'arm64-apple-macos13.0', '-module-name', 'FolderCore'],
      ...['-o', 'core-tests', ...files]
    ],
    folder,
    240_000
  );
// All the tests together take a minute here and longer in CI; a few named ones take seconds, and a minute is a hang.
const test = (folder, names = []) =>
  run(
    './core-tests',
    [path.join(source, 'Examples'), ...names],
    folder,
    names.length ? 60_000 : 300_000
  );
const seconds = since => `${((Date.now() - since) / 1000).toFixed(1)} s`;

/** null when every named test has fallen without the rule. */
async function complaint(rule, index) {
  const folder = path.join(work, `without-${index}`);
  try {
    // `cp` keeps the times of the files to the nanosecond, and the compiler goes by them.
    await run('cp', ['-Rp', path.join(work, 'all'), folder], work, 60_000);
    const file = path.join(folder, rule.file.includes('/') ? '' : 'Core', rule.file);
    if (!rule.tests.length) return 'names no test';
    let text = readFileSync(file, 'utf8');
    for (const { find, replace } of rule.edits) {
      const pieces = text.split(find);
      if (pieces.length !== 2) return `${pieces.length - 1} places in ${rule.file} for: ${find}`;
      text = pieces.join(replace);
    }
    writeFileSync(file, text);
    const built = await build(folder);
    if (!built.ok) return `does not compile without it:\n${built.output}`;
    const { output, end } = await test(folder, rule.tests);
    const lines = output.split('\n');
    const standing = rule.tests.filter(
      name => !lines.some(line => line.startsWith(`FAILED  ${name} |`))
    );
    return standing.length ? `still stands: ${standing.join('; ')} (${end})\n${output}` : null;
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

async function main() {
  const all = path.join(work, 'all');
  mkdirSync(path.join(all, 'objects'), { recursive: true });
  // Of the extension only what the system reads without its code: the conditions of the windows, and their texts.
  for (const folder of ['Core', 'App', 'Tests', 'Extension'])
    cpSync(path.join(source, folder), path.join(all, folder), { recursive: true });
  cpSync(path.join(source, '../MenuBar/Words.swift'), path.join(all, words));
  writeFileSync(path.join(all, 'objects.json'), JSON.stringify(objects));

  let since = Date.now();
  const built = await build(all);
  console.log(built.output);
  if (!built.ok) return false;
  console.log(`built in ${seconds(since)}`);
  const whole = await test(all);
  console.log(whole.output);
  if (!whole.ok) return false;

  const named = new Set(rules.flatMap(rule => rule.tests));
  const names = [...whole.output.matchAll(/^ok {6}(.+)$/gmu)].map(match => match[1]);
  const unnamed = names.filter(name => !named.has(name));
  if (unnamed.length) {
    console.log(`No rule names these tests:\n${unnamed.join('\n')}`);
    return false;
  }

  since = Date.now();
  let unproven = 0;
  const queue = [...rules.entries()].filter(([index]) => index % parts === part - 1);
  const count = queue.length;
  const worker = async () => {
    for (let next = queue.shift(); next; next = queue.shift()) {
      const [index, rule] = next;
      const wrong = await complaint(rule, index);
      if (wrong) unproven += 1;
      console.log(wrong ? `UNPROVEN  ${rule.rule}: ${wrong}` : `proven    ${rule.rule}`);
    }
  };
  await Promise.all(Array.from({ length: os.availableParallelism() }, worker));
  console.log(`${count} of ${rules.length} rules, ${unproven} unproven, ${seconds(since)}`);
  return unproven === 0;
}

process.exitCode = 1;
try {
  if (await main()) process.exitCode = 0;
} finally {
  rmSync(work, { recursive: true, force: true });
}
