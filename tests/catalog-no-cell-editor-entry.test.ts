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
  it('keeps the cell editor out of the manager and the catalog menu', () => {
    const offenders = [
      ...sources(join(root, 'catalog-updater')),
      ...sources(join(root, 'product-catalog'))
    ]
      .filter(path => !path.endsWith('CatalogSheetEditor.tsx'))
      .filter(path => /CatalogSheetEditor/u.test(readFileSync(path, 'utf8')));
    expect(offenders).toEqual([]);
  });
});
