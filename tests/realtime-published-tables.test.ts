import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { expect, it } from 'vitest';

/**
 * A channel is refused whole when one of its tables is not in the publication: the board listened
 * to a table by the name it had before a rename, and heard nothing about the other five either.
 */
const root = path.resolve(import.meta.dirname, '..');

/** The tables the migrations, taken in order, leave in `supabase_realtime`. */
function publishedTables(): Set<string> {
  const folder = path.join(root, 'supabase/migrations');
  const published = new Set<string>();
  const step =
    /alter\s+publication\s+supabase_realtime\s+(add|drop)\s+table\s+([^;]+);|alter\s+table\s+(?:if\s+exists\s+)?(?:only\s+)?public\.(\w+)\s+rename\s+to\s+(\w+)/giu;
  for (const file of readdirSync(folder)
    .filter(name => name.endsWith('.sql'))
    .sort()) {
    const sql = readFileSync(path.join(folder, file), 'utf8').replace(/--[^\n]*/gu, '');
    for (const [, action, tables, from, to] of sql.matchAll(step)) {
      if (from && to) {
        if (published.delete(from)) published.add(to);
        continue;
      }
      for (const [, table] of tables!.matchAll(/public\.(\w+)/gu)) {
        if (action!.toLowerCase() === 'add') published.add(table!);
        else published.delete(table!);
      }
    }
  }
  return published;
}

/** Every table the web listens to, with the file that does. */
function heardTables(): Array<{ file: string; table: string }> {
  const folder = path.join(root, 'apps/web/src');
  return readdirSync(folder, { recursive: true, encoding: 'utf8' })
    .filter(file => /\.tsx?$/u.test(file))
    .flatMap(file => {
      const source = readFileSync(path.join(folder, file), 'utf8');
      if (!source.includes("'postgres_changes'")) return [];
      return [...source.matchAll(/schema:\s*'public',\s*table:\s*'(\w+)'/gu)].map(match => ({
        file,
        table: match[1]!
      }));
    });
}

it('listens only to tables the database publishes', () => {
  const published = publishedTables();
  const heard = heardTables();
  expect(heard.length).toBeGreaterThan(10);
  expect(heard.filter(({ table }) => !published.has(table))).toEqual([]);
});
