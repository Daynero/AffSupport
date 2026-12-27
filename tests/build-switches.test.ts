import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  BUILD_SWITCHES,
  buildSwitchDefines,
  releaseSwitchEnvironment,
  type BuildSwitch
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

/** A file's code without its comments. */
const code = (file: string) => read(file).replace(/\/\*[\s\S]*?\*\/|(?<!:)\/\/.*$/gmu, '');

/** How many times each file's code matches: one more place in a known file is news too. */
const placesOf = (pattern: RegExp) =>
  Object.fromEntries(
    sources
      .map(file => [
        file.replace('apps/web/src/', ''),
        [...code(file).matchAll(new RegExp(pattern, 'gu'))].length
      ])
      .filter(([, count]) => count)
  );

describe('the switches of a build', () => {
  it('differ between the beta and the release only where it is said why', () => {
    const switches: [string, BuildSwitch][] = Object.entries(BUILD_SWITCHES);
    const differing = switches
      .filter(([, value]) => value.release !== value.beta)
      .map(([name]) => name);
    expect(differing).toEqual([]);
    for (const [name, value] of switches)
      expect(Boolean(value.hidden), name).toBe(differing.includes(name));
  });

  it('reach the code as literals, and only the beta mode gets the beta’s', () => {
    const release = buildSwitchDefines('production');
    expect(release['import.meta.env.VITE_SIDE_PANEL']).toBe('true');
    expect(release['import.meta.env.VITE_LANDING_EDITOR']).toBe('"on"');
    expect(release['import.meta.env.VITE_WHATS_NEW']).toBe('"on"');
    expect(release['import.meta.env.VITE_UPDATE_BUTTON']).toBe('"on"');
    expect(release['import.meta.env.VITE_PUBLIC_FILE_LINKS']).toBe('"on"');
    const beta = buildSwitchDefines('beta');
    for (const [name, value] of Object.entries(BUILD_SWITCHES))
      expect(beta[`import.meta.env.${name}`], name).toBe(JSON.stringify(value.beta));
    expect(buildSwitchDefines('development')).toEqual(release);
    expect(releaseSwitchEnvironment().VITE_SIDE_PANEL).toBe('true');
  });

  it('are written into the build by its config and into no environment file', () => {
    expect(read('apps/web/vite.config.ts')).toContain('...buildSwitchDefines(mode)');
    for (const file of ['apps/web/.env.production', 'config/production.env', '.env.beta.example'])
      for (const name of Object.keys(BUILD_SWITCHES))
        expect(read(file), `${name} in ${file}`).not.toMatch(new RegExp(`^\\s*${name}=`, 'mu'));
  });

  it('are the only values its config writes by the mode', () => {
    const config = code('apps/web/vite.config.ts');
    // Twice each: the site, and the page of the widget that is built beside it.
    expect(config.match(/import\.meta\.env\.\w+/gu)).toEqual([
      'import.meta.env.VITE_WEB_REVISION',
      'import.meta.env.VITE_WEB_REVISION'
    ]);
    expect(config.match(/\.\.\.buildSwitchDefines\(mode\)/gu)).toHaveLength(2);
    expect(config.match(/\bdefine\b/gu)).toHaveLength(2);
    // The addresses the beta is served from, and its proxy to the local functions.
    expect(config.match(/\bmode [!=]==? /gu)).toHaveLength(2);
  });

  it('stand beside no other variable that could hide a thing', () => {
    const names = new Set(sources.flatMap(file => code(file).match(/\bVITE_\w+/gu) ?? []));
    expect([...names].filter(name => !(name in BUILD_SWITCHES)).sort()).toEqual([
      'VITE_ADMIN_EMAIL',
      'VITE_AGENT_URL',
      'VITE_ANALYTICS_ENABLED',
      'VITE_APP_ENVIRONMENT', // who asks it is listed below
      'VITE_GOOGLE_PICKER_API_KEY',
      'VITE_GOOGLE_PROJECT_NUMBER',
      'VITE_LEGAL_CONTACT_EMAIL',
      'VITE_LOCAL_DEV_AUTH', // the dev build's sign-in
      'VITE_MOCK_DATA', // the dev server without a backend
      'VITE_NEXT_BUILD_LABEL', // the words of the badge on next
      'VITE_PADDLE_CLIENT_TOKEN', // no token, no payment window; payments are closed
      'VITE_PRODUCT_OPERATOR',
      'VITE_SITE_URL',
      'VITE_SUPABASE_PUBLISHABLE_KEY',
      'VITE_SUPABASE_URL',
      'VITE_TEAM_DIRECT_ADD_MODE', // adding a member without a letter, for a test
      'VITE_TEAM_SELECTION_MODE', // choosing a folder of Google Drive, which is frozen
      'VITE_WEB_BUILD_ID',
      'VITE_WEB_REVISION'
    ]);
  });
});

describe('what else is not the same for people', () => {
  it('code that asks whether this is the beta is known by name', () => {
    expect(
      placesOf(
        /VITE_APP_ENVIRONMENT|builtForEnvironment\(|(?:environment|MODE|mode) [!=]== '(?:beta|production)'/u
      )
    ).toEqual({
      'analytics/acceptance-capture.ts': 1, // records the acceptance runs of the beta
      'analytics/service.ts': 1, // the beta sends no analytics
      'api/space-storage.ts': 3, // a local address of the storage is allowed
      'api/team-finance.ts': 1, // a local address of the export is allowed
      'auth/AuthContext.tsx': 1, // sign-in by a link and not by Google
      'auth/AuthScreens.tsx': 1, // the same, its screen
      'components/EnvironmentBadge.tsx': 1, // the word «Beta» on the page
      'lib/config.ts': 5, // the addresses of the environment, and the question itself
      'lib/navigation.ts': 1, // a handle for the tests that drive a browser
      'release-manifest.ts': 1, // the beta offers no app to download
      'team/members/InvitationPanel.tsx': 1 // the beta sends no letters, only a link
    });
  });

  it('code that only a dev server runs is known by name', () => {
    expect(placesOf(/\benv\.(?:DEV|PROD)\b/u)).toEqual({
      'Root.tsx': 5, // the pages of samples: the inventory and four prototypes
      'analytics/acceptance-capture.ts': 2, // the acceptance runs
      'analytics/service.ts': 3, // the same
      'api/team-finance.ts': 1, // a local address of the export
      'auth/AuthContext.tsx': 1, // the admin of the made-up data
      'lib/config.ts': 1, // a release must not name a local address
      'lib/navigation.ts': 1, // a handle for the tests that drive a browser
      'lib/supabase.ts': 2 // the made-up data
    });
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
      'DRIVE_SYNC_ENABLED', // spaces on Google Drive are frozen since 12.12.2026
      'END_VIDEO_SINCE', // the version of the app that has it, set with the release
      'KNOWLEDGE_TARIFF_ENABLED', // the atlas's article about the plan, while payments are closed
      'PILOT_OPEN', // «Заливи» on the home page, while the pilot is by invitation
      'RELEASE' // the version «What's new» speaks of, set with the release
    ]);
  });
});
