import { execFile } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { mkdtemp } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import type { PGlite } from '@electric-sql/pglite';
import pg from 'pg';
import type { Requirement } from './requires';
import { removeTemporaryDirectory } from './temp-dir';

/**
 * A PostgreSQL server of this suite's own, for what one connection cannot show: two people at the
 * same moment. PGlite has a single backend, so nothing ever waits for a lock in it.
 *
 * Linux runners carry the server's programs, and one that does not is an error there: a green run
 * says the suite ran. A person's computer without them skips it. It listens on a socket in its own
 * directory and on no port, so it cannot meet another server, nor be met.
 */

const run = promisify(execFile);
const DEBIAN = '/usr/lib/postgresql';

function programs(): string | null {
  const named = process.env.SOTY_POSTGRES_BIN;
  const found = existsSync(DEBIAN)
    ? readdirSync(DEBIAN)
        .sort((a, b) => Number(b) - Number(a))
        .map(version => path.join(DEBIAN, version, 'bin'))
    : [];
  return (
    [...(named ? [named] : []), ...found].find(at => existsSync(path.join(at, 'initdb'))) ?? null
  );
}

const bin = programs();
if (!bin && process.env.CI && process.platform === 'linux') throw new Error('POSTGRES_MISSING');
/** For `describeRequiring`. */
export const localPostgres: Requirement = { names: ['postgres'], missing: bin === null };

export interface LocalPostgres {
  /** One more connection, with the calls of PGlite that the test databases use. */
  connect: () => Promise<PGlite>;
  stop: () => Promise<void>;
}

export async function startLocalPostgres(): Promise<LocalPostgres> {
  if (!bin) throw new Error('POSTGRES_MISSING');
  // Not the system's directory for these: a socket's path has to be short.
  const home = await mkdtemp('/tmp/soty-pg-');
  const data = path.join(home, 'data');
  const pgCtl = (...args: string[]) => run(path.join(bin, 'pg_ctl'), ['-D', data, '-w', ...args]);
  await run(path.join(bin, 'initdb'), [
    ...['-D', data, '-U', 'postgres', '-A', 'trust', '--encoding=UTF8', '--locale=C', '--no-sync']
  ]);
  const settings = [
    "listen_addresses=''",
    `unix_socket_directories='${home}'`,
    'fsync=off',
    'synchronous_commit=off',
    'max_connections=30',
    'deadlock_timeout=200ms'
  ];
  await pgCtl(
    ...['-l', path.join(home, 'log'), '-o', settings.map(one => `-c ${one}`).join(' '), 'start']
  );

  const open: pg.Client[] = [];
  return {
    async connect() {
      const client = new pg.Client({
        host: home,
        user: 'postgres',
        database: 'postgres',
        // As PGlite reads them: a count is a number.
        types: {
          getTypeParser: ((oid: number, format?: 'text' | 'binary') =>
            oid === pg.types.builtins.INT8
              ? Number
              : pg.types.getTypeParser(oid, format as 'text')) as typeof pg.types.getTypeParser
        }
      });
      await client.connect();
      open.push(client);
      const connection: Pick<PGlite, 'query' | 'exec' | 'close'> = {
        query: async <T>(sql: string, params?: unknown[]) => {
          const { rows, fields, rowCount } = await client.query(sql, params);
          return { rows: rows as T[], fields, affectedRows: rowCount ?? 0 };
        },
        exec: async sql => {
          await client.query(sql);
          return [];
        },
        close: () => client.end()
      };
      return connection as PGlite;
    },
    async stop() {
      await Promise.allSettled(open.map(client => client.end()));
      await pgCtl('-m', 'immediate', 'stop');
      await removeTemporaryDirectory(home);
    }
  };
}
