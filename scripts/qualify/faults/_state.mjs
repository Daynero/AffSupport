/**
 * What every fault script of the qualification shares.
 *
 * The capture tool runs a fault script with the owned bundle's path and its
 * support directory and nothing else -- no token, no caller environment. The
 * scripts still have to leave traces and markers where the runner finds them:
 * that place is `state/` beside the directory the owned bundle is installed in
 * (`<run root>/run/Soty Beta.app` → `<run root>/state`), so it follows the
 * bundle and needs no variable.
 */
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

export const app = process.env.SOTY_PROBE_APP;
export const support = process.env.SOTY_PROBE_SUPPORT;
if (!app || !support) throw new Error('QUALIFY_FAULT_OUTSIDE_CAPTURE');

export const state = path.join(path.dirname(path.dirname(app)), 'state');
mkdirSync(state, { recursive: true });

/** Appends one timed line to a trace the runner collects as evidence. */
export const trace = name => entry =>
  appendFileSync(path.join(state, name), `${JSON.stringify({ at: Date.now(), ...entry })}\n`);

export const release = () =>
  JSON.parse(readFileSync(path.join(app, 'Contents/Resources/release.json'), 'utf8'));

/**
 * The loopback port a beta agent serves on -- the capture tool's own default origin
 * (scripts/lib/native-update-capture.mjs). Beta packaging asserts it never moves.
 */
export const AGENT_PORT = 43140;

export const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

/** Processes running from inside the owned bundle: `[pid, command]`. */
export async function ownedProcesses(prefix = `${app}/Contents/`) {
  const { execFileSync } = await import('node:child_process');
  return execFileSync('/bin/ps', ['-axo', 'pid=,comm='], { encoding: 'utf8' })
    .split('\n')
    .map(line => /^\s*(\d+)\s+(.+)$/u.exec(line))
    .filter(match => match && match[2].startsWith(prefix))
    .map(match => [Number(match[1]), match[2]]);
}
