// One computer with the folder open, by the rules of DESIGN section 4, over the real HTTP and the real
// socket. Only the waits are shorter, and every one of them is a parameter.
import { createClient } from '@supabase/supabase-js';
import {
  anonKey,
  apiUrl,
  newHost,
  newToken,
  readList,
  serviceKey,
  sha256,
  shownInFolder,
  sleep,
  uuid
} from './lib.mjs';

const quiet = { auth: { persistSession: false, autoRefreshToken: false } };
export const service = createClient(apiUrl, serviceKey, quiet);
export const stranger = () => createClient(apiUrl, anonKey, quiet);

/** What the edge function will do: the service role calls a function of the database. */
export async function call(name, parameters) {
  const { data, error } = await service.rpc(name, parameters);
  if (error) throw new Error(`${name}: ${error.code} ${error.message}`);
  return data;
}

/**
 * Joins a channel and answers with the first thing the client is told, and how long it took. `silence`
 * is an answer too: nothing in `waitMs`.
 */
export async function join(client, topic, { isPrivate = true, replay, waitMs = 12_000 } = {}) {
  const heard = [];
  const statuses = [];
  const started = performance.now();
  const channel = client.channel(topic, {
    config: { private: isPrivate, broadcast: { self: false, replay } }
  });
  channel.on('broadcast', { event: '*' }, message => heard.push(message));
  const first = await new Promise(resolve => {
    const timer = setTimeout(() => resolve({ status: 'silence', ms: waitMs }), waitMs);
    channel.subscribe((status, error) => {
      const answer = {
        status,
        ms: Math.round(performance.now() - started),
        message: error?.message
      };
      statuses.push(answer);
      clearTimeout(timer);
      resolve(answer);
    });
  });
  return { ...first, channel, heard, statuses };
}

export class Computer {
  constructor(s, user, options = {}) {
    this.s = s;
    this.user = user;
    this.options = {
      checkMs: 1500,
      pageSize: 1000,
      missedGraceMs: 300,
      otherRightsMs: 200,
      trustSeq: false,
      epochInSignal: true,
      epochInChanges: true,
      ...options
    };
    this.items = new Map();
    // What was put aside when the history became another one: whole trees, each as it was on the disk.
    this.aside = [];
    this.state = 'closed';
    this.log = [];
    this.client = stranger();
    this.busy = Promise.resolve();
  }

  async start() {
    const { token, hash } = newToken();
    this.tokenHash = hash;
    this.token = token;
    this.host = newHost();
    const answer = await call('service_space_folder_mount', {
      p_actor: this.user,
      p_team: this.s.team,
      p_installation: `computer-${uuid()}`,
      p_host_hash: this.host,
      p_token_hash: hash
    });
    if (answer.kind !== 'ok') throw new Error(`mount: ${JSON.stringify(answer)}`);
    this.mountId = answer.mountId;
    this.device = answer.device;
    this.epoch = answer.epoch;
    this.root = answer.rootId;
    this.state = 'open';
    // The list, then the changes after it, which bring the name of the channel. The channel is joined there,
    // and one more reading from the own cursor follows: nothing falls between the two.
    await this.list();
    await this.read('after the list');
    await this.read('start');
    if (this.options.checkMs) this.timer = setInterval(() => this.check(), this.options.checkMs);
    return this;
  }

  /** `/snapshot`, page after page. A refusal is left for `/changes`, which says the same. */
  async list() {
    const { refused, ...list } = await readList(({ after, cursor }) =>
      call('service_space_folder_snapshot', {
        p_token_hash: this.tokenHash,
        p_host_hash: this.host,
        p_after: after,
        p_cursor: cursor,
        p_limit: this.options.pageSize
      })
    );
    if (refused) return;
    ({ items: this.items, cursor: this.cursor, epoch: this.epoch } = list);
  }

  async listen(channel) {
    const previous = this.joined;
    this.channel = channel;
    this.joined = await join(this.client, channel);
    this.joined.channel.on('broadcast', { event: 'change' }, ({ payload }) =>
      this.changed(payload)
    );
    this.joined.channel.on('broadcast', { event: 'rights' }, ({ payload }) => this.rights(payload));
    this.log.push(`join ${this.joined.status}`);
    if (previous) await this.client.removeChannel(previous.channel);
  }

  changed(signal) {
    this.log.push(`signal ${signal.prev}->${signal.seq}`);
    this.lastSignal = Math.max(this.lastSignal ?? 0, Number(signal.seq));
    if (this.options.epochInSignal && signal.epoch !== this.epoch)
      return this.read('another epoch');
    if (this.options.trustSeq && signal.items) return this.apply(signal);
    if (Number(signal.seq) <= this.cursor) return undefined;
    if (signal.items && Number(signal.prev) === this.cursor) return this.apply(signal);
    return this.read('gap');
  }

  async rights({ lost }) {
    this.log.push('rights');
    if (!lost.includes(this.mountId)) await sleep(Math.random() * this.options.otherRightsMs);
    await this.read('rights');
  }

  apply({ items, seq }) {
    for (const item of items) {
      if (item.state === 'gone') this.items.delete(item.id);
      else this.items.set(item.id, item);
    }
    this.cursor = Number(seq);
  }

  /** `/changes`, one at a time. */
  read(why, missed = false) {
    this.busy = this.busy.then(async () => {
      if (this.state !== 'open') return;
      this.log.push(`changes (${why})`);
      let answer;
      let rebuilt = 0;
      do {
        answer = await call('service_space_folder_changes', {
          p_token_hash: this.tokenHash,
          p_host_hash: this.host,
          p_epoch: this.epoch,
          p_since: this.cursor,
          p_missed: missed
        });
        missed = false;
        if (answer.kind === 'ok') this.apply(answer);
        if (answer.kind === 'expired') {
          if ((rebuilt += 1) > 3) throw new Error('410 after every new list');
          await this.rebuild(answer);
        }
      } while (answer.more || answer.kind === 'expired');
      if (answer.kind === 'unknown') {
        // 401: the folder stays as it is and waits for a new sign-in.
        this.state = 'signed out';
        clearInterval(this.timer);
        return;
      }
      if (
        answer.kind === 'closed' ||
        (answer.kind === 'refused' && answer.reason !== 'SPACE_BLOCKED')
      ) {
        this.state = `removed ${answer.reason}`;
        this.items = new Map();
        clearInterval(this.timer);
        return;
      }
      if (answer.channelHash && answer.channelHash !== (this.channel && sha256(this.channel)))
        await this.listen(answer.channel);
    });
    return this.busy;
  }

  /**
   * 410. The same epoch: the new list is the truth, and what is not in it was deleted. Another epoch:
   * what is on this disk may be nowhere else, so it is put aside first, whole.
   */
  async rebuild({ epoch }) {
    if (this.options.epochInChanges && epoch !== this.epoch) this.aside.push(this.shown());
    await this.list();
  }

  /** `/check`: one cheap question; a longer one only when the space is behind. */
  async check() {
    if (this.checking || this.state !== 'open') return;
    this.checking = true;
    try {
      const cursor = this.cursor;
      const behind = await call('service_space_folder_check', {
        p_host_hash: this.host,
        p_spaces: [
          {
            token: this.tokenHash,
            epoch: this.epoch,
            seq: cursor,
            channelHash: sha256(this.channel)
          }
        ]
      });
      if (!behind.length) return;
      this.log.push(`check: ${behind[0].kind}`);
      await sleep(this.options.missedGraceMs);
      if (this.cursor === cursor) await this.read('check', true);
    } finally {
      this.checking = false;
    }
  }

  shown() {
    return shownInFolder(this.root, this.items);
  }

  async stop() {
    clearInterval(this.timer);
    this.state = this.state === 'open' ? 'stopped' : this.state;
    await this.client.removeAllChannels();
  }
}
