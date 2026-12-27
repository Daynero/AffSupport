import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  BUILD_SWITCHES,
  buildSwitchDefines,
  releaseSwitchEnvironment
} from '../apps/web/build-switches';

/**
 * What the beta shows and people do not get. 1.8.6 reached next with windows where the beta had the
 * side panel, because one line of the build's config said «beta» and nothing named it. Here every
 * such difference is written down: a new one fails until it is added with its reason.
 */

const root = path.resolve(import.meta.dirname, '..');
const read = (file: string) => readFileSync(path.join(root, file), 'utf8');
const sources = execFileSync('git', ['ls-files', '-co', '--exclude-standard', 'apps/web/src'], {
  cwd: root,
  encoding: 'utf8'
})
  .split('\n')
  .filter(file => /\.tsx?$/u.test(file) && !file.endsWith('.d.ts'));

/** The files whose code (comments aside) matches. */
const filesWith = (pattern: RegExp) =>
  sources
    .filter(file => pattern.test(read(file).replace(/\/\*[\s\S]*?\*\/|(?<!:)\/\/.*$/gmu, '')))
    .sort();

describe('the switches of a build', () => {
  it('differ between the beta and the release only where it is said why', () => {
    const differing = Object.entries(BUILD_SWITCHES)
      .filter(([, value]) => value.release !== value.beta)
      .map(([name]) => name);
    expect(differing).toEqual(['VITE_PUBLIC_FILE_LINKS']);
    for (const [name, value] of Object.entries(BUILD_SWITCHES))
      expect('hidden' in value && value.hidden.length > 0, name).toBe(differing.includes(name));
  });

  it('reach the code as literals, and only the beta mode gets the beta’s', () => {
    const release = buildSwitchDefines('production');
    expect(release['import.meta.env.VITE_SIDE_PANEL']).toBe('true');
    expect(release['import.meta.env.VITE_LANDING_EDITOR']).toBe('"on"');
    expect(release['import.meta.env.VITE_WHATS_NEW']).toBe('"on"');
    expect(release['import.meta.env.VITE_UPDATE_BUTTON']).toBe('"on"');
    expect(release['import.meta.env.VITE_PUBLIC_FILE_LINKS']).toBe('"off"');
    expect(buildSwitchDefines('beta')['import.meta.env.VITE_PUBLIC_FILE_LINKS']).toBe('"on"');
    expect(buildSwitchDefines('development')).toEqual(release);
    expect(releaseSwitchEnvironment().VITE_SIDE_PANEL).toBe('true');
  });

  it('are written into the build by its config and into no environment file', () => {
    expect(read('apps/web/vite.config.ts')).toContain('...buildSwitchDefines(mode)');
    for (const file of ['apps/web/.env.production', 'config/production.env', '.env.beta.example'])
      for (const name of Object.keys(BUILD_SWITCHES))
        expect(read(file), `${name} in ${file}`).not.toMatch(new RegExp(`^\\s*${name}=`, 'mu'));
  });

  it('are the only on-and-off variables the site reads', () => {
    const names = new Set(
      sources.flatMap(file =>
        [...read(file).matchAll(/import\.meta\.env\.(VITE_\w+) [!=]== 'o(?:n|ff)'/gu)].map(
          match => match[1]!
        )
      )
    );
    expect([...names].filter(name => !(name in BUILD_SWITCHES))).toEqual([]);
  });
});

describe('what else is not the same for people', () => {
  it('code that asks whether this is the beta is known by name', () => {
    expect(
      filesWith(/VITE_APP_ENVIRONMENT|(?:environment|MODE|mode) [!=]== '(?:beta|production)'/u)
    ).toEqual([
      'apps/web/src/analytics/acceptance-capture.ts', // records the acceptance runs of the beta
      'apps/web/src/analytics/service.ts', // the beta sends no analytics
      'apps/web/src/api/space-storage.ts', // a local address of the storage is allowed
      'apps/web/src/api/team-finance.ts', // a local address of the export is allowed
      'apps/web/src/auth/AuthContext.tsx', // sign-in by a link and not by Google
      'apps/web/src/auth/AuthScreens.tsx', // the same, its screen
      'apps/web/src/lib/config.ts', // the addresses of the environment
      'apps/web/src/lib/feature-flags.ts', // explorerInlineSearch: hidden in the release since 070
      'apps/web/src/lib/navigation.ts', // a handle for the tests that drive a browser
      'apps/web/src/release-manifest.ts', // the beta offers no app to download
      'apps/web/src/team/members/InvitationPanel.tsx' // the beta sends no letters, only a link
    ]);
  });

  it('what is closed for everybody, the beta too, is known by name', () => {
    const closed = sources.flatMap(file =>
      [
        ...read(file).matchAll(
          /^(?:export )?const ([A-Z][A-Z0-9_]+)(?:: [a-z| ]+)? = (?:false|null);/gmu
        )
      ].map(match => match[1]!)
    );
    expect(closed.sort()).toEqual([
      'ASSISTANT_UI_ENABLED', // the owner, 23.12.2026: until its video is recorded
      'DRIVE_SYNC_ENABLED', // spaces on Google Drive are frozen since 12.12.2026
      'END_VIDEO_SINCE', // the version of the app that has it, set with the release
      'KNOWLEDGE_UI_ENABLED', // the owner, 23.12.2026: until the videos are recorded
      'PILOT_OPEN', // «Заливи» on the home page, while the pilot is by invitation
      'RELEASE' // the version «What's new» speaks of, set with the release
    ]);
  });
});
