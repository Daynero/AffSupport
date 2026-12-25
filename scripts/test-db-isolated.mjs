/** Real Supabase schema, no application data; all writes stay in a disposable container. */
import { execFileSync, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import {
  resetApplicationSchemas,
  withoutUnknownColumnOptions
} from './lib/supabase-schema-baseline.mjs';
import { cleanupDisposableAuth, cleanupDisposableDatabase } from './lib/disposable-auth.mjs';

const configuredProject = /^project_id\s*=\s*"([a-zA-Z0-9_-]+)"/mu.exec(
  readFileSync('supabase/config.toml', 'utf8')
)?.[1];
// The optional override chooses a local schema baseline only, never an application-data target.
const project = process.env.SOTY_TEST_DB_SOURCE_PROJECT ?? configuredProject;
if (!project || !/^[a-zA-Z0-9_-]+$/u.test(project)) {
  throw new Error('A valid local Supabase source project_id is required; remote URLs are refused.');
}
const source = `supabase_db_${project}`;
const target = `soty-test-db-${randomBytes(8).toString('hex')}`;
const password = randomBytes(24).toString('hex');
const docker = (args, input) =>
  execFileSync('docker', args, {
    input,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    timeout: 120_000,
    stdio: ['pipe', 'pipe', 'pipe']
  });
const sql = (statement, transaction = true) =>
  docker(
    [
      'exec',
      '-i',
      target,
      'psql',
      '-X',
      '-q',
      ...(transaction ? ['--single-transaction'] : []),
      '-v',
      'ON_ERROR_STOP=1',
      '-U',
      'supabase_admin',
      '-d',
      'postgres'
    ],
    statement
  );
function failureMessage(cause) {
  if (cause instanceof Error)
    return String('stderr' in cause ? cause.stderr : cause.message).slice(-3000);
  return String(cause);
}
let creationAttempted = false;
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => {
    if (creationAttempted) {
      try {
        cleanupDisposableAuth(target, docker);
      } catch {
        process.stderr.write('database: disposable Auth cleanup requires inspection\n');
      }
      try {
        cleanupDisposableDatabase(target, docker);
      } catch {
        /* Gate reports interruption. */
      }
    }
    process.exit(signal === 'SIGINT' ? 130 : 143);
  });
}
try {
  let image;
  try {
    image = docker(['container', 'inspect', '--format', '{{.Config.Image}}', source]).trim();
  } catch {
    // Read only two public fields; never dump container configuration/credentials.
    const rows = docker(['ps', '--no-trunc', '--format', '{{.Names}} {{.Image}}'])
      .trim()
      .split('\n')
      .map(line => line.split(' '))
      .filter(row => row[0] === source);
    if (rows.length !== 1) throw new Error('Expected exactly one running local source container.');
    image = rows[0][1];
  }
  if (!/^(?:public\.ecr\.aws|ghcr\.io)\/supabase\/postgres:[a-zA-Z0-9._-]+$/u.test(image))
    throw new Error('Expected a local Supabase PostgreSQL image.');
  // Ownership is inspectable even if Docker creates the container but loses its reply.
  creationAttempted = true;
  docker([
    'run',
    '--detach',
    '--name',
    target,
    '--label',
    `soty.acceptance.database=${target}`,
    '--publish',
    '127.0.0.1::5432',
    '--env',
    `POSTGRES_PASSWORD=${password}`,
    '--env',
    'POSTGRES_DB=postgres',
    image,
    'postgres',
    '-D',
    '/var/lib/postgresql/data',
    '-c',
    'config_file=/etc/postgresql/postgresql.conf',
    '-c',
    'cron.launch_active_jobs=off',
    // The reset below drops both schemas in one transaction, a lock for each of 2 100 objects and
    // more: PostgreSQL's own 64 a connection ran out on 2026-12-25.
    '-c',
    'max_locks_per_transaction=256'
  ]);
  const deadline = Date.now() + 120_000;
  for (;;) {
    try {
      docker(['exec', target, 'pg_isready', '-h', '127.0.0.1', '-U', 'supabase_admin']);
      break;
    } catch {
      if (Date.now() > deadline) throw new Error('Disposable PostgreSQL did not start.');
    }
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  const roles = docker([
    'exec',
    source,
    'pg_dumpall',
    '-U',
    'supabase_admin',
    '--roles-only',
    '--no-role-passwords'
  ]);
  // Copy role identity/attributes and membership only: never passwords or custom role settings.
  const roleStatements = roles
    .split('\n')
    .filter(line => /^(?:CREATE ROLE |ALTER ROLE \w+ WITH |GRANT |REVOKE )/u.test(line))
    .join('\n')
    .replace(
      /^CREATE ROLE ([a-z_][a-z_0-9]*);$/gmu,
      (_, name) =>
        `DO $$ BEGIN IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='${name}') THEN CREATE ROLE ${name}; END IF; END $$;`
    );
  sql(roleStatements);
  // A newer image's private column stamps (pg_attver) are not valid on this pinned image.
  const { dump: schemaDump, dropped } = withoutUnknownColumnOptions(
    docker([
      'exec',
      source,
      'pg_dump',
      '-U',
      'supabase_admin',
      '--schema-only',
      '--clean',
      '--if-exists',
      'postgres'
    ])
  );
  for (const [name, count] of dropped)
    console.log(`database: dropped ${count} column option(s) ${name} unknown to PostgreSQL`);
  sql(schemaDump, false);
  // Retain real Auth/storage/extension foundations, then replay the application from zero.
  sql(resetApplicationSchemas(schemaDump));
  for (const name of readdirSync('supabase/migrations')
    .filter(name => /^\d{14}.*\.sql$/u.test(name))
    .sort()) {
    try {
      sql(readFileSync(`supabase/migrations/${name}`, 'utf8'));
    } catch (cause) {
      throw new Error(`Migration ${name} failed: ${failureMessage(cause)}`, { cause });
    }
  }
  sql(`alter role supabase_admin password '${password}';`);
  const port = /127\.0\.0\.1:(\d+)/u.exec(docker(['port', target, '5432/tcp']))?.[1];
  if (!port) throw new Error('Disposable database must be bound to loopback.');
  console.log(
    'database: isolated real schema; full migration chain; no source data copied; scheduler disabled'
  );
  const result = spawnSync(
    process.platform === 'win32' ? 'npx.cmd' : 'npx',
    [
      '--yes',
      'supabase@2.117.0',
      'test',
      'db',
      '--db-url',
      `postgresql://supabase_admin:${password}@127.0.0.1:${port}/postgres?sslmode=disable`
    ],
    { stdio: 'inherit', shell: process.platform === 'win32', timeout: 600_000 }
  );
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
  if (process.exitCode === 0) {
    // Auth needs the empty clone before other native suites create their own users.
    const auth = spawnSync(
      process.execPath,
      [
        'node_modules/vitest/vitest.mjs',
        'run',
        'tests/acceptance-clock-auth-postgres.test.ts',
        '--maxWorkers=1',
        '--no-file-parallelism'
      ],
      {
        env: {
          ...process.env,
          SOTY_TEST_AUTH_SOURCE_PROJECT: project,
          SOTY_PROCESS_POSTGRES_CONTAINER: target,
          SOTY_TEST_POSTGRES_URL: `postgresql://supabase_admin:${password}@127.0.0.1:${port}/postgres`
        },
        stdio: 'inherit',
        shell: false,
        timeout: 180_000
      }
    );
    if (auth.error) throw auth.error;
    process.exitCode = auth.status ?? 1;
  }
  if (process.exitCode === 0) {
    const native = spawnSync(
      process.execPath,
      [
        'node_modules/vitest/vitest.mjs',
        'run',
        'tests/tariff-catalog-recovery-postgres.test.ts',
        'tests/process-output-adoption-postgres.test.ts',
        'tests/search-migration-role-postgres.test.ts',
        'tests/catalog-image-adoption-postgres.test.ts',
        'tests/catalog-global-confirmation-postgres.test.ts',
        'tests/catalog-global-confirm-burst-postgres.test.ts',
        'tests/catalog-command-postgres.test.ts',
        'tests/material-share-postgres.test.ts',
        'tests/recovery-retention-postgres.test.ts',
        'tests/assistant-open-postgres.test.ts',
        'tests/knowledge-reward-postgres.test.ts',
        'tests/recovery-retirement-postgres.test.ts',
        'tests/acceptance-clock-postgres.test.ts',
        'tests/acceptance-mail-capture-postgres.test.ts',
        'tests/vady-concurrent-postgres.test.ts',
        'tests/quick-catalog-delete-race-postgres.test.ts',
        'tests/support-bot-concurrent-postgres.test.ts',
        'tests/cron-history-parallel-postgres.test.ts',
        '--maxWorkers=1',
        '--no-file-parallelism'
      ],
      {
        env: {
          ...process.env,
          SOTY_TARIFF_POSTGRES_CONTAINER: target,
          SOTY_PROCESS_POSTGRES_CONTAINER: target,
          SOTY_TEST_POSTGRES_URL: `postgresql://supabase_admin:${password}@127.0.0.1:${port}/postgres`
        },
        stdio: 'inherit',
        shell: false,
        timeout: 300_000
      }
    );
    if (native.error) throw native.error;
    process.exitCode = native.status ?? 1;
  }
} catch (cause) {
  console.error(`database: ${failureMessage(cause)}`);
  process.exitCode = 1;
} finally {
  if (creationAttempted) {
    try {
      cleanupDisposableAuth(target, docker);
    } catch {
      console.error('database: disposable Auth cleanup failed; inspect owned resources');
      process.exitCode = 1;
    }
    try {
      cleanupDisposableDatabase(target, docker);
    } catch {
      console.error(`database: failed to remove disposable container ${target}`);
      process.exitCode = 1;
    }
  }
}
