import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { BETA_PROFILE, PRODUCTION_PROFILE } from '../packages/shared/src/environment';
import { PREVIEW_SITE_ORIGIN, PRODUCTION_SITE_ORIGIN } from '../packages/shared/src/release';

/**
 * Every page that may call `space-storage` must also be let through by the bucket and the files
 * host, or an R2 space works halfway: the upload is admitted and its parts signed (the Edge
 * Functions allow the origin), then the browser's PUT to R2 is refused by CORS and the person
 * waits a minute for «Сховище Soty зараз не відповідає».
 *
 * That is what happened on 2026-12-07 (prod 1.8.1, Windows): the Soty window — the web the
 * installed agent serves on `http://127.0.0.1:43120` — admitted the same video four times and
 * never completed it; R2 answered the window's preflight 403 and the site's 204.
 */

const root = path.resolve(__dirname, '..');
const read = (file: string) => readFileSync(path.join(root, file), 'utf8');

const loopback = (port: number) => [`http://127.0.0.1:${port}`, `http://localhost:${port}`];
const agentWindow = loopback(PRODUCTION_PROFILE.agentPort);
const betaAgentWindow = loopback(BETA_PROFILE.agentPort);

interface CorsRule {
  allowed: { origins: string[]; methods: string[]; headers: string[] };
  exposeHeaders: string[];
}

function bucketRules(): CorsRule[] {
  return (JSON.parse(read('config/space-storage/r2-cors.json')) as { rules: CorsRule[] }).rules;
}

/** What one rule of the bucket lets an origin do with a part. */
function bucketLetsUpload(origin: string): boolean {
  return bucketRules().some(
    rule =>
      rule.allowed.origins.includes(origin) &&
      rule.allowed.methods.includes('PUT') &&
      rule.allowed.headers.map(header => header.toLowerCase()).includes('content-md5') &&
      rule.exposeHeaders.includes('ETag')
  );
}

/** `SPACE_ALLOWED_ORIGINS` of the production Worker (top level) or of `[env.beta.vars]`. */
function workerOrigins(section: 'production' | 'beta'): string[] {
  const toml = read('apps/catalog-image-delivery/wrangler.toml');
  const betaStart = toml.indexOf('[env.beta.vars]');
  expect(betaStart).toBeGreaterThan(0);
  const scope = section === 'beta' ? toml.slice(betaStart) : toml.slice(0, toml.indexOf('[env.'));
  const match = /^SPACE_ALLOWED_ORIGINS = "([^"]*)"/mu.exec(scope);
  expect(match).not.toBeNull();
  return match![1]!.split(',').map(value => value.trim());
}

/** The local origins the Edge Functions answer with CORS (`_shared/cors.ts`, read as text). */
function functionLocalOrigins(): string[] {
  const source = read('supabase/functions/_shared/cors.ts');
  const block = /const LOCAL_ORIGINS = new Set\(\[([\s\S]*?)\]\)/u.exec(source);
  expect(block).not.toBeNull();
  return [...block![1]!.matchAll(/'([^']+)'/gu)].map(match => match[1]!);
}

describe('R2 space CORS covers every page that calls space-storage', () => {
  it('lets the Soty window upload parts to the bucket, as the site can', () => {
    for (const origin of [PRODUCTION_SITE_ORIGIN, PREVIEW_SITE_ORIGIN, ...agentWindow])
      expect(bucketLetsUpload(origin), origin).toBe(true);
    for (const origin of betaAgentWindow) expect(bucketLetsUpload(origin), origin).toBe(true);
  });

  it('lets every agent origin the Edge Functions allow through the bucket too', () => {
    const agentPorts = new Set([PRODUCTION_PROFILE.agentPort, BETA_PROFILE.agentPort].map(String));
    const agentOrigins = functionLocalOrigins().filter(origin =>
      agentPorts.has(new URL(origin).port)
    );
    expect(agentOrigins).toEqual(expect.arrayContaining([...agentWindow, ...betaAgentWindow]));
    for (const origin of agentOrigins) expect(bucketLetsUpload(origin), origin).toBe(true);
  });

  it('lets the Soty window read from the files host in each environment', () => {
    expect(workerOrigins('production')).toEqual(
      expect.arrayContaining([PRODUCTION_SITE_ORIGIN, PREVIEW_SITE_ORIGIN, ...agentWindow])
    );
    expect(workerOrigins('beta')).toEqual(expect.arrayContaining(betaAgentWindow));
  });

  it('never opens the bucket or the files host to any origin', () => {
    for (const rule of bucketRules()) expect(rule.allowed.origins).not.toContain('*');
    for (const origin of [...workerOrigins('production'), ...workerOrigins('beta')])
      expect(new URL(origin).origin).toBe(origin);
  });
});
