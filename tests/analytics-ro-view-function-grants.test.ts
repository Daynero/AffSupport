import { describe, expect, it } from 'vitest';
import { readMigrations } from '../scripts/check-migrations-additive.mjs';

/**
 * The read-only analytics role (`wishly_analytics_ro`) reads views, and every
 * function a view calls is checked against the reader, not the view owner:
 *
 * - the reader needs EXECUTE on each private function the view calls;
 * - a SQL or plpgsql body that is not security definer is parsed when the
 *   reader calls it, so a `private.` name inside it needs USAGE on schema
 *   private, which the role must never get.
 *
 * `count(*)` does not catch either: the planner drops an unused column and its
 * function. This replays the migrations as text and walks every view the role
 * can select from, through nested views and function bodies, down to the first
 * security definer function (whose body runs as its owner).
 *
 * Text replay is approximate on purpose: grants are keyed by function name, not
 * overload, and a view created through dynamic SQL keeps its last literal body.
 * supabase/tests/database/analytics-ro-view-function-grants.test.sql runs the
 * same walk against the real catalog.
 */

const ROLE = 'wishly_analytics_ro';
const FIX = '20261231929000_analytics_ro_view_function_grants.sql';

type Migration = { name: string; sql: string };
type Fn = { securityDefiner: boolean; language: string; body: string; publicExecute: boolean };

/** Lower-cases and blanks out comments, keeping offsets of everything else. */
function strip(sql: string): string {
  return sql
    .toLowerCase()
    .replace(/\/\*[\s\S]*?\*\//gu, match => ' '.repeat(match.length))
    .replace(/--[^\n]*/gu, match => ' '.repeat(match.length));
}

/** Index just past the `;` that ends the statement starting at `from`. */
function statementEnd(text: string, from: number): number {
  let i = from;
  while (i < text.length) {
    const ch = text[i]!;
    if (ch === ';') return i + 1;
    if (ch === "'") {
      i += 1;
      while (i < text.length && !(text[i] === "'" && text[i + 1] !== "'")) {
        i += text[i] === "'" ? 2 : 1;
      }
      i += 1;
      continue;
    }
    const tag = /^\$[a-z0-9_]*\$/u.exec(text.slice(i, i + 64));
    if (tag) {
      const close = text.indexOf(tag[0], i + tag[0].length);
      i = close < 0 ? text.length : close + tag[0].length;
      continue;
    }
    i += 1;
  }
  return text.length;
}

function names(list: string, schema = '(?:public|private)'): string[] {
  return [...list.matchAll(new RegExp(`\\b(${schema}\\.[a-z0-9_]+)`, 'gu'))].map(m => m[1]!);
}

function rolesOf(list: string): string[] {
  return list.split(',').map(role => role.trim().replace(/^"|"$/gu, ''));
}

type Event = { at: number; apply: () => void };

/** Final state of private/public functions, views and the role's grants. */
function replay(migrations: Migration[]) {
  const functions = new Map<string, Fn>();
  const views = new Map<string, string>();
  const viewReaders = new Set<string>();
  const executeGrants = new Set<string>();
  let privateUsage = false;

  for (const { sql } of [...migrations].sort((a, b) => a.name.localeCompare(b.name))) {
    const text = strip(sql);
    const events: Event[] = [];
    const on = (re: RegExp, apply: (m: RegExpMatchArray) => void) => {
      for (const m of text.matchAll(re)) events.push({ at: m.index!, apply: () => apply(m) });
    };

    on(/\bcreate\s+(or\s+replace\s+)?function\s+((?:public|private)\.[a-z0-9_]+)\s*\(/gu, m => {
      const start = m.index!;
      const asTag = /\bas\s+(\$[a-z0-9_]*\$)/u.exec(text.slice(start));
      if (!asTag) return;
      const bodyStart = start + asTag.index + asTag[0].length;
      const bodyEnd = text.indexOf(asTag[1]!, bodyStart);
      if (bodyEnd < 0) return;
      const end = statementEnd(text, bodyEnd + asTag[1]!.length);
      const attributes = text.slice(start, bodyStart) + text.slice(bodyEnd + asTag[1]!.length, end);
      const previous = functions.get(m[2]!);
      functions.set(m[2]!, {
        securityDefiner: /\bsecurity\s+definer\b/u.test(attributes),
        language: /\blanguage\s+([a-z]+)/u.exec(attributes)?.[1] ?? 'sql',
        body: text.slice(bodyStart, bodyEnd),
        // `create or replace` keeps the ACL of the function it replaces. A new
        // one counts as closed: migrations revoke PUBLIC, often in a dynamic
        // loop text cannot follow, so only an explicit grant opens it.
        publicExecute: m[1] && previous ? previous.publicExecute : false
      });
    });
    on(/\balter\s+function\s+((?:public|private)\.[a-z0-9_]+)\s*\([^)]*\)\s+([^;]*);/gu, m => {
      const fn = functions.get(m[1]!);
      if (!fn) return;
      if (/\bsecurity\s+definer\b/u.test(m[2]!)) fn.securityDefiner = true;
      if (/\bsecurity\s+invoker\b/u.test(m[2]!)) fn.securityDefiner = false;
    });
    on(/\bdrop\s+function\s+(?:if\s+exists\s+)?((?:public|private)\.[a-z0-9_]+)/gu, m => {
      functions.delete(m[1]!);
    });
    on(/\bcreate\s+(?:or\s+replace\s+)?view\s+((?:public|private)\.[a-z0-9_]+)/gu, m => {
      // A view built from a string (`execute 'create view …' || definition`)
      // keeps its last literal body.
      if (/'\s*$/u.test(text.slice(Math.max(0, m.index! - 8), m.index!))) return;
      views.set(m[1]!, text.slice(m.index!, statementEnd(text, m.index!)));
    });
    on(/\bdrop\s+view\s+(?:if\s+exists\s+)?((?:public|private)\.[a-z0-9_]+)/gu, m => {
      views.delete(m[1]!);
      viewReaders.delete(m[1]!);
    });
    on(/\bgrant\s+select\s+on\s+(?!function)(?:table\s+)?([^;]*?)\s+to\s+([^;]*?)\s*;/gu, m => {
      if (rolesOf(m[2]!).includes(ROLE)) for (const name of names(m[1]!)) viewReaders.add(name);
    });
    on(
      /\brevoke\s+(?:all|select)(?:\s+privileges)?\s+on\s+(?!function)(?:table\s+)?([^;]*?)\s+from\s+([^;]*?)\s*;/gu,
      m => {
        if (rolesOf(m[2]!).includes(ROLE))
          for (const name of names(m[1]!)) viewReaders.delete(name);
      }
    );
    on(/\bgrant\s+(?:execute|all)\s+on\s+function\s+([^;]*?)\s+to\s+([^;]*?)\s*;/gu, m => {
      const roles = rolesOf(m[2]!);
      for (const name of names(m[1]!)) {
        if (roles.includes(ROLE)) executeGrants.add(name);
        if (roles.includes('public')) {
          const fn = functions.get(name);
          if (fn) fn.publicExecute = true;
        }
      }
    });
    on(
      /\brevoke\s+(?:execute|all)(?:\s+privileges)?\s+on\s+function\s+([^;]*?)\s+from\s+([^;]*?)\s*;/gu,
      m => {
        const roles = rolesOf(m[2]!);
        for (const name of names(m[1]!)) {
          if (roles.includes(ROLE)) executeGrants.delete(name);
          if (roles.includes('public')) {
            const fn = functions.get(name);
            if (fn) fn.publicExecute = false;
          }
        }
      }
    );
    on(/\bgrant\s+[^;]*?\bon\s+schema\s+([^;]*?)\s+to\s+([^;]*?)\s*;/gu, m => {
      if (/\bprivate\b/u.test(m[1]!) && rolesOf(m[2]!).includes(ROLE)) privateUsage = true;
    });

    for (const event of events.sort((a, b) => a.at - b.at)) event.apply();
  }
  return { functions, views, viewReaders, executeGrants, privateUsage };
}

/** Every place the role fails reading a view it holds SELECT on, as `view: path — reason`. */
function auditReadOnlyViews(migrations: Migration[]): string[] {
  const { functions, views, viewReaders, executeGrants } = replay(migrations);
  const problems = new Set<string>();

  const walkFunction = (view: string, name: string, path: string[], seen: Set<string>) => {
    if (seen.has(name)) return;
    seen.add(name);
    const fn = functions.get(name);
    if (!fn) return;
    const here = [...path, name];
    if (name.startsWith('private.') && !fn.publicExecute && !executeGrants.has(name)) {
      problems.add(`${view}: ${here.join(' > ')} — no EXECUTE`);
    }
    if (fn.securityDefiner || !['sql', 'plpgsql'].includes(fn.language)) return;
    if (/\bprivate\.[a-z0-9_]+/u.test(fn.body)) {
      problems.add(`${view}: ${here.join(' > ')} — body names private, needs USAGE`);
    }
    for (const callee of new Set(
      [...fn.body.matchAll(/\b((?:public|private)\.[a-z0-9_]+)\s*\(/gu)].map(m => m[1]!)
    )) {
      walkFunction(view, callee, here, seen);
    }
  };

  const walkView = (view: string, name: string, seen: Set<string>) => {
    if (seen.has(name)) return;
    seen.add(name);
    const body = views.get(name);
    if (!body) return;
    const definition = body.slice(body.search(/\bas\b/u));
    for (const m of definition.matchAll(/\b((?:public|private)\.[a-z0-9_]+)\s*(\()?/gu)) {
      if (m[2]) walkFunction(view, m[1]!, [], seen);
      else if (views.has(m[1]!)) walkView(view, m[1]!, seen);
    }
  };

  for (const view of [...viewReaders].filter(name => views.has(name)).sort()) {
    walkView(view, view, new Set());
  }
  return [...problems].sort();
}

const migrations: Migration[] = readMigrations('supabase/migrations');

describe('the read-only analytics role can read every view it is granted', () => {
  it('reaches no private function without EXECUTE and needs no USAGE on private', () => {
    expect(auditReadOnlyViews(migrations)).toEqual([]);
  });

  it('is never granted USAGE on schema private', () => {
    expect(replay(migrations).privateUsage).toBe(false);
  });

  it('still sees the role read the views this guard watches', () => {
    const { viewReaders, views } = replay(migrations);
    for (const view of [
      'public.analytics_space_storage',
      'public.analytics_catalog_video_r2_copies',
      'public.analytics_catalog_generations'
    ]) {
      expect(viewReaders.has(view) && views.has(view), view).toBe(true);
    }
  });

  it('finds the three failures that 20261231929000 fixes when that migration is absent', () => {
    expect(auditReadOnlyViews(migrations.filter(m => m.name !== FIX))).toEqual([
      'public.analytics_catalog_generations: private.catalog_creative_diagnostics_v1 — body names private, needs USAGE',
      'public.analytics_catalog_video_r2_copies: private.catalog_video_r2_size_bucket — no EXECUTE',
      'public.analytics_space_storage: private.space_capacity_bytes — no EXECUTE'
    ]);
  });

  it('follows nested views and function bodies down to the first security definer', () => {
    const fixture = (extra: string): Migration[] => [
      {
        name: '1_base.sql',
        sql: `
          create function private.leaf(x int) returns int language sql as $$ select x $$;
          revoke all on function private.leaf(int) from public;
          create function private.mid(x int) returns int language sql set search_path = '' as $f$
            select private.leaf(x) -- a nested private name
          $f$;
          revoke all on function private.mid(int) from public;
          create view private.inner_v as select private.mid(1) as v;
          create view public.outer_v as select * from private.inner_v;
          grant select on public.outer_v to service_role, ${ROLE};
          grant execute on function private.mid(int) to ${ROLE};
          ${extra}`
      }
    ];
    expect(auditReadOnlyViews(fixture(''))).toEqual([
      'public.outer_v: private.mid > private.leaf — no EXECUTE',
      'public.outer_v: private.mid — body names private, needs USAGE'
    ]);
    expect(
      auditReadOnlyViews(fixture('alter function private.mid(int) security definer;'))
    ).toEqual([]);
    expect(auditReadOnlyViews(fixture(`revoke all on public.outer_v from ${ROLE};`))).toEqual([]);
  });
});
