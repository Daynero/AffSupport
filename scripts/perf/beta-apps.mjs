/**
 * Runs the beta's agent and web from a chosen worktree over the already running local stack,
 * so a branch can be measured without restarting the database.
 *
 *   node scripts/perf/beta-apps.mjs start [worktree]   (default: this one)
 *   node scripts/perf/beta-apps.mjs stop
 *   node scripts/perf/beta-apps.mjs restart-agent       (the web stays up; the agent is killed)
 *
 * The worktree needs `.env.beta`, installed dependencies and built shared + agent.
 * Edge functions and migrations belong to the stack, not to this script.
 */
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const OUT = process.env.BENCH_OUT ?? '/Volumes/LaCie/DevData/Soty/perf-team/bench';
const record = path.join(OUT, 'beta-apps.json');
mkdirSync(OUT, { recursive: true });

function stop() {
  if (!existsSync(record)) return;
  const { pids } = JSON.parse(readFileSync(record, 'utf8'));
  for (const pid of pids) {
    try {
      process.kill(pid, 'SIGTERM');
    } catch {
      // Already gone.
    }
  }
  rmSync(record);
}

function children(parent) {
  try {
    return execFileSync('pgrep', ['-P', String(parent)], { encoding: 'utf8' })
      .split('\n')
      .filter(Boolean)
      .map(Number);
  } catch {
    return [];
  }
}

const [command, worktree = process.cwd()] = process.argv.slice(2);
if (command === 'stop') {
  stop();
} else if (command === 'start' || command === 'restart-agent') {
  const running = command === 'restart-agent' ? JSON.parse(readFileSync(record, 'utf8')) : null;
  if (!running) stop();
  const root = running?.root ?? path.resolve(worktree);
  const profile = Object.fromEntries(
    readFileSync(path.join(root, '.env.beta'), 'utf8')
      .split('\n')
      .filter(line => /^[A-Z_]+=/.test(line))
      .map(line => [
        line.slice(0, line.indexOf('=')),
        line.slice(line.indexOf('=') + 1).replace(/^"|"$/g, '')
      ])
  );
  const revision = execFileSync('git', ['rev-parse', 'HEAD'], {
    cwd: root,
    encoding: 'utf8'
  }).trim();
  const environment = {
    ...process.env,
    ...profile,
    SOTY_ENVIRONMENT: 'beta',
    AGENT_RELEASE_CHANNEL: 'beta',
    AGENT_SOURCE_REVISION: revision,
    PUBLIC_SITE_ORIGIN: profile.VITE_SITE_URL
  };
  const transfers = path.join(OUT, 'beta-agent-transfers.jsonl');
  const preload = new URL('./agent-fetch-log.mjs', import.meta.url).pathname;
  const run = (name, args, cwd) => {
    const log = openSync(path.join(OUT, `beta-${name}.log`), 'w');
    const child = spawn(process.execPath, args, {
      cwd,
      env:
        name === 'agent'
          ? { ...environment, NODE_OPTIONS: `--import ${preload}`, BENCH_FETCH_LOG: transfers }
          : environment,
      detached: true,
      stdio: ['ignore', log, log]
    });
    child.unref();
    return child.pid;
  };
  if (running) {
    // SIGKILL, with its ffmpeg children: a crash or a power cut, not a polite quit.
    for (const pid of [...children(running.pids[0]), running.pids[0]]) {
      try {
        process.kill(pid, 'SIGKILL');
      } catch {
        // Already gone.
      }
    }
    // BENCH_AGENT_DOWN_MS: how long the agent stays dead before it is started again.
    await new Promise(resolve =>
      setTimeout(resolve, Number(process.env.BENCH_AGENT_DOWN_MS ?? 3000))
    );
    const agent = run('agent', ['apps/agent/dist/index.js'], root);
    writeFileSync(record, JSON.stringify({ ...running, pids: [agent, running.pids[1]] }));
    process.stdout.write(`agent ${agent} restarted\n`);
    process.exit(0);
  }
  const pids = [
    run('agent', ['apps/agent/dist/index.js'], root),
    run(
      'web',
      [
        'node_modules/vite/bin/vite.js',
        '--mode',
        'beta',
        '--host',
        '127.0.0.1',
        '--port',
        new URL(profile.VITE_SITE_URL).port,
        '--strictPort'
      ],
      path.join(root, 'apps/web')
    )
  ];
  writeFileSync(record, JSON.stringify({ root, revision, pids }));
  process.stdout.write(`agent ${pids[0]}, web ${pids[1]} from ${root} @ ${revision.slice(0, 8)}\n`);
} else {
  process.stderr.write('start [worktree] | stop | restart-agent\n');
  process.exit(2);
}
