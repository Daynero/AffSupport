import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = join(__dirname, '../apps/web/src/team');

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap(name => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? sources(path) : /\.tsx?$/u.test(name) ? [path] : [];
  });
}

describe('the catalog manager has one way to change content', () => {
  it('has no cell editor anywhere in the web app', () => {
    const offenders = sources(join(root, '..')).filter(path =>
      /CatalogSheetEditor/u.test(readFileSync(path, 'utf8'))
    );
    expect(offenders).toEqual([]);
  });

  it("keeps neither the cell editor's api module nor its dictionary keys", () => {
    const offenders = sources(join(root, '..')).filter(path =>
      /api\/catalog-sheet|catalogSheetEdit/u.test(readFileSync(path, 'utf8'))
    );
    expect(offenders).toEqual([]);
  });
});
