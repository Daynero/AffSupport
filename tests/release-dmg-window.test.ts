import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * The window a Soty disk image opens with is recorded, not asked of Finder.
 *
 * Finder keeps a window -- where the icons sit, how large they are, the picture
 * behind them -- in the volume's `.DS_Store`, and the one way to have it written
 * is an AppleEvent to Finder with the image mounted. A rehearsal of the Mac step
 * on a loaded machine: Finder answered after two minutes, or not at all, in the
 * part of a release nobody watches. What Finder writes does not depend on the
 * app inside, so it is kept in the repository, one recording for each volume
 * name, and `package-dmg.sh` copies it in without asking Finder for anything.
 *
 * That the recording opens as the window Finder lays out is proven on a Mac, by
 * `scripts/dmg-window.sh` (it asks Finder about both). What can be held here,
 * on any machine, is that the recordings are the ones made from the layout as
 * it stands -- a layout edited without recording it again fails here rather
 * than shipping an image whose window is the old one -- and that the scripts
 * keep to the one source.
 */
const WINDOW = 'packaging/macos/dmg-window';
const VOLUMES = ['Soty', 'Soty-x64'] as const;
const bytes = (file: string) => readFile(resolve(file));
const text = (file: string) => readFile(resolve(file), 'utf8');

/** A big-endian count, as `.DS_Store` writes every length. */
const count = (value: number) => {
  const buffer = Buffer.alloc(4);
  buffer.writeUInt32BE(value);
  return buffer;
};
/** A name as `.DS_Store` keys a record: its length in UTF-16 units, then the units. */
const key = (name: string) =>
  Buffer.concat([count(name.length), Buffer.from(name, 'utf16le').swap16()]);

describe('the disk image opens with a recorded window', () => {
  it('holds, for each volume name, a recording made from the layout as it stands', async () => {
    const layout = await bytes(`${WINDOW}/window.applescript`);
    expect((await text(`${WINDOW}/recipe.sha256`)).trim()).toBe(
      createHash('sha256').update(layout).digest('hex')
    );
    // Where the layout puts the two things a user drags between.
    const places = [
      ...layout
        .toString('utf8')
        .matchAll(/set position of item "([^"]+)" of container window to \{(\d+), (\d+)\}/gu)
    ].map(([, name, x, y]) => ({ name: name!, x: Number(x), y: Number(y) }));
    expect(places.map(place => place.name).sort()).toEqual(['Applications', 'Soty.app']);

    for (const volume of VOLUMES) {
      const recording = await bytes(`${WINDOW}/${volume}.dsstore`);
      // A `.DS_Store`, by the header of the allocator it is laid out in.
      expect([...recording.subarray(0, 8)]).toEqual([0, 0, 0, 1, 0x42, 0x75, 0x64, 0x31]);
      // The icons stand where the layout says, under the names the image gives them.
      for (const { name, x, y } of places) {
        const record = Buffer.concat([
          key(name),
          Buffer.from('Ilocblob'),
          count(16),
          count(x),
          count(y)
        ]);
        expect(`${volume}: ${name} at ${x},${y}: ${recording.includes(record)}`).toBe(
          `${volume}: ${name} at ${x},${y}: true`
        );
      }
      // The picture is found by the volume's name and its path there, so the
      // recording belongs to this volume and to no other.
      expect(recording.includes('/.background/background.png')).toBe(true);
      expect(recording.includes(`file:///Volumes/${volume}/`)).toBe(true);
      // Finder notes where the image file lay, and this goes into every download:
      // the recording is one `dmg-window.sh record` made at its own impersonal
      // path, not a .DS_Store lifted from an image somebody built at home.
      expect(recording.includes(`private/tmp/soty-dmg-window/${volume}/finder-rw.dmg`)).toBe(true);
      expect(recording.includes('/Users/')).toBe(false);
      expect(recording.includes(Buffer.from('/Users/', 'utf16le'))).toBe(false);
      expect(recording.includes(Buffer.from('/Users/', 'utf16le').swap16())).toBe(false);
    }
  });

  it('is copied into the image, which is then made without Finder', async () => {
    const imaging = await text('scripts/package-dmg.sh');
    const at = (part: string, from = 0) => {
      const index = imaging.indexOf(part, from);
      expect(`${part}: ${index >= 0}`).toBe(`${part}: true`);
      return index;
    };
    // Which recording, and whether it may be used, is the recorder's to say.
    const asked = at('if recording=$(zsh scripts/dmg-window.sh recording "$volume_name"); then');
    // With it: one image made from the folder, compressed as it is written.
    const withRecording = at(
      'if (( recorded )); then\n  phase "imaging with the recorded window"',
      asked
    );
    const copied = at('cp "$recording" "$stage/.DS_Store"', withRecording);
    const made = at('-format UDZO -imagekey zlib-level=9 "$dmg"', copied);
    const withFinder = at('\nelse\n', made);
    // Everything that attaches an image, asks Finder or waits for it is the other way.
    for (const part of ['hdiutil attach', 'lay_out', 'osascript', 'hdiutil convert'])
      expect(at(part)).toBeGreaterThan(withFinder);
    // A mounted Soty disk is in the way of Finder only.
    expect(imaging).toContain('if (( ! recorded )) && [[ -e "/Volumes/$volume_name" ]]; then');
    // Both ways end in the same place: signed, notarized, and hashed last.
    expect(at('\nfi\nrm -rf "$stage"; rm -f "$rw"\n', withFinder)).toBeLessThan(
      at('codesign --force')
    );
  });

  it('is used only when it was made from the layout as it stands', async () => {
    const recorder = await text('scripts/dmg-window.sh');
    const answered = recorder.indexOf('print -r -- "$here/$volume.dsstore"\n  exit 0');
    expect(answered).toBeGreaterThanOrEqual(0);
    // Three reasons not to: asked for Finder, never recorded, recorded from another layout.
    for (const reason of [
      'if [[ "${SOTY_DMG_WINDOW:-}" == finder ]]; then',
      'if [[ ! -f "$here/$volume.dsstore" || ! -f "$here/recipe.sha256" ]]; then',
      'if [[ "$(<"$here/recipe.sha256")" != "$recipe" ]]; then'
    ]) {
      const refused = recorder.indexOf(reason);
      expect(`${reason}: ${refused >= 0 && refused < answered}`).toBe(`${reason}: true`);
    }
    // The digest it compares is of the layout as it is now.
    expect(recorder).toContain(
      'recipe=$(shasum -a 256 < "$here/window.applescript" | cut -d\' \' -f1)'
    );
  });

  it('has one source for the layout: the script the recordings are made from', async () => {
    const imaging = await text('scripts/package-dmg.sh');
    const recorder = await text('scripts/dmg-window.sh');
    // Neither script says where an icon goes; both run the one that does.
    for (const script of [imaging, recorder]) {
      expect(script).not.toMatch(/set (?:position|bounds|icon size) of/u);
    }
    expect(imaging).toContain(
      'lay_out() { osascript "$window/window.applescript" "$volume_name"; }'
    );
    expect(recorder).toContain('osascript "$here/window.applescript" "$volume"');
    // A recording replaces the old one only after Finder said the same of the
    // image it laid out and of the image the recording was copied into.
    const refused = recorder.indexOf('(( ! differ )) || exit 1');
    expect(refused).toBeGreaterThanOrEqual(0);
    expect(
      recorder.indexOf('mv "$here/$volume.dsstore.partial" "$here/$volume.dsstore"')
    ).toBeGreaterThan(refused);
    // And its scratch images lie where the path names nobody.
    expect(recorder).toContain('work=/private/tmp/soty-dmg-window\n');
  });
});
