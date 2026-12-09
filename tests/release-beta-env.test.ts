import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  BETA_BUILD_SETTINGS,
  betaBuildSettings,
  betaEnvFile,
  betaEnvTag,
  betaRecord,
  betaSettingsDigest
} from '../scripts/release-beta-env.mjs';
import { betaPublicConfigDigest } from '../scripts/lib/release/platform-evidence.mjs';
import { removeTemporaryDirectory } from './support/temp-dir.js';

/**
 * A hosted beta build is given six public settings of the release machine's
 * `.env.beta` through a draft release, and nothing else of that file.
 */
const jwt = (role: string) =>
  [
    Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url'),
    Buffer.from(JSON.stringify({ iss: 'supabase-demo', role })).toString('base64url'),
    'c2lnbmF0dXJlLW9mLWEtZml4dHVyZQ'
  ].join('.');
const entitlementKey = `MCowBQYDK2VwAyEA${'A'.repeat(108)}`;
const fullEnv = [
  '# Beta staging environment profile',
  'VITE_APP_ENVIRONMENT=beta',
  'SOTY_ENVIRONMENT=beta',
  'VITE_SUPABASE_URL=http://127.0.0.1:54321',
  `VITE_SUPABASE_PUBLISHABLE_KEY=${jwt('anon')}`,
  'VITE_SITE_URL=http://127.0.0.1:43141',
  'AGENT_PORT=43141',
  `AGENT_ENTITLEMENT_PUBLIC_KEY=${entitlementKey}`,
  'VITE_LOCAL_DEV_AUTH=false',
  'VITE_TEAM_DIRECT_ADD_MODE=enabled',
  `VITE_GOOGLE_PICKER_API_KEY=AIza${'b'.repeat(35)}`,
  'VITE_GOOGLE_PROJECT_NUMBER=123456789012',
  // Never to leave the machine, whatever it holds.
  'RESEND_API_KEY=re_secret_delivery_key',
  'INVITE_EMAIL_FROM=beta@example.invalid',
  'SOTY_CATALOG_VIDEO_VARIANTS=on',
  ''
].join('\n');

describe('the beta settings a hosted beta build is given', () => {
  it('takes exactly the six public names, and nothing else of the file', () => {
    const settings = betaBuildSettings(fullEnv);
    expect(Object.keys(settings)).toEqual(Object.keys(BETA_BUILD_SETTINGS));
    expect(Object.keys(settings)).toEqual([
      'VITE_SUPABASE_URL',
      'VITE_SUPABASE_PUBLISHABLE_KEY',
      'AGENT_ENTITLEMENT_PUBLIC_KEY',
      'VITE_TEAM_DIRECT_ADD_MODE',
      'VITE_GOOGLE_PICKER_API_KEY',
      'VITE_GOOGLE_PROJECT_NUMBER'
    ]);
    const written = betaEnvFile(settings);
    for (const absent of ['RESEND_API_KEY', 're_secret', 'INVITE_EMAIL_FROM', 'AGENT_PORT'])
      expect(`${absent}:${written.includes(absent)}`).toBe(`${absent}:false`);
    expect(JSON.stringify(settings)).not.toContain('re_secret');
  });

  it('refuses a value that is not the public half it claims to be', () => {
    const replaced = (name: string, value: string) =>
      fullEnv.replace(new RegExp(`^${name}=.*$`, 'mu'), `${name}=${value}`);
    for (const [name, value] of [
      ['VITE_SUPABASE_URL', 'https://abcdefgh.supabase.co'],
      ['VITE_SUPABASE_PUBLISHABLE_KEY', jwt('service_role')],
      ['VITE_SUPABASE_PUBLISHABLE_KEY', ''],
      ['AGENT_ENTITLEMENT_PUBLIC_KEY', 'a private key, pasted here'],
      ['AGENT_ENTITLEMENT_PUBLIC_KEY', ''],
      ['VITE_GOOGLE_PROJECT_NUMBER', 'project-name'],
      ['VITE_TEAM_DIRECT_ADD_MODE', 'on; rm -rf /']
    ])
      expect(() => betaBuildSettings(replaced(name, value))).toThrow(`BETA_SETTING_INVALID`);
    // A value is one line: nothing can be smuggled in after it.
    expect(() =>
      betaEnvFile({
        ...betaBuildSettings(fullEnv),
        VITE_TEAM_DIRECT_ADD_MODE: 'enabled\nRESEND_API_KEY=x'
      })
    ).toThrow('BETA_SETTING_INVALID');
  });

  it('writes a file that binds the package exactly as the release machine’s does', async () => {
    const machine = await mkdtemp(join(tmpdir(), 'beta-env-machine-'));
    const hosted = await mkdtemp(join(tmpdir(), 'beta-env-hosted-'));
    try {
      await writeFile(join(machine, '.env.beta'), fullEnv);
      const settings = betaBuildSettings(fullEnv);
      await writeFile(join(hosted, '.env.beta'), betaEnvFile(settings));
      const expected = await betaPublicConfigDigest(machine);
      expect(await betaPublicConfigDigest(hosted)).toBe(expected);
      expect(betaSettingsDigest(settings)).toBe(expected);
    } finally {
      await removeTemporaryDirectory(machine);
      await removeTemporaryDirectory(hosted);
    }
  });

  it('names one draft per run', () => {
    expect(betaEnvTag('0037AFA1-0980-44AF-95E6-A2F1E3F4BAB1')).toBe(
      'release-beta-env-0037afa1-0980-44af-95e6-a2f1e3f4bab1'
    );
    for (const run of ['', '../x', 'a b', 'x'.repeat(80)])
      expect(() => betaEnvTag(run)).toThrow('BETA_ENV_RUN_INVALID');
  });

  it('records what was built, bound to the source', async () => {
    const root = await mkdtemp(join(tmpdir(), 'beta-record-'));
    try {
      const sha = 'b'.repeat(40);
      const archive = 'Soty-Beta-1.8.2-beta.bbbbbbbb.20261209-macOS-arm64.zip';
      await mkdir(join(root, 'Soty Beta.app/Contents/Resources'), { recursive: true });
      await writeFile(
        join(root, 'Soty Beta.app/Contents/Resources/release.json'),
        JSON.stringify({ sourceRevision: sha, channel: 'beta', version: '1.8.2-beta.x' })
      );
      await writeFile(join(root, archive), 'zip');
      await writeFile(join(root, `${archive}.sha256`), `${'c'.repeat(64)}  ${archive}\n`);
      expect(
        betaRecord({ arch: 'arm64', sourceSha: sha, root, publicConfigDigest: 'd'.repeat(64) })
      ).toEqual({
        schemaVersion: 1,
        target: 'macos-arm64',
        sourceSha: sha,
        publicConfigDigest: 'd'.repeat(64),
        archive: { name: archive, sha256: 'c'.repeat(64) },
        version: '1.8.2-beta.x'
      });
      expect(() =>
        betaRecord({ arch: 'arm64', sourceSha: 'e'.repeat(40), root, publicConfigDigest: '' })
      ).toThrow('BETA_RECORD_SOURCE_MISMATCH');
      expect(() =>
        betaRecord({ arch: 'x64', sourceSha: sha, root, publicConfigDigest: '' })
      ).toThrow('BETA_RECORD_ARCHIVE_MISSING');
    } finally {
      await removeTemporaryDirectory(root);
    }
  });
});
