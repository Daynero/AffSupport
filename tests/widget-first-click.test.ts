import { execFileSync } from 'node:child_process';
import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { describeRequiring, requirePlatform } from './support/requires.js';
import { removeTemporaryDirectory } from './support/temp-dir.js';

let root: string;
beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'soty-first-click-'));
});
afterEach(() => removeTemporaryDirectory(root));

describeRequiring(requirePlatform('darwin'), 'the widget panel shown by a Finder action', () => {
  it('gives the page the very first click, though the panel has no keyboard', () => {
    const binary = path.join(root, 'click');
    execFileSync('nice', [
      ...['-n', '15', 'swiftc', '-j', '1'],
      'packaging/MenuBar/WidgetPanel.swift',
      // The panel is told its language, and the language is a type of this file.
      'packaging/MenuBar/Words.swift',
      'packaging/MenuBar/Tests/WidgetFirstClick/main.swift',
      ...['-o', binary]
    ]);
    expect(execFileSync(binary, { encoding: 'utf8', timeout: 60_000 }).trim()).toBe('ok');
  }, 240_000);
});
