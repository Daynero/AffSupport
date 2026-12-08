#!/usr/bin/env node
/**
 * The flags a hosted fixture build is dispatched with.
 *
 * .github/workflows/qualify-fixture-builds.yml needs two values of the release
 * machine's beta profile, both public halves: the beta entitlement PUBLIC key
 * and the publishable key of the loopback beta stack. This reads exactly those
 * two names out of `.env.beta` and prints them as `gh workflow run` flags.
 * Nothing else of the file is read into the output, whatever else it holds.
 *
 * Usage: node scripts/qualify/hosted-build-flags.mjs --sha=<40 hex> [--env=<.env.beta>]
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PUBLIC = Object.freeze({
  AGENT_ENTITLEMENT_PUBLIC_KEY: ['entitlement_public_key', /^[A-Za-z0-9+/]{80,200}={0,2}$/u],
  VITE_SUPABASE_PUBLISHABLE_KEY: ['supabase_publishable_key', /^[A-Za-z0-9._-]{20,400}$/u]
});

/** @returns {string[]} `-f name=value` pairs, in a fixed order */
export function hostedBuildFlags(envText, sha) {
  if (!/^[a-f0-9]{40}$/u.test(sha ?? '')) throw new Error('QUALIFY_SHA_REQUIRED');
  const flags = ['-f', `source_sha=${sha}`];
  for (const [name, [input, shape]] of Object.entries(PUBLIC)) {
    const line = envText.split('\n').find(entry => entry.startsWith(`${name}=`));
    const value = line?.slice(name.length + 1).trim() ?? '';
    if (!shape.test(value)) throw new Error(`QUALIFY_BETA_SETTING_INVALID ${name}`);
    flags.push('-f', `${input}=${value}`);
  }
  return flags;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const option = name =>
    process.argv.find(value => value.startsWith(`--${name}=`))?.slice(name.length + 3);
  const flags = hostedBuildFlags(
    readFileSync(path.resolve(option('env') ?? '.env.beta'), 'utf8'),
    option('sha')
  );
  process.stdout.write(`${flags.join(' ')}\n`);
}
