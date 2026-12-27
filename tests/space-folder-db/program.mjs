// The program on a computer as it uploads and downloads, by the rules of its contract: through the edge
// function itself, with the real database behind it and a fake R2. The connection can be cut after any
// step, inside the function as well as on the way.
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { FakeR2 } from './fake-r2.mjs';
import { db, sleep, uuid } from './lib.mjs';

/** One module out of `edge.ts`. The function also imports files of types, which only Deno reads. */
async function edgeFunction() {
  const { outputFiles } = await build({
    entryPoints: [fileURLToPath(new URL('./edge.ts', import.meta.url))],
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'node',
    plugins: [
      {
        name: 'types',
        setup(run) {
          run.onResolve({ filter: /\.d\.ts$/ }, ({ path }) => ({ path, namespace: 'types' }));
          run.onLoad({ filter: /./, namespace: 'types' }, () => ({ contents: '' }));
        }
      }
    ]
  });
  const source = Buffer.from(outputFiles[0].contents).toString('base64');
  return import(`data:text/javascript;base64,${source}`);
}
const edge = await edgeFunction();
export const MIB = 1024 * 1024;
export const newR2 = () => new FakeR2(code => new edge.TeamFunctionError(code));

const FILES = 'https://files.test';
const key = await edge.importSpaceReadGrantKey(new Uint8Array(32).fill(7));
const grants = async () => ({ environment: 'dev', keyVersion: 1, key, filesOrigin: FILES });

/** Some file of this size; the same `seed` is the same file. */
export async function content(size, seed = uuid()) {
  const parts = Array.from({ length: edge.spacePartCount(size) }, (_, index) => ({
    n: index + 1,
    md5: createHash('md5')
      .update(`${seed}:${index + 1}`)
      .digest('hex'),
    bytes: edge.spacePartRange(size, index + 1).bytes
  }));
  const made = await edge.spaceContentId(
    size,
    parts.map(({ md5 }) => md5)
  );
  if (!made.ok) throw new Error(`No content id: ${made.reason}`);
  return { size, id: made.contentId, parts };
}

/** For whom an address was signed and to what it leads, or why it leads nowhere. */
export async function readAddress(address, { team, epoch }) {
  const { origin, pathname, searchParams } = new URL(address);
  const verdict = await edge.verifySpaceReadGrant(searchParams.get('g'), {
    environment: 'dev',
    keys: new Map([[1, key]]),
    teamId: team,
    nowSeconds: Math.floor(Date.now() / 1000),
    currentEpoch: BigInt(epoch)
  });
  if (origin !== FILES || !verdict.ok) return { bad: verdict.reason ?? origin };
  const { userId, issuedAt, expiresAt } = verdict.claims;
  return { path: pathname.slice(1), person: userId, seconds: expiresAt - issuedAt };
}

export class Program {
  /** `cutAt`: the step at which the connection breaks; `done`: whether the step itself still happened. */
  constructor(mounted, { r2 = newR2(), client = db, cutAt = null, done = false } = {}) {
    Object.assign(this, { mounted, r2, client, cutAt, done });
    this.steps = 0;
    this.dead = false;
    this.log = [];
    this.errors = [];
  }
  get wasCut() {
    return this.cutAt !== null && this.steps > this.cutAt;
  }
  async step(action) {
    // The process is gone: nothing that comes later in the same request happens either.
    if (this.dead) throw new Error('CUT');
    const cut = this.steps === this.cutAt;
    this.steps += 1;
    if (cut && !this.done) {
      this.dead = true;
      throw new Error('CUT');
    }
    const value = await action();
    if (cut) {
      this.dead = true;
      throw new Error('CUT');
    }
    return value;
  }
  async rpc(name, args) {
    const names = Object.keys(args);
    const values = Object.values(args).map(value =>
      value !== null && typeof value === 'object' ? JSON.stringify(value) : value
    );
    try {
      return await this.client.one(
        `select public.${name}(${names.map((field, place) => `${field} => $${place + 1}`).join(', ')})`,
        values
      );
    } catch (error) {
      this.errors.push(`${name}: ${error.code} ${error.message}`);
      throw error;
    }
  }
  /** One request: {status, ...body}. A lost answer has the status 0. */
  async ask(path, body) {
    this.dead = false;
    const { r2 } = this;
    const bucket = Object.fromEntries(
      [
        'createMultipart',
        'signPart',
        'listParts',
        'completeMultipart',
        'abortMultipart',
        'head'
      ].map(name => [name, (...args) => this.step(() => r2[name](...args))])
    );
    const request = new Request(`https://edge.test/space-folder${path}`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${this.mounted.token}`,
        'x-soty-host-hash': this.mounted.host
      },
      body: JSON.stringify(body)
    });
    const response = await edge.handleSpaceFolder(request, {
      rpc: (name, args) => this.step(() => this.rpc(name, args)),
      person: async () => null,
      cors: () => null,
      pause: sleep,
      log: entry => this.log.push(entry),
      bucket: () => bucket,
      grants
    });
    try {
      return await this.step(async () => ({ status: response.status, ...(await response.json()) }));
    } catch (error) {
      if (error.message !== 'CUT') throw error;
      return { status: 0, error: 'LOST' };
    }
  }

  start(bytes, { op, name = 'Plan.txt', parent, item, base, mayExist, savedAt, type } = {}) {
    return this.ask('/uploads', {
      op: op ?? uuid(),
      name,
      parent: parent ?? this.mounted.rootId,
      size: bytes.size,
      contentId: bytes.id,
      contentType: type,
      itemId: item,
      baseContentV: base,
      mayAlreadyExist: mayExist,
      savedAt: savedAt ?? '2026-12-23T15:04:05'
    });
  }
  /** The parts of this plan that R2 has not got yet. `lost` when one of them did not come through. */
  async send(plan, bytes, only = bytes.parts.map(({ n }) => n)) {
    const parts = bytes.parts.filter(({ n }) => only.includes(n) && !plan.have.includes(n));
    if (!parts.length) return { status: 200, have: plan.have };
    const signed = await this.ask('/uploads/parts', {
      id: plan.id,
      parts: parts.map(({ n, md5 }) => ({ n, md5 }))
    });
    if (signed.status !== 200) return signed;
    this.dead = false;
    for (const { n, url } of signed.parts) {
      const sent = await this.step(async () => this.r2.put(url, bytes.parts[n - 1])).catch(() => 0);
      if (sent !== 200) return { status: 0, error: 'LOST' };
    }
    return signed;
  }
  /**
   * A file from the first request to the last. What was lost is asked again under the same `op`; `forget`
   * is a program that makes a new one instead. `between` runs once, when R2 has everything.
   */
  async save(bytes, { between, forget = false, ...file } = {}) {
    let op = file.op ?? uuid();
    for (let attempt = 0; attempt < 10; attempt += 1) {
      const plan = await this.start(bytes, { ...file, op });
      let answer = plan;
      if (plan.status === 200) {
        if (plan.done) return plan;
        answer = await this.send(plan, bytes);
        if (answer.status === 200) {
          await between?.(plan);
          between = undefined;
          answer = await this.ask('/uploads/complete', { id: plan.id });
          if (answer.status === 200) return answer;
        }
      }
      if (['UPLOAD_EXPIRED', 'UPLOAD_GONE'].includes(answer.error)) op = uuid();
      else if (!['LOST', 'PARTS_MISSING', 'CHECKSUM', 'UPLOAD_DONE'].includes(answer.error))
        return { ...answer, id: plan.id };
      if (forget) op = uuid();
    }
    return { status: 0, error: 'NEVER' };
  }
}

/** `ok`, or the code of a refusal, with what the database said when it is an error. */
export const word = (answer, program) =>
  answer.status === 200
    ? 'ok'
    : [answer.error, ...(program?.errors ?? [])].filter(Boolean).join(', ');
