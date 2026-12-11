#!/usr/bin/env node
/**
 * Records gates a batch passed, for `npm run next:quick -- --confirm --skip-related`.
 *
 *   node scripts/record-next-quick-gates.mjs --base=<sha> --log=<gates log> \
 *     [--source=<sha, default HEAD>] [--files=N] [--tests=N] [--red]
 *
 * `--base` is the commit the gates measured the change from, and must be the base
 * next:quick will publish from; otherwise the record does not match and is refused there.
 */
import { execFileSync } from 'node:child_process';
import { recordGates } from './lib/next-quick-gates.mjs';

const args = process.argv.slice(2);
const value = name => args.find(arg => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
const resolve = ref =>
  execFileSync('git', ['rev-parse', '--verify', `${ref}^{commit}`], { encoding: 'utf8' }).trim();
const count = name => (value(name) === undefined ? undefined : Number(value(name)));

const base = value('base');
const log = value('log');
if (!base || !log) {
  process.stderr.write('usage: record-next-quick-gates.mjs --base=<sha> --log=<file>\n');
  process.exit(2);
}
const entry = recordGates(process.cwd(), {
  sourceSha: resolve(value('source') ?? 'HEAD'),
  base: resolve(base),
  ok: !args.includes('--red'),
  log,
  files: count('files'),
  tests: count('tests')
});
process.stdout.write(`${JSON.stringify(entry)}\n`);
