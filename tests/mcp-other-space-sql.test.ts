import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ANNA, BORYS, createAgentSpace, type AgentSpace, type Json } from './support/agent-access';

/**
 * What a key does not open stays closed all the way down (soty-mcp). Anna runs both spaces, so her
 * own rights would let every one of these through: only the key, which opens Home alone, stands in
 * the way. The things of the other space are real ones, made through a key of that space.
 */
let s: AgentSpace;
let key: string;
let there: Record<
  | 'folder'
  | 'video'
  | 'catalog'
  | 'trashed'
  | 'launch'
  | 'task'
  | 'account'
  | 'adAccount'
  | 'upload',
  string
>;

/** What the database says of a thing that is not there; the same is asked of a thing that is. */
const REFUSED =
  /^(NOT_FOUND|PERMISSION_DENIED|ACCESS_[A-Z_]+|LAUNCH_NOT_FOUND|TASK_NOT_FOUND|SOURCE_CHANGED|INVALID_INPUT)$/u;
const list = (value: unknown) => value as Json[];
const today = new Date().toISOString().slice(0, 10);
const id = () => ({ request_id: randomUUID() });
const md5 = createHash('md5').update('part').digest('hex');
const settings = (over: Json = {}): Json => ({
  offer: 'Glory Casino',
  buyer: 'Roman',
  ad_account: 'Hanna-892',
  creatives: ['TR_1.mp4'],
  url: 'https://offer.test/click',
  method: 'other',
  campaigns: 1,
  ads: 1,
  budget_mode: 'single',
  max_budget: 50,
  ...over
});

/** One fingerprint for each table that holds a row of the space. */
async function state(team: string): Promise<Json> {
  const tables = await s.t.root<{ name: string }>(
    `select format('%I.%I', n.nspname, c.relname) as name
       from pg_attribute a join pg_class c on c.oid = a.attrelid
       join pg_namespace n on n.oid = c.relnamespace
      where a.attname = 'team_id' and not a.attisdropped and c.relkind = 'r'
        and n.nspname in ('public', 'private') order by 1`
  );
  const found: Json = {};
  for (const { name } of tables) {
    const [row] = await s.t.root<{ v: string | null }>(
      `select md5(string_agg(r::text, '' order by r::text)) as v from ${name} r
        where team_id::text = $1`,
      [team]
    );
    if (row!.v) found[name] = row!.v;
  }
  return found;
}

beforeAll(async () => {
  s = await createAgentSpace();
  await s.t.root(
    `insert into public.team_members (team_id, user_id, base_role) values ($1, $2, 'admin')`,
    [s.other, ANNA]
  );
  const inside = await s.key('write', [s.other]);
  const made = async (tool: string, args: Json) => {
    const answer = await s.ask(inside, tool, { ...args, ...id() });
    expect(answer.isError, `${tool} ${JSON.stringify(answer.data)}`).toBe(false);
    return answer.data;
  };
  const folder = list(
    (await made('change_files', { action: 'create_folder', name: 'Strange folder' })).files
  )[0]!.id as string;
  const video = await s.file('Strange.mp4', folder, s.other);
  const trashed = await s.file('Strange old.mp4', s.otherRoot, s.other);
  const trash = { action: 'trash', files: [trashed] };
  await made('change_files', { ...trash, confirm: (await made('change_files', trash)).confirm });
  await made('edit_dictionary', { list: 'offers', action: 'add', name: 'Strange offer' });
  s.bucket.bytes = 500;
  const account = (await made('save_account', { action: 'create', name: 'Strange account' }))
    .account as string;
  await made('save_account', { action: 'add_ad_account', account, agent_id: '9988776655' });
  there = {
    folder,
    video,
    catalog: await s.catalog('Strange_catalog', { team: s.other, folder, video }),
    trashed,
    account,
    launch: (await made('create_launch', { offer: 'Strange offer' })).launch as string,
    task: (await made('save_task', { title: 'Strange task', add_files: [video] })).task as string,
    upload: (
      await made('upload_file', {
        name: 'Strange new.mp4',
        bytes: 500,
        md5: [md5],
        content_type: 'video/mp4'
      })
    ).upload as string,
    adAccount: (
      await s.t.root<{ id: string }>(
        'select id from public.team_account_agents where team_id = $1',
        [s.other]
      )
    )[0]!.id
  };
  for (const [name, value] of Object.entries(there))
    expect(value, name).toMatch(/^[0-9a-f-]{36}$/u);
}, 240_000);
afterAll(() => s?.t.close());
beforeEach(async () => {
  await s.t.root('delete from private.agent_access_keys');
  key = await s.key();
});

describe('the things of a space the key does not open', () => {
  it('are found by no tool, by their own id, and stay as they were', async () => {
    const before = await state(s.other);
    expect(Object.keys(before).length).toBeGreaterThan(8);
    expect((await s.ask(key, 'find_files', { folder: there.folder })).data).toMatchObject({
      files: []
    });
    const { folder, video, catalog, trashed, launch, task, account, adAccount, upload } = there;
    const { id: ownTask } = (
      await s.t.asUser<{ id: string }>(
        ANNA,
        `select id from public.create_team_task_once($1, $2, 'Ours')`,
        [s.home, randomUUID()]
      )
    )[0]!;
    for (const [tool, args] of [
      ['get_file_link', { file: video }],
      ['describe_file', { file: video, note: 'x', ...id() }],
      ['change_files', { action: 'rename', files: [video], name: 'x.mp4', ...id() }],
      ['change_files', { action: 'move', files: [video], to_folder: 'root', ...id() }],
      ['change_files', { action: 'copy', files: [video], to_folder: 'root', ...id() }],
      ['change_files', { action: 'move', files: [s.video], to_folder: folder, ...id() }],
      ['change_files', { action: 'create_folder', name: 'x', to_folder: folder, ...id() }],
      ['change_files', { action: 'trash', files: [folder], ...id() }],
      ['change_files', { action: 'restore', files: [trashed], ...id() }],
      [
        'upload_file',
        { name: 'x.mp4', bytes: 500, md5: [md5], content_type: 'video/mp4', folder, ...id() }
      ],
      ['finish_upload', { upload }],
      ['get_launch', { launch }],
      ['update_launch', { launch, ads: 2, ...id() }],
      ['copy_launch', { launch, ...id() }],
      ['generate_launches', { launches: [launch], ...id() }],
      ['cancel_generation', { launch, ...id() }],
      ['archive_launch', { launch, ...id() }],
      ['create_launch', { ...settings({ creatives: [video] }), ...id() }],
      ['get_task', { task }],
      ['save_task', { task, title: 'x', ...id() }],
      ['save_task', { title: 'x', add_files: [video], ...id() }],
      ['save_task', { task: ownTask, add_files: [video], ...id() }],
      ['update_catalogs', { action: 'now', catalogs: [catalog], ...id() }],
      ['update_catalogs', { action: 'schedule', catalogs: [catalog], every: '6h', ...id() }],
      ['save_account', { action: 'rename', account, name: 'x', ...id() }],
      ['save_account', { action: 'archive', account, ...id() }],
      ['save_account', { action: 'add_ad_account', account, agent_id: '1122334455', ...id() }],
      ['set_finance', { ad_account: adAccount, date: today, metric: 'spend', amount: '1', ...id() }]
    ] as [string, Json][]) {
      const answer = await s.ask(key, tool, args);
      const said = `${tool} ${JSON.stringify([args, answer.data])}`;
      expect(answer.isError, said).toBe(true);
      // Refused for what it names, not for how the call was written.
      expect(answer.data.error, said).not.toBe('INVALID_ARGUMENTS');
      expect(JSON.stringify(answer.data), said).not.toMatch(/Strange|9988776655/u);
    }
    expect(await state(s.other)).toEqual(before);
  });

  it('are refused by the functions of the database as well, whatever a tool would ask', async () => {
    const before = await state(s.other);
    const { folder, video, catalog, trashed, launch, task, account, adAccount, upload } = there;
    const sha = createHash('sha256').update(key).digest('hex');
    const open = async (level: 'read' | 'write') => {
      const { data } = await s.service.rpc('service_agent_access_begin', {
        p_key: sha,
        p_tool: 'probe',
        p_level: level,
        p_team: s.home,
        p_request: level === 'write' ? randomUUID() : null,
        p_args_sha256: level === 'write' ? sha : null
      });
      return (data as Json).call as string;
    };
    const calls = { read: await open('read'), write: await open('write') };
    const files = (action: string, over: Json): Json => ({
      p_input: { action, materialIds: [video], expectedRevisions: {}, ...over }
    });
    const start = { p_launch: launch, p_expected_version: '1', p_digest: sha, p_config: {} };
    const version = { p_expected_version: '1', p_key: randomUUID() };
    const own = { p_upload: upload };
    for (const [level, name, args] of [
      ['write', 'service_mutate_space_materials', files('rename', { name: 'x.mp4' })],
      ['write', 'service_mutate_space_materials', files('move', { targetFolderId: s.root })],
      ['write', 'service_mutate_space_materials', files('copy', { targetFolderId: s.root })],
      [
        'write',
        'service_mutate_space_materials',
        files('move', { materialIds: [s.video], targetFolderId: folder })
      ],
      ['write', 'service_mutate_space_materials', files('trash', { materialIds: [folder] })],
      ['write', 'service_mutate_space_materials', files('restore', { materialIds: [trashed] })],
      ['write', 'space_share_link_get_or_create', { p_material: video }],
      ['write', 'update_material_metadata', { p_material: video, p_patch: { note: 'x' } }],
      [
        'write',
        'service_admit_space_upload',
        {
          p_input: {
            teamId: s.home,
            parentMaterialId: folder,
            name: 'x.mp4',
            contentType: 'video/mp4',
            bytes: '500',
            contentId: sha,
            ingress: 'explorer',
            idempotencyKey: randomUUID()
          }
        }
      ],
      ['write', 'service_attach_space_upload', { ...own, p_r2_upload_id: 'x' }],
      ['write', 'service_space_upload_session', own],
      [
        'write',
        'service_mark_space_upload_completing',
        { ...own, p_content_id: sha, p_object_etag: `${md5}-1` }
      ],
      ['write', 'service_complete_space_upload', { ...own, p_input: { category: 'video' } }],
      ['read', 'get_launch', { p_launch: launch }],
      [
        'write',
        'copy_launch',
        { ...version, p_source: launch, p_revision: null, p_timezone: 'UTC' }
      ],
      ['write', 'archive_launch', { ...version, p_launch: launch }],
      [
        'write',
        'service_accept_launch_generation',
        { ...start, p_key: randomUUID(), p_sources: {}, p_preview: {} }
      ],
      [
        'write',
        'service_accept_launch_catalog_video_generation',
        {
          ...start,
          p_config: { method: 'catalog', catalog: { catalogVideoProtocolVersion: 1 } },
          p_key: randomUUID(),
          p_sources: {},
          p_preview: {},
          p_video: {}
        }
      ],
      ['write', 'service_initial_catalog_video_context', { p_source: video }],
      ['read', 'get_team_task', { p_task: task }],
      ['write', 'attach_team_task_materials', { p_task: task, p_materials: [s.video] }],
      [
        'write',
        'create_team_task_once',
        { p_request: randomUUID(), p_title: 'x', p_initial_material: video }
      ],
      ['write', 'run_team_catalog_update_now', { p_catalogs: [catalog] }],
      ['write', 'set_team_catalog_update_interval', { p_catalogs: [catalog], p_interval: '6h' }],
      ['write', 'rename_team_account', { p_account: account, p_name: 'x' }],
      ['write', 'add_team_account_agent', { p_account: account, p_agent_id: '1122334455' }],
      [
        'write',
        'set_team_agent_finance_value',
        {
          p_agent: adAccount,
          p_date: today,
          p_metric: 'spend',
          p_value: '1',
          p_expected_version: '0',
          p_timezone: 'UTC',
          p_request_id: randomUUID()
        }
      ]
    ] as ['read' | 'write', string, Json][]) {
      const team = name === 'service_admit_space_upload' || name.includes('attach_space_upload');
      const answer = async (over: Json) => {
        const { data, error } = await s.service.rpc('service_agent_access_call', {
          p_key: sha,
          p_call: calls[level],
          p_function: name,
          p_args: team ? over : { p_team: s.home, ...over }
        });
        return { data, error: error?.message };
      };
      const theirs = await answer(args);
      const said = `${name} ${JSON.stringify([args, theirs])}`;
      expect(theirs.error, said).toMatch(REFUSED);
      expect(JSON.stringify(theirs), said).not.toMatch(/Strange|9988776655/u);
      // Not told apart from a thing that is nowhere: the answer does not say that it is there.
      let nowhere = JSON.stringify(args);
      for (const known of Object.values(there)) nowhere = nowhere.replaceAll(known, randomUUID());
      expect(nowhere, said).not.toBe(JSON.stringify(args));
      expect(await answer(JSON.parse(nowhere) as Json), said).toEqual(theirs);
    }
    // A question about somebody else's things has an empty answer.
    for (const [name, args] of [
      ['search_materials', { p_parent_folder_id: folder, p_recursive: true }],
      ['list_team_folder_page', { p_parent_folder_id: folder }],
      ['space_deletion_effect', { p_ids: [folder, video] }],
      ['service_read_space_materials', { p_ids: [video] }],
      ['get_team_accounts_overview', { p_from: today, p_to: today, p_timezone: 'UTC' }]
    ] as [string, Json][]) {
      const { data, error } = await s.service.rpc('service_agent_access_call', {
        p_key: sha,
        p_call: calls.read,
        p_function: name,
        p_args: { p_team: s.home, ...args }
      });
      expect(JSON.stringify([data, error]), name).not.toMatch(
        new RegExp(`Strange|9988776655|${video}|${adAccount}`, 'u')
      );
    }
    expect(await state(s.other)).toEqual(before);
  });

  it('are not started or named by a Launch of this space that points at them', async () => {
    const made = await s.ask(key, 'create_launch', { ...settings(), ...id() });
    expect(made.data, JSON.stringify(made.data)).toMatchObject({ ready_to_generate: true });
    const launch = made.data.launch as string;
    const [changed] = await s.t.root<{ config: string }>(
      `update public.team_launches
          set draft_config = replace(draft_config::text, $2, $3)::jsonb
        where id = $1 returning draft_config::text as config`,
      [launch, s.video, there.video]
    );
    expect(changed!.config).toContain(there.video);
    const seen = await s.ask(key, 'get_launch', { launch });
    const started = await s.ask(key, 'generate_launches', { launches: [launch], ...id() });
    expect(started.data).toMatchObject({ started: 0 });
    expect(JSON.stringify([seen.data, started.data])).not.toContain('Strange');
  });
});

it('changes the videos of a catalog only from files of its own space', async () => {
  await s.t.root(
    `insert into public.team_restitch_defaults (team_id, operation, start_image_ids, configured)
     values ($1, 'restitch', array[gen_random_uuid()], true)`,
    [s.home]
  );
  await s.t.root(
    `insert into private.team_recovery_delegations
       (team_id, actor_id, installation_id, refresh_hash, last_claim_at)
     values ($1, $2, gen_random_uuid(), sha256('x'), now())`,
    [s.home, ANNA]
  );
  const setsAfterUpdate = async (name: string, video: string) => {
    const catalog = await s.catalog(name);
    // No tool writes this; it stands here to show that an update does not take it on trust.
    await s.t.root(
      `update public.team_product_catalogs set settings_snapshot = $2 where material_id = $1`,
      [
        catalog,
        JSON.stringify({ _catalogCreatives: [{ materialId: video, kind: 'video', alias: 'A' }] })
      ]
    );
    await s.t.root(
      `update public.team_catalog_update_profiles set restitch = true, video_variant_count = 2
        where catalog_material_id = $1`,
      [catalog]
    );
    const asked = await s.ask(key, 'update_catalogs', {
      action: 'now',
      catalogs: [catalog],
      ...id()
    });
    expect(asked.data, JSON.stringify(asked.data)).toMatchObject({ done: true, asked: 1 });
    const wanted = await s.t.root<{ v: boolean }>(
      'select private.catalog_r2_round_sets_wanted($1) as v',
      [catalog]
    );
    expect(wanted, name).toEqual([{ v: true }]);
    await s.t.root('select private.queue_catalog_r2_round_sets($1)', [catalog]);
    return (
      await s.t.root<{ v: string }>(
        `select source_material_id as v from private.space_catalog_variant_sets
          where round_catalog_id = $1`,
        [catalog]
      )
    ).map(row => row.v);
  };
  expect(await setsAfterUpdate('Own_catalog', s.video)).toEqual([s.video]);
  expect(await setsAfterUpdate('Pointing_catalog', there.video)).toEqual([]);
});

it('keeps the inner steps of a catalog update out of reach of every role of the API', async () => {
  const open = await s.t.root(
    `select p.proname, r.rolname from pg_proc p
       cross join pg_roles r
      where p.pronamespace = 'private'::regnamespace
        and p.proname in ('settle_catalog_restitch', 'catalog_r2_round_segments',
          'catalog_r2_round_actor', 'catalog_restitch_settings', 'catalog_r2_round_output_used',
          'note_catalog_r2_round_video_kept', 'space_catalog_variant_progress',
          'queue_catalog_r2_round_sets', 'catalog_r2_round_sets_wanted')
        and r.rolname in ('anon', 'authenticated', 'service_role')
        and has_function_privilege(r.oid, p.oid, 'execute')`
  );
  expect(open).toEqual([]);
});

it('shows a person who does not work with Launches and money none of them', async () => {
  const made = await s.ask(key, 'create_launch', { ...settings(), ...id() });
  const launch = made.data.launch as string;
  await s.t.root(
    `insert into public.team_members (team_id, user_id, base_role) values ($1, $2, 'editor')`,
    [s.home, BORYS]
  );
  await s.t.asUser(ANNA, 'select public.set_member_duty($1, $2, $3)', [s.home, BORYS, 'content']);
  const theirs = await s.key('write', [s.home], BORYS);
  const read = async (tool: string, args: Json = {}) => (await s.ask(theirs, tool, args)).data;
  expect(await read('get_space')).toMatchObject({ offers: [], buyers: [], ad_accounts: [] });
  expect(await read('list_launches')).toMatchObject({ launches: [] });
  expect(await read('list_accounts')).toMatchObject({ accounts: [] });
  expect(await read('finance_report', { from: today, to: today })).toMatchObject({
    ad_accounts: []
  });
  const before = await state(s.home);
  for (const [tool, args] of [
    ['get_launch', { launch }],
    ['update_launch', { launch, ads: 2, ...id() }],
    ['copy_launch', { launch, ...id() }],
    ['generate_launches', { launches: [launch], ...id() }],
    ['create_launch', { ...settings(), ...id() }],
    ['save_account', { action: 'create', name: 'x', ...id() }],
    ['set_finance', { ad_account: s.agent, date: today, metric: 'spend', amount: '1', ...id() }]
  ] as [string, Json][]) {
    const answer = await s.ask(theirs, tool, args);
    expect(answer.isError, `${tool} ${JSON.stringify(answer.data)}`).toBe(true);
    expect(answer.data.error, tool).not.toBe('INVALID_ARGUMENTS');
    expect(JSON.stringify(answer.data), tool).not.toMatch(/Hanna|1234567892/u);
  }
  // The journal of the agents grows with each refusal; nothing else of the space does.
  const after = await state(s.home);
  for (const name of Object.keys(after))
    if (!/agent_access|audit/u.test(name)) expect(after[name], name).toBe(before[name]);
});
