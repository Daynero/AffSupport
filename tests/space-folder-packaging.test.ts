import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { ENVIRONMENT_PROFILES } from '@video-compressor/shared';

/**
 * The folder of a space (packaging/FolderProvider) in the packages of Soty: there when the packager was given the team
 * that signs, and otherwise not a trace of it. What the signing chain does with either package is held by
 * tests/mac-signing-chain.test.ts, and the real extension is packed and signed in space-folder-mac.yml.
 */
const read = async (file: string) => (await readFile(file, 'utf8')).replace(/\r\n/gu, '\n');
const ADD = 'scripts/add-folder-provider.sh';

/** The lines of zsh that `if [[ <condition> ]]; then` guards, without the lines themselves. */
function guarded(source: string, condition: string): string {
  const start = `\nif [[ ${condition} ]]; then\n`;
  expect(source.split(start)).toHaveLength(2);
  return source.split(start)[1]!.split('\nfi\n')[0]!;
}

describe('the folder of a space in a package', () => {
  it('is packed by production only when a team is named, before the payload is checked and signed', async () => {
    const source = await read('scripts/package-mac.sh');
    const added = guarded(source, '-n "${SOTY_FOLDER_TEAM_ID:-}"');
    expect(added).toContain(ADD);
    const rest = source.replace(added, '');
    expect(rest).not.toContain(ADD);
    expect(rest.match(/SOTY_FOLDER/gu)).toHaveLength(1);
    const order = [ADD, 'verify-macos-payload.mjs "$app"', 'sign-mac-app.sh "$app"'];
    const places = order.map(text => source.indexOf(text));
    expect(places).toEqual([...places].sort((a, b) => a - b));
    expect(places[0]).toBeGreaterThan(0);
  });

  it('is packed by beta only when it is asked for, and never by dev', async () => {
    const beta = await read('scripts/package-beta-mac.sh');
    const added = guarded(beta, '"$space_folder" == true');
    expect(added).toContain(ADD);
    expect(beta.replace(added, '')).not.toContain(ADD);
    expect(beta).toContain('\nspace_folder=false\nif (( ${argv[(I)--space-folder]} )); then\n');
    // The flag is taken out before the arguments are read as a target.
    expect(beta.indexOf('argv=("${(@)argv:#--space-folder}")')).toBeLessThan(
      beta.indexOf('macos-target.mjs arch beta "$@"')
    );
    expect(await read('scripts/package-dev-mac.sh')).not.toMatch(/folder-provider|SOTY_FOLDER/u);
  });

  it('counts a smaller gigabyte only in a trial of the beta', async () => {
    const key = 'SotyFolderGigabyte';
    expect(await read('scripts/package-beta-mac.sh')).toContain(
      'if [[ -n "${SOTY_FOLDER_TRIAL_GIGABYTE:-}" ]]; then'
    );
    for (const file of [
      'scripts/package-mac.sh',
      'scripts/add-folder-provider.sh',
      'packaging/Info.plist'
    ])
      expect(await read(file)).not.toContain(key);
    expect(await read('scripts/verify-folder-provider.sh')).toMatch(
      new RegExp(`${key}\\)" \\|\\| "\\$bundle_id" == .*beta bundle-id`)
    );
  });
  it('leaves nothing in the files that every package has', async () => {
    expect(await read('packaging/Info.plist')).not.toMatch(/SotyFolder|sotycatalog/u);
    expect(await read('packaging/macos/entitlements/launcher.plist')).not.toContain('<key>');
  });

  // Another name is another folder for the system, and what was not sent yet lies in the old one.
  it('has names that never change', async () => {
    const source = await read(ADD);
    expect(source).toContain('\ngroup="$team.$bundle_id"\n');
    expect(source).toContain('"$bundle_id.folder-provider"');
    expect(ENVIRONMENT_PROFILES.map(({ bundleId }) => bundleId).sort()).toEqual([
      'com.wishly.beta',
      'com.wishly.dev',
      'local.video.compressor.test'
    ]);
    const record = await read('packaging/FolderProvider/App/FolderCupboard.swift');
    expect(record).toContain(
      'static func domain(team: String, person: String) -> String { "\\(team)-\\(person)" }'
    );
  });

  it('is checked in every package that is verified, and the release machine asks for the same one', async () => {
    for (const verifier of ['verify-package.sh', 'verify-dmg.sh', 'verify-beta-package.sh'])
      expect(await read(`scripts/${verifier}`)).toContain('zsh scripts/verify-folder-provider.sh');
    const finish = await read('scripts/finish-mac-package.sh');
    expect(finish.indexOf('FINISH_FOLDER_MISMATCH')).toBeGreaterThan(0);
    expect(finish.indexOf('FINISH_FOLDER_MISMATCH')).toBeLessThan(
      finish.indexOf('zsh scripts/sign-mac-app.sh "$app"')
    );
  });

  it('asks the system for its own lists from an empty page', async () => {
    const source = await read('packaging/FolderProvider/App/Mac/FolderSystem.swift');
    // NSFileProviderManager.h asks for an empty page. The pages sorted by name and by date are for an extension.
    expect(source).toContain('startingAt: NSFileProviderPage(Data())');
    expect(source).not.toContain('initialPageSorted');
  });

  it('names no team: this repository is public', async () => {
    for (const file of [
      ADD,
      'scripts/verify-folder-provider.sh',
      'scripts/package-mac.sh',
      'scripts/package-beta-mac.sh',
      'scripts/finish-mac-package.sh',
      '.github/workflows/release-macos.yml',
      'packaging/FolderProvider/Extension/Info.plist'
    ])
      expect(await read(file), file).not.toMatch(
        /\b(?=[A-Z0-9]*\d)(?=[A-Z0-9]*[A-Z])[A-Z0-9]{10}\b/u
      );
  });
});
