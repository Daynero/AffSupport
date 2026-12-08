/**
 * The input media of the qualification's workload scenarios.
 *
 * Generated, never downloaded: a qualification must not depend on a file that
 * lives on one Mac. Made with the ffmpeg bundled in the fixture build under
 * test, so a hosted Mac needs nothing installed. Each file exists to keep one
 * kind of work running across the consent: a minute of 1080p to encode, a
 * 120 MB transfer, forty large images for a landing, a short clip that must be
 * refused while the update drains.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const SPEECH =
  'Це перевірка оновлення застосунку. Soty розшифровує цей запис, поки користувач погоджується на оновлення. ' +
  'Оновлення має дочекатися завершення роботи і лише потім замінити програму. ';

/**
 * @param {string} directory where the media goes
 * @param {string} ffmpeg an ffmpeg with libx264 and aac
 * @param {{speech?: boolean}} [options] speech needs the system's voice; only transcription uses it
 * @returns {string[]} files made by this call
 */
export function makeMedia(directory, ffmpeg, { speech = true } = {}) {
  mkdirSync(directory, { recursive: true });
  const made = [];
  const run = (...args) =>
    execFileSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', ...args], {
      cwd: directory,
      stdio: ['ignore', 'ignore', 'inherit'],
      timeout: 20 * 60_000
    });
  const make = (name, work) => {
    if (existsSync(path.join(directory, name))) return;
    work();
    made.push(name);
  };
  make('compress-input.mp4', () =>
    run(
      ...['-f', 'lavfi', '-i', 'testsrc2=size=1920x1080:rate=30'],
      ...['-f', 'lavfi', '-i', 'sine=frequency=330', '-t', '60'],
      ...['-c:v', 'libx264', '-preset', 'ultrafast', '-b:v', '8M', '-c:a', 'aac', '-shortest'],
      'compress-input.mp4'
    )
  );
  make('late-input.mp4', () =>
    run(
      ...['-f', 'lavfi', '-i', 'testsrc=size=640x360:rate=24', '-t', '4'],
      ...['-c:v', 'libx264', '-preset', 'ultrafast'],
      'late-input.mp4'
    )
  );
  make('transfer-input.mp4', () =>
    run(
      ...['-f', 'lavfi', '-i', 'testsrc2=size=1920x1080:rate=30', '-t', '60'],
      ...[
        '-c:v',
        'libx264',
        '-preset',
        'ultrafast',
        '-b:v',
        '16M',
        '-maxrate',
        '16M',
        '-bufsize',
        '32M'
      ],
      'transfer-input.mp4'
    )
  );
  make('landing-input.zip', () => {
    const landing = path.join(directory, 'landing');
    rmSync(landing, { recursive: true, force: true });
    mkdirSync(path.join(landing, 'img'), { recursive: true });
    const images = [];
    for (let index = 1; index <= 40; index++) {
      run(
        ...['-f', 'lavfi', '-i', `cellauto=s=2400x1600:rule=${index + 20},format=rgb24`],
        ...['-frames:v', '1', `landing/img/photo-${index}.png`]
      );
      images.push(`<img src="img/photo-${index}.png" alt="${index}">`);
    }
    writeFileSync(
      path.join(landing, 'index.html'),
      `<!doctype html><html><head><meta charset="utf-8"><title>Q</title></head><body>\n${images.join('\n')}\n</body></html>\n`
    );
    execFileSync('/usr/bin/zip', ['-qr', '../landing-input.zip', '.'], { cwd: landing });
    rmSync(landing, { recursive: true, force: true });
  });
  make('empty.json', () => writeFileSync(path.join(directory, 'empty.json'), '{}\n'));
  make('foreground-binding.json', () =>
    writeFileSync(
      path.join(directory, 'foreground-binding.json'),
      `${JSON.stringify({
        protocolVersion: 1,
        teamId: '22222222-2222-4222-8222-222222222222',
        sourceMaterialId: '5e0c7a1e-4b0e-4c51-9a77-0d1f9a0c0a11',
        requestKey: 'qualification-waiting-attach-1'
      })}\n`
    )
  );
  if (speech)
    make('speech-input.m4a', () => {
      const text = SPEECH.repeat(6);
      const aiff = path.join(directory, 'speech.aiff');
      try {
        execFileSync('/usr/bin/say', ['-v', 'Lesya', '-o', aiff, text], { stdio: 'ignore' });
      } catch {
        execFileSync('/usr/bin/say', ['-o', aiff, text], { stdio: 'ignore' });
      }
      run('-i', 'speech.aiff', '-c:a', 'aac', '-b:a', '96k', 'speech-input.m4a');
      rmSync(aiff, { force: true });
    });
  return made;
}
