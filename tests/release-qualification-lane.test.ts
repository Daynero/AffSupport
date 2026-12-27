import { EventEmitter } from 'node:events';
import { mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  QUALIFICATION_FAILED,
  QUALIFICATION_HARNESS,
  QUALIFICATION_SCRIPT,
  harnessGap,
  leaselessEnvironment,
  openQualificationLane,
  qualificationArguments,
  qualificationBeside,
  qualificationOutcome,
  qualificationPaths,
  qualificationRef,
  releaseBuildId,
  takePackages,
  walkEnvironment
} from '../scripts/lib/release/qualification-lane.mjs';
import { itRequiring, requirePlatform } from './support/requires.js';
import { removeTemporaryDirectory } from './support/temp-dir.js';

/**
 * A release that plans the native updater starts its qualification beside
 * itself and waits for none of it. These tests hold the lane to that: what it
 * starts, from where, with what, what it says in the journal, and that nothing
 * it meets can reach the release.
 */
const SHA = 'a'.repeat(40);
const macHost = requirePlatform('darwin');
const posixHost = requirePlatform('darwin', 'linux');
const made: string[] = [];
const folder = async () => {
  const dir = await mkdtemp(join(tmpdir(), 'release-qualification-lane-'));
  made.push(dir);
  return dir;
};
/** The checkout a runner runs from, holding the command as a runner of today does. */
const runnerCheckout = async (command = 'process.exit(2);\n') => {
  const home = await folder();
  await mkdir(join(home, 'scripts/qualify'), { recursive: true });
  await writeFile(join(home, QUALIFICATION_SCRIPT), command);
  return home;
};
/**
 * The release's own checkout: the one that is gone when the release has succeeded.
 * In a folder of its own, as a release's is, so what is made beside it is removed too.
 */
const releaseCheckout = async (build = '111') => {
  const checkout = join(await folder(), 'soty-release-worktree-test');
  await mkdir(join(checkout, 'packages/shared/src'), { recursive: true });
  await writeFile(
    join(checkout, 'packages/shared/src/release.ts'),
    `export const PRODUCT_VERSION = '1.8.2';\nexport const BUILD_NUMBER = '${build}';\n`
  );
  return checkout;
};
/** A journal that keeps what it is told, and can be waited on. */
const journal = () => {
  const events: { type: string; payload: Record<string, unknown> }[] = [];
  const waiting: { type: string; done: () => void }[] = [];
  return {
    events,
    append: async (type: string, payload: object) => {
      events.push({ type, payload: payload as Record<string, unknown> });
      for (const entry of waiting.filter(candidate => candidate.type === type)) entry.done();
    },
    /** Resolves when an event of this type has been written. */
    until: (type: string) =>
      events.some(event => event.type === type)
        ? Promise.resolve()
        : new Promise<void>(done => waiting.push({ type, done }))
  };
};
/** A child that never ran: what the lane was about to start, and a way to end it. */
const fakeSpawn = () => {
  const calls: { command: string; args: string[]; options: Record<string, unknown> }[] = [];
  const children: (EventEmitter & { pid: number; unref: () => void; unreffed: boolean })[] = [];
  const spawnProcess = (command: string, args: string[], options: Record<string, unknown>) => {
    calls.push({ command, args, options });
    const child = Object.assign(new EventEmitter(), {
      pid: 4000 + children.length,
      unreffed: false,
      unref() {
        child.unreffed = true;
      }
    });
    children.push(child);
    return child;
  };
  return { calls, children, spawnProcess: spawnProcess as never };
};
const planned = { policy: 'deferred', reason: 'intent-qualify' };
/** A lane for a release that plans the updater, with nothing real behind it. */
const laneFor = async (
  over: Partial<Parameters<typeof openQualificationLane>[0]> = {},
  told = journal(),
  spawned = fakeSpawn()
) => {
  const home = over.home ?? (await runnerCheckout());
  const lane = openQualificationLane({
    checkout: await releaseCheckout(),
    env: {},
    sourceSha: SHA,
    version: '1.8.2',
    runnerRoot: await folder(),
    decision: planned,
    home,
    betaEnvironment: async () => join(home, '.env.beta'),
    temporaryFolder: () => '/user/tmp',
    journal: told,
    spawnProcess: spawned.spawnProcess,
    ...over
  });
  return { lane, told, spawned, home };
};

afterEach(async () => {
  for (const dir of made.splice(0)) await removeTemporaryDirectory(dir);
});

describe('the qualification beside a release', () => {
  it('reads how a walk ended, and asks for a person only when there is something to read', () => {
    expect(qualificationOutcome(0)).toEqual({ outcome: 'recorded', attention: false });
    // Waiting for the packages is how the first walk is meant to end.
    expect(qualificationOutcome(2)).toEqual({ outcome: 'waiting', attention: false });
    expect(qualificationOutcome(4)).toEqual({ outcome: 'already_running', attention: false });
    expect(qualificationOutcome(143)).toEqual({ outcome: 'stopped', attention: false });
    expect(qualificationOutcome(null)).toEqual({ outcome: 'stopped', attention: false });
    expect(qualificationOutcome(1)).toEqual({ outcome: 'failed', attention: true });
    expect(qualificationOutcome(3)).toEqual({ outcome: 'refused', attention: true });
    // A code nobody named is not taken for good news.
    expect(qualificationOutcome(70)).toEqual({ outcome: 'unknown', attention: true });
  });

  it('works beside the release checkout, by source commit, and records where promote looks', () => {
    // On the volume a release is given for its checkout, not the runner's own.
    expect(
      qualificationPaths({
        runnerRoot: '/runner',
        checkout: '/work/soty-release-worktree-Ab12',
        sourceSha: SHA
      })
    ).toEqual({
      root: join('/work/soty-qualification', SHA),
      stateFile: join('/work/soty-qualification', SHA, 'state.json'),
      packages: join('/work/soty-qualification', SHA, 'packages'),
      recordDir: join('/runner/native-update-qualification')
    });
  });

  it('names the build as the record of 1.7.2 does, and never stops for it', async () => {
    expect(releaseBuildId(await releaseCheckout('111'), '1.8.2')).toBe('1.8.2+111');
    // A source it cannot read: the version alone.
    expect(releaseBuildId(await folder(), '1.8.2')).toBe('1.8.2');
  });

  it('gives the command this Mac and the packages only in the second walk', () => {
    const facts = {
      sourceSha: SHA,
      version: '1.8.2',
      buildId: '1.8.2+111',
      ref: 'main',
      root: '/runner/qualification-work/x',
      recordDir: '/runner/native-update-qualification',
      envFile: '/home/.env.beta',
      packagesDir: '/runner/qualification-work/x/packages'
    };
    const first = qualificationArguments({ which: 'initial', ...facts });
    expect(first).toEqual([
      QUALIFICATION_SCRIPT,
      'run',
      `--sha=${SHA}`,
      '--root=/runner/qualification-work/x',
      '--ref=main',
      '--version=1.8.2',
      '--build-id=1.8.2+111',
      '--record-dir=/runner/native-update-qualification',
      '--env=/home/.env.beta'
    ]);
    expect(qualificationArguments({ which: 'packages', ...facts })).toEqual([
      ...first,
      '--local',
      '--packages=/runner/qualification-work/x/packages',
      // Its own copy, inside its root: the command removes it once it is proven.
      '--packages-owned'
    ]);
    // No beta environment found: the command is left to say so itself.
    expect(
      qualificationArguments({ which: 'initial', ...facts, envFile: null }).some(argument =>
        argument.startsWith('--env')
      )
    ).toBe(false);
  });

  it('leaves the lease of the release behind', () => {
    expect(
      leaselessEnvironment({
        PATH: '/bin',
        SOTY_RELEASE_ADMIT_SOCKET: '/tmp/lease.sock',
        SOTY_RELEASE_ADMIT_MESSAGE: '{}',
        SOTY_RELEASE_CAPABILITY_FD: '3',
        SOTY_RELEASE_RUN_ID: 'run',
        SOTY_RELEASE_GENERATION: '1',
        SOTY_RELEASE_CHILD_IDENTITY: 'child',
        SOTY_RELEASE_CHILD_PID: '7',
        SOTY_RELEASE_CHILD_STARTED_AT: '1',
        SOTY_RELEASE_PARENT_LEASE: 'lease',
        // Where the runner keeps its runs is not the lease: the walk is told too.
        SOTY_RELEASE_RUNNER_DIR: '/runner'
      })
    ).toEqual({ PATH: '/bin', SOTY_RELEASE_RUNNER_DIR: '/runner' });
  });

  it('gives a walk the temporary folder of the user, not of the release', () => {
    const release = {
      PATH: '/bin',
      TMPDIR: '/Volumes/work/release/tmp',
      SOTY_RELEASE_ADMIT_SOCKET: '/s'
    };
    expect(walkEnvironment(release, '/var/folders/x/T/')).toEqual({
      PATH: '/bin',
      TMPDIR: '/var/folders/x/T/'
    });
    // Where the system cannot be asked, none at all rather than the release's.
    expect(walkEnvironment(release, null)).toEqual({ PATH: '/bin' });
    expect(release.TMPDIR).toBe('/Volumes/work/release/tmp');
  });

  it('starts nothing, and says nothing, for a release that does not plan the updater', async () => {
    const told = journal();
    const spawned = fakeSpawn();
    for (const decision of [
      null,
      { policy: 'disabled', reason: 'intent-off' },
      { policy: 'enabled', reason: 'record' }
    ]) {
      const { lane } = await laneFor({ decision }, told, spawned);
      expect(await lane.start('initial')).toEqual({ started: false, reason: 'not-deferred' });
      expect(await lane.start('packages')).toEqual({ started: false, reason: 'not-deferred' });
      expect(lane.current()).toBeNull();
    }
    expect(spawned.calls).toEqual([]);
    expect(told.events).toEqual([]);
  });

  it('says once why a release that plans it starts none', async () => {
    const told = journal();
    const spawned = fakeSpawn();
    // A runner from before the command existed.
    const old = await laneFor({ home: await folder() }, told, spawned);
    expect(await old.lane.start('initial')).toEqual({ started: false, reason: 'no-command' });
    expect(await old.lane.start('packages')).toMatchObject({ started: false });
    // A run kept on this machine starts nothing on GitHub.
    const kept = await laneFor({ allowRemote: false }, told, spawned);
    expect(await kept.lane.start('initial')).toEqual({
      started: false,
      reason: 'remote-disallowed'
    });
    expect(spawned.calls).toEqual([]);
    expect(told.events).toEqual([
      { type: 'qualification_skipped', payload: { run: 'initial', reason: 'no-command' } },
      { type: 'qualification_skipped', payload: { run: 'initial', reason: 'remote-disallowed' } }
    ]);
  });

  it('takes the workflows and harness from the release branch unless told otherwise', () => {
    expect(qualificationRef({ env: {}, version: '1.8.3' })).toBe('release/1.8.3');
    expect(qualificationRef({ env: { SOTY_QUALIFICATION_REF: '  ' }, version: '1.8.3' })).toBe(
      'release/1.8.3'
    );
    expect(
      qualificationRef({ env: { SOTY_QUALIFICATION_REF: 'relspeed/qualify' }, version: '1.8.3' })
    ).toBe('relspeed/qualify');
  });

  it('names what a branch lacks of the harness, and how to mend it', () => {
    expect(harnessGap('release/1.8.3', QUALIFICATION_HARNESS)).toBeNull();
    // 1.8.3: main held the workflows and none of the scripts.
    const gap = harnessGap(
      'main',
      QUALIFICATION_HARNESS.filter(file => file.startsWith('.github/'))
    );
    expect(gap?.missing).toEqual(QUALIFICATION_HARNESS.filter(file => file.startsWith('scripts/')));
    expect(gap?.fix).toContain('main');
    expect(gap?.fix).toContain('scripts/qualify/windows-fallback.mjs');
    expect(gap?.fix).toContain('SOTY_QUALIFICATION_REF');
  });

  it('starts no walk on a branch without the harness, and says why once', async () => {
    const told = journal();
    const spawned = fakeSpawn();
    const asked: string[] = [];
    const { lane } = await laneFor(
      {
        ref: 'main',
        harnessOn: async ref => {
          asked.push(ref);
          return QUALIFICATION_HARNESS.filter(file => file.startsWith('.github/'));
        }
      },
      told,
      spawned
    );
    expect(await lane.start('initial')).toEqual({ started: false, reason: 'harness-missing' });
    expect(await lane.start('packages')).toEqual({ started: false, reason: 'harness-missing' });
    expect(asked).toEqual(['main', 'main']);
    expect(spawned.calls).toEqual([]);
    expect(told.events).toHaveLength(1);
    expect(told.events[0]).toMatchObject({
      type: 'qualification_skipped',
      payload: { run: 'initial', reason: 'harness-missing', ref: 'main' }
    });
  });

  it('starts the walk when the branch has the harness, and when it cannot be read', async () => {
    const whole = await laneFor({ harnessOn: async () => [...QUALIFICATION_HARNESS] });
    expect(await whole.lane.start('initial')).toMatchObject({ started: true });
    // No network is not proof of a gap: the walk goes on and says what it finds.
    const unread = await laneFor({
      harnessOn: async () => {
        throw new Error('offline');
      }
    });
    expect(await unread.lane.start('initial')).toMatchObject({ started: true });
    // The walk is told the branch it was resolved to.
    expect(whole.spawned.calls[0].args).toContain('--ref=release/1.8.2');
  });

  it('starts a walk from the runner checkout, without the lease, and does not wait for it', async () => {
    const { lane, told, spawned, home } = await laneFor({
      env: { PATH: '/bin', TMPDIR: '/release/tmp', SOTY_RELEASE_ADMIT_SOCKET: '/tmp/lease.sock' }
    });
    expect(await lane.start('initial')).toEqual({ started: true, pid: 4000 });

    const [call] = spawned.calls;
    expect(call.command).toBe(process.execPath);
    expect(call.args.slice(0, 2)).toEqual([QUALIFICATION_SCRIPT, 'run']);
    expect(call.args).toContain(`--root=${lane.paths.root}`);
    expect(call.args).toContain('--build-id=1.8.2+111');
    expect(call.args).toContain(`--env=${join(home, '.env.beta')}`);
    expect(call.args).not.toContain('--local');
    // Not in the release's checkout, which is gone when the release has succeeded; in
    // its own group, with no pipe back to the worker, and let go of.
    expect(call.options).toMatchObject({ cwd: home, detached: true });
    expect(call.options.env).toEqual({ PATH: '/bin', TMPDIR: '/user/tmp' });
    expect((call.options.stdio as unknown[])[0]).toBe('ignore');
    expect(spawned.children[0].unreffed).toBe(true);

    expect(told.events).toHaveLength(1);
    expect(told.events[0]).toMatchObject({
      type: 'qualification_started',
      payload: {
        run: 'initial',
        root: lane.paths.root,
        stateFile: lane.paths.stateFile,
        pid: 4000,
        log: join(lane.paths.root, 'walk-initial.log')
      }
    });
    expect(lane.current()).toEqual({
      run: 'initial',
      pid: 4000,
      stateFile: lane.paths.stateFile,
      root: lane.paths.root
    });

    // The first walk ends waiting for the packages: seen, and nobody is called.
    spawned.children[0].emit('exit', 2, null);
    await told.until('qualification_finished');
    expect(told.events.at(-1)).toEqual({
      type: 'qualification_finished',
      payload: { run: 'initial', exitCode: 2, outcome: 'waiting', stateFile: lane.paths.stateFile }
    });
  });

  itRequiring(
    macHost,
    'hands the second walk its own copy of the packages and the manifest',
    async () => {
      const { lane, spawned } = await laneFor();
      const release = await folder();
      await mkdir(join(release, 'x64'));
      await writeFile(join(release, 'Soty-arm64.zip'), 'the arm64 archive');
      await writeFile(join(release, 'x64/Soty-x64.dmg'), 'the x64 image');
      await writeFile(join(release, 'stable.json'), '{"version":"1.8.2"}');

      expect(
        await lane.start('packages', {
          files: [
            { from: join(release, 'Soty-arm64.zip'), as: 'Soty-arm64.zip' },
            { from: join(release, 'x64/Soty-x64.dmg'), as: 'x64/Soty-x64.dmg' },
            { from: join(release, 'stable.json'), as: 'stable.json' }
          ]
        })
      ).toEqual({ started: true, pid: 4000 });
      expect(spawned.calls[0].args.slice(-3)).toEqual([
        '--local',
        `--packages=${lane.paths.packages}`,
        '--packages-owned'
      ]);
      // Inside the walk's root, as the command demands of a folder it may remove.
      expect(lane.paths.packages.startsWith(`${lane.paths.root}/`)).toBe(true);

      // The release's checkout can go now: what the walk reads is its own.
      await removeTemporaryDirectory(release);
      expect(await readFile(join(lane.paths.packages, 'Soty-arm64.zip'), 'utf8')).toBe(
        'the arm64 archive'
      );
      expect(await readFile(join(lane.paths.packages, 'x64/Soty-x64.dmg'), 'utf8')).toBe(
        'the x64 image'
      );
      expect(await readFile(join(lane.paths.packages, 'stable.json'), 'utf8')).toBe(
        '{"version":"1.8.2"}'
      );
      expect((await readdir(lane.paths.packages)).sort()).toEqual([
        'Soty-arm64.zip',
        'stable.json',
        'x64'
      ]);
    },
    30_000
  );

  itRequiring(
    macHost,
    'starts no second walk without the packages, and leaves no half of one',
    async () => {
      const { lane, told, spawned } = await laneFor();
      const release = await folder();
      await writeFile(join(release, 'Soty-arm64.zip'), 'the arm64 archive');
      expect(
        await lane.start('packages', {
          files: [
            { from: join(release, 'Soty-arm64.zip'), as: 'Soty-arm64.zip' },
            { from: join(release, 'never-made.dmg'), as: 'never-made.dmg' }
          ]
        })
      ).toEqual({ started: false, reason: 'could-not-start' });
      expect(spawned.calls).toEqual([]);
      expect(told.events.map(event => event.type)).toEqual([
        'qualification_skipped',
        'attention_needed'
      ]);
      expect(String(told.events[1].payload.reason)).toContain('the packages could not be taken');
      expect(await readdir(lane.paths.packages)).toEqual(['Soty-arm64.zip']);
    },
    30_000
  );

  itRequiring(
    macHost,
    'replaces a package left by an earlier walk of the same commit',
    async () => {
      const into = join(await folder(), 'packages');
      const release = await folder();
      await writeFile(join(release, 'Soty.zip'), 'first');
      await takePackages([{ from: join(release, 'Soty.zip'), as: 'Soty.zip' }], into);
      await writeFile(join(release, 'Soty.zip'), 'second');
      await takePackages([{ from: join(release, 'Soty.zip'), as: 'Soty.zip' }], into);
      expect(await readFile(join(into, 'Soty.zip'), 'utf8')).toBe('second');
      expect(await readdir(into)).toEqual(['Soty.zip']);
    },
    30_000
  );

  it('leaves a note, not a stop, when a walk fails or its record is refused', async () => {
    for (const [exitCode, outcome] of [
      [1, 'failed'],
      [3, 'refused']
    ] as const) {
      const { lane, told, spawned } = await laneFor();
      await lane.start('initial');
      spawned.children[0].emit('exit', exitCode, null);
      await told.until('attention_needed');
      expect(told.events.map(event => event.type)).toEqual([
        'qualification_started',
        'qualification_finished',
        'attention_needed'
      ]);
      expect(told.events[1].payload).toMatchObject({ exitCode, outcome });
      // The code the monitor lists without calling the run stopped, after the verdict.
      expect(told.events[2].payload).toMatchObject({
        code: QUALIFICATION_FAILED,
        stepId: null,
        phase: 2,
        run: 'initial',
        stateFile: lane.paths.stateFile
      });
      expect(String(told.events[2].payload.action)).toContain('promote');
    }
  });

  it('never throws at the release: a walk that cannot be started is a note as well', async () => {
    const told = journal();
    const { lane } = await laneFor({
      journal: {
        // A journal that cannot be written is not a reason either.
        append: async (type: string, payload: object) => {
          await told.append(type, payload);
          throw new Error('disk full');
        }
      },
      spawnProcess: (() => {
        throw new Error('spawn EAGAIN');
      }) as never
    });
    expect(await lane.start('initial')).toEqual({ started: false, reason: 'could-not-start' });
    expect(told.events.map(event => event.type)).toEqual([
      'qualification_skipped',
      'attention_needed'
    ]);
    expect(told.events[0].payload).toMatchObject({ reason: 'could-not-start' });
    expect(String(told.events[1].payload.reason)).toContain('spawn EAGAIN');
    expect(lane.current()).toBeNull();
  });

  it('hears a command the system would not start, which unheard would end the worker', async () => {
    // As Node does when there are no more processes or files: a child without a
    // pid, and the reason a tick later as an `error` -- thrown if nobody listens.
    const child = Object.assign(new EventEmitter(), { pid: undefined });
    const { lane, told } = await laneFor({
      spawnProcess: (() => {
        process.nextTick(() => child.emit('error', new Error('spawn node EAGAIN')));
        return child;
      }) as never
    });
    expect(await lane.start('initial')).toEqual({ started: false, reason: 'could-not-start' });
    expect(told.events.map(event => event.type)).toEqual([
      'qualification_skipped',
      'attention_needed'
    ]);
    expect(String(told.events[1].payload.reason)).toContain('spawn node EAGAIN');
    expect(lane.current()).toBeNull();
  });

  it('is not stopped by a journal that throws instead of refusing', async () => {
    const { lane, spawned } = await laneFor({
      journal: {
        append: () => {
          throw new Error('journal closed');
        }
      }
    });
    expect(await lane.start('initial')).toMatchObject({ started: true });
    // How the walk ended is said to the same journal; that must not throw either.
    expect(() => spawned.children[0].emit('exit', 1, null)).not.toThrow();
  });

  itRequiring(
    posixHost,
    'really starts the command the runner checkout holds, and hears how it ended',
    async () => {
      const seen = join(await folder(), 'seen.json');
      const home = await runnerCheckout(
        [
          "import { writeFileSync } from 'node:fs';",
          `writeFileSync(${JSON.stringify(seen)}, JSON.stringify({`,
          '  args: process.argv.slice(2),',
          '  cwd: process.cwd(),',
          '  lease: process.env.SOTY_RELEASE_ADMIT_SOCKET ?? null,',
          '  temporary: process.env.TMPDIR ?? null',
          '}));',
          "console.log('start build');",
          'process.exit(2);',
          ''
        ].join('\n')
      );
      const told = journal();
      const lane = openQualificationLane({
        checkout: await releaseCheckout(),
        env: {
          ...process.env,
          TMPDIR: '/release/tmp',
          SOTY_RELEASE_ADMIT_SOCKET: '/tmp/lease.sock'
        },
        sourceSha: SHA,
        version: '1.8.2',
        runnerRoot: await folder(),
        decision: planned,
        home,
        betaEnvironment: async () => null,
        journal: told
      });
      expect(await lane.start('initial')).toMatchObject({ started: true });
      await told.until('qualification_finished');
      expect(told.events.at(-1)?.payload).toMatchObject({ exitCode: 2, outcome: 'waiting' });

      const child = JSON.parse(await readFile(seen, 'utf8'));
      expect(child.args.slice(0, 3)).toEqual(['run', `--sha=${SHA}`, `--root=${lane.paths.root}`]);
      expect(child.args.some((argument: string) => argument.startsWith('--env'))).toBe(false);
      expect(child.lease).toBeNull();
      expect(child.temporary).not.toBe('/release/tmp');
      // What it printed is kept beside its state, for whoever comes to read why.
      expect(await readFile(join(lane.paths.root, 'walk-initial.log'), 'utf8')).toContain(
        'start build'
      );
    },
    30_000
  );
});

describe('the lane riding along the steps of a release', () => {
  const plan = { preflight: 'preflight', lastStep: 'live_verify' };
  /** A lane that only writes down what it was asked for. */
  const recording = () => {
    const asked: unknown[][] = [];
    return {
      asked,
      start: (async (...given: unknown[]) => {
        asked.push(given);
        return { started: true, pid: 1 };
      }) as never
    };
  };
  const files = () => [{ from: '/release/Soty.zip', as: 'Soty.zip' }];

  it('starts the first walk once the preflight is behind, and only once', async () => {
    const lane = recording();
    const order: string[] = [];
    const execute = qualificationBeside(lane, { ...plan, files })(async (stepId: string) => {
      order.push(`${stepId} after ${lane.asked.length}`);
      return { ok: true };
    });
    for (const step of ['preflight', 'prepare', 'candidate_gate']) await execute(step);
    // A release the preflight refuses has asked no hosted Mac for anything.
    expect(order).toEqual(['preflight after 0', 'prepare after 1', 'candidate_gate after 1']);
    expect(lane.asked).toEqual([['initial']]);
  });

  it('starts the second walk when the last step has succeeded, with the packages', async () => {
    const lane = recording();
    const execute = qualificationBeside(lane, { ...plan, files })(async () => ({ ok: true }));
    await execute('deploy');
    expect(await execute('live_verify')).toEqual({ ok: true });
    expect(lane.asked).toEqual([['initial'], ['packages', { files: files() }]]);
  });

  it('starts none for a last step that failed, and returns what the step said', async () => {
    const lane = recording();
    const failure = { ok: false, error: { code: 'GATE_FAILED' } };
    const execute = qualificationBeside(lane, { ...plan, files })(async () => failure);
    expect(await execute('live_verify')).toBe(failure);
    expect(lane.asked).toEqual([]);
  });

  it('lets no step pay for a lane that broke its promise not to throw', async () => {
    const broken = {
      start: (async () => {
        throw new Error('a fault in the lane');
      }) as never
    };
    const said = { ok: true };
    const execute = qualificationBeside(broken, { ...plan, files })(async () => said);
    expect(await execute('deploy')).toBe(said);
    expect(await execute('live_verify')).toBe(said);

    // Nor for a list of packages that could not be made.
    const lane = recording();
    const unlisted = qualificationBeside(lane, {
      ...plan,
      files: () => {
        throw new Error('no artifacts');
      }
    })(async () => said);
    expect(await unlisted('live_verify')).toBe(said);
    expect(lane.asked).toEqual([]);
  });

  it('goes straight to the second walk in a run resumed for its last step alone', async () => {
    const lane = recording();
    const execute = qualificationBeside(lane, { ...plan, files })(async () => ({ ok: true }));
    await execute('live_verify');
    expect(lane.asked).toEqual([['packages', { files: files() }]]);
  });
});
