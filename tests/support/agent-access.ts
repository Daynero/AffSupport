import { createHash, randomUUID } from 'node:crypto';
import { importSpaceReadGrantKey } from '../../packages/shared/src/team/space-read-grant';
import type { ServiceRpcClient } from '../../supabase/functions/_shared/credentials';
import { handleMcp } from '../../supabase/functions/mcp/protocol';
import { admitKey } from '../../supabase/functions/mcp/server';
import type { ToolServices } from '../../supabase/functions/mcp/services';
import type { SpaceUploadBucket } from '../../supabase/functions/space-storage/uploads';
import { createTeamTestDb, createUser, type TeamTestDb } from './team-db';

/**
 * A space on Soty's own storage, two people, and an agent that speaks to the `mcp` server the way a
 * real one does: over HTTP, with a key, on the real migration chain. Only the bucket is made up.
 */
export type Json = Record<string, unknown>;

export const ANNA = '7b000000-0000-4000-8000-000000000001';
export const BORYS = '7b000000-0000-4000-8000-000000000002';

export interface Answer {
  status: number;
  /** The tool's own answer, read out of its text. */
  data: Json;
  isError: boolean;
  body: Json;
}

export interface AgentSpace {
  t: TeamTestDb;
  home: string;
  root: string;
  other: string;
  otherRoot: string;
  offer: string;
  buyer: string;
  account: string;
  agent: string;
  video: string;
  /** Every function of the database a tool reached, in order. */
  reached: string[];
  service: ServiceRpcClient;
  bucket: FakeBucket;
  key: (level?: 'read' | 'write', teams?: string[], person?: string) => Promise<string>;
  ask: (key: string, tool: string, args?: Json) => Promise<Answer>;
  post: (key: string | null, body: unknown, headers?: Record<string, string>) => Promise<Response>;
  file: (name: string, folder?: string, team?: string) => Promise<string>;
  /** A catalog as a Launch makes it: its feed, linked to the video it is of. */
  catalog: (name: string, of?: { team: string; folder: string; video: string }) => Promise<string>;
}

/** A bucket that keeps what was signed for and says it arrived. */
export class FakeBucket implements SpaceUploadBucket {
  private readonly parts = new Map<string, string[]>();
  private made = 0;
  /** How large the one object being uploaded is. */
  bytes = 0;
  createMultipart(key: string): Promise<string> {
    this.parts.set(key, []);
    return Promise.resolve(`multipart-${++this.made}`);
  }
  signPart(key: string, uploadId: string, partNumber: number, md5: string) {
    this.parts.get(key)![partNumber - 1] = md5;
    return Promise.resolve({
      partNumber,
      url: `https://bucket.test/${key}?uploadId=${uploadId}&partNumber=${partNumber}`,
      contentMd5: Buffer.from(md5, 'hex').toString('base64'),
      expiresAt: new Date(Date.now() + 3_600_000).toISOString()
    });
  }
  listParts(key: string) {
    const md5 = this.parts.get(key)!;
    const size = 16_777_216;
    return Promise.resolve(
      md5.map((etag, index) => ({
        partNumber: index + 1,
        etag,
        bytes: Math.min(size, this.bytes - index * size)
      }))
    );
  }
  completeMultipart(key: string) {
    const md5 = this.parts.get(key)!;
    const whole = createHash('md5')
      .update(Buffer.from(md5.join(''), 'hex'))
      .digest('hex');
    return Promise.resolve({ etag: `${whole}-${md5.length}` });
  }
  abortMultipart() {
    return Promise.resolve();
  }
  async head(key: string) {
    const { etag } = await this.completeMultipart(key);
    return { bytes: this.bytes, etag, contentType: 'video/mp4' };
  }
}

/** The service client of an edge function: one function per transaction, as `service_role`. */
export function serviceClient(t: TeamTestDb, reached: string[] = []): ServiceRpcClient {
  return {
    rpc: async (name, args) => {
      const keys = Object.keys(args);
      if (keys.some(key => !/^p_[a-z0-9_]+$/u.test(key))) throw Error('Unexpected argument');
      if (name === 'service_agent_access_call') reached.push(String(args.p_function));
      await t.db.exec('set role service_role');
      try {
        const { rows } = await t.db.query<{ v: unknown }>(
          `select to_jsonb(f) as v from public.${name}(${keys
            .map((key, index) => `${key} => $${index + 1}`)
            .join(', ')}) as f`,
          keys.map(key => args[key])
        );
        return { data: rows[0]?.v ?? null, error: null };
      } catch (error) {
        return { data: null, error: { message: (error as Error).message } };
      } finally {
        await t.db.exec('reset role');
      }
    }
  };
}

export const MODERN = '2026-07-28';
const META = 'io.modelcontextprotocol/';
export const modernMeta = (): Json => ({
  [`${META}protocolVersion`]: MODERN,
  [`${META}clientInfo`]: { name: 'Claude Code', version: '1' },
  [`${META}clientCapabilities`]: {}
});

export async function createAgentSpace(): Promise<AgentSpace> {
  const t = await createTeamTestDb();
  await createUser(t, { id: ANNA, email: 'anna@agent.test', displayName: 'Anna' });
  await createUser(t, { id: BORYS, email: 'borys@agent.test', displayName: 'Borys' });
  await t.root('insert into public.admin_users (user_id) values ($1), ($2)', [ANNA, BORYS]);
  const make = async (owner: string, name: string) =>
    (await t.asUser<{ id: string }>(owner, 'select id from public.create_team($1)', [name]))[0]!.id;
  const home = await make(ANNA, 'Home');
  const other = await make(BORYS, 'Other');
  const onOwnStorage = async (team: string) => {
    const root = randomUUID();
    await t.root('set session_replication_role = replica');
    await t.root(
      `update public.teams set storage_backend = 'r2', storage_pilot = false,
         storage_root_material_id = $2 where id = $1`,
      [team, root]
    );
    await t.root(
      `insert into public.team_materials (id, team_id, name, kind) values ($1, $2, 'Root', 'folder')`,
      [root, team]
    );
    await t.root('set session_replication_role = origin');
    return root;
  };
  const root = await onOwnStorage(home);
  const otherRoot = await onOwnStorage(other);

  const file: AgentSpace['file'] = async (name, folder = root, team = home) => {
    const [id, object] = [randomUUID(), randomUUID()];
    const content = createHash('sha256').update(id).digest('hex');
    await t.root(
      `insert into public.space_objects (id, team_id, content_id, byte_size, content_type, r2_key, state)
       values ($1, $2, $3, 1000, 'video/mp4', $4, 'committed')`,
      [object, team, content, `t/${team}/o/${content}`]
    );
    await t.root(
      `insert into public.team_materials
         (id, team_id, parent_folder_id, name, kind, category, mime_type, size_bytes, space_object_id)
       values ($1, $2, $3, $4, 'file', 'video', 'video/mp4', 1000, $5)`,
      [id, team, folder, name, object]
    );
    return id;
  };
  const catalog: AgentSpace['catalog'] = async (
    name,
    { team, folder, video: source } = { team: home, folder: root, video }
  ) => {
    const op = (
      await t.root<{ v: { operation_id: string } }>(
        `select to_jsonb(op) as v from public.service_start_team_operation($1, $2, 'upload', $3, $3,
           $4, $5, $6, now() + interval '1 hour', null) as op`,
        [team, ANNA, `catalog:${name}`, source, folder, name]
      )
    )[0]!.v.operation_id;
    const feed = (
      await t.root<{ v: { materialId: string } }>(
        'select public.service_commit_space_catalog_feed($1, $2, $3, 1024) as v',
        [op, ANNA, name]
      )
    )[0]!.v.materialId;
    const feedId = createHash('md5').update(name).digest('hex');
    await t.root('select public.service_link_space_catalog_feed($1, $2, $3, null, $4, $5)', [
      team,
      source,
      feed,
      JSON.stringify({
        sourceLink: 'https://offer.test/?s=1',
        productCount: 3,
        sheetUrl: `https://files.test/feeds/${feedId}.csv`,
        videoLink: 'https://files.test/video.mp4',
        settingsSnapshot: {},
        createdBy: ANNA,
        variant: 1,
        feedId,
        feedBytes: 1024
      }),
      ANNA
    ]);
    return feed;
  };
  const dictionary = async (kind: string, value: string) =>
    (
      await t.asUser<{ v: { id: string } }>(
        ANNA,
        'select public.create_launch_dictionary($1, $2, $3, $4) as v',
        [home, kind, value, randomUUID()]
      )
    )[0]!.v.id;
  const offer = await dictionary('offers', 'Glory Casino');
  const buyer = await dictionary('buyers', 'Roman');
  const account = (
    await t.root<{ id: string }>(
      `insert into public.team_accounts (team_id, created_by, name) values ($1, $2, 'Hanna') returning id`,
      [home, ANNA]
    )
  )[0]!.id;
  const agent = (
    await t.root<{ id: string }>(
      `insert into public.team_account_agents (team_id, account_id, created_by, agent_id)
       values ($1, $2, $3, '1234567892') returning id`,
      [home, account, ANNA]
    )
  )[0]!.id;
  const video = await file('TR_1.mp4');

  const reached: string[] = [];
  const service = serviceClient(t, reached);
  const bucket = new FakeBucket();
  const services: ToolServices = {
    bucket: () => bucket,
    links: async () => ({
      environment: 'beta',
      keyVersion: 1,
      key: await importSpaceReadGrantKey(new Uint8Array(32).fill(7)),
      filesOrigin: 'https://files.test'
    }),
    journal: () => Promise.resolve(null),
    build: 'test',
    pause: () => Promise.resolve()
  };
  const post: AgentSpace['post'] = (key, body, headers = {}) =>
    handleMcp(
      new Request('https://soty.test/functions/v1/mcp', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          ...(key === null ? {} : { authorization: `Bearer ${key}` }),
          ...headers
        },
        body: typeof body === 'string' ? body : JSON.stringify(body)
      }),
      {
        allowedOrigins: new Set(['https://soty.test']),
        admit: request => admitKey(request, { service, services, version: '9.9.9' })
      }
    );
  let calls = 0;
  const ask: AgentSpace['ask'] = async (key, tool, args = {}) => {
    const response = await post(
      key,
      {
        jsonrpc: '2.0',
        id: ++calls,
        method: 'tools/call',
        params: { name: tool, arguments: args, _meta: modernMeta() }
      },
      { 'mcp-protocol-version': MODERN, 'mcp-method': 'tools/call', 'mcp-name': tool }
    );
    const body = (await response.json()) as Json;
    const result = body.result as { content: { text: string }[]; isError?: boolean } | undefined;
    return {
      status: response.status,
      body,
      isError: result?.isError === true,
      data: result ? (JSON.parse(result.content[0]!.text) as Json) : {}
    };
  };
  const key: AgentSpace['key'] = async (level = 'write', teams = [home], person = ANNA) =>
    (
      await t.asUser<{ v: { key: string } }>(
        person,
        `select public.create_agent_access('Claude', $1, $2::uuid[], 90) as v`,
        [level, teams]
      )
    )[0]!.v.key;

  return {
    t,
    home,
    root,
    other,
    otherRoot,
    offer,
    buyer,
    account,
    agent,
    video,
    reached,
    service,
    bucket,
    key,
    ask,
    post,
    file,
    catalog
  };
}
