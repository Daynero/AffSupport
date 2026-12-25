import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/*
 * The Studio is what every tool stands on (087): the projects, the media, the montage, the
 * preview, the timeline, the export. A tool is built from it and never the other way round, or
 * the second tool would have to carry the first one with it.
 */

const SOURCE = path.join(import.meta.dirname, '../apps/web/src');
/** The list of the tools is the one place that names them, each loaded when it is opened. */
const REGISTRY = 'studio/tools.ts';

function modules(folder: string): string[] {
  return readdirSync(path.join(SOURCE, folder), { withFileTypes: true }).flatMap(entry => {
    const name = `${folder}/${entry.name}`;
    if (entry.isDirectory()) return modules(name);
    return /\.tsx?$/u.test(entry.name) ? [name] : [];
  });
}

/** Every module a file takes in, by its path from the web's source folder. */
function importsOf(file: string): string[] {
  const text = readFileSync(path.join(SOURCE, file), 'utf8');
  return [...text.matchAll(/(?:from|import\(|import)\s*'(\.[^']+)'/gu)].map(match =>
    path.posix.normalize(path.posix.join(path.posix.dirname(file), match[1]!))
  );
}

describe('the layers of the Studio', () => {
  it('has tools that stand on the Studio, and a Studio that knows no tool', () => {
    const wrong = modules('studio')
      .filter(file => file !== REGISTRY)
      .flatMap(file =>
        importsOf(file)
          .filter(target => target.startsWith('inserts/'))
          .map(target => `${file} → ${target}`)
      );
    expect(wrong, 'move what the Studio needs into studio/').toEqual([]);
  });

  it('keeps the montage’s arithmetic free of React', () => {
    const pure = ['studio/montage/document.ts', 'studio/montage/placements.ts', 'studio/time.ts'];
    for (const file of pure)
      expect(readFileSync(path.join(SOURCE, file), 'utf8')).not.toContain("from 'react'");
  });
});
