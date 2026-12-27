import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { pg_trgm } from '@electric-sql/pglite/contrib/pg_trgm';
import {
  applyMigrationsAfter,
  createTeamTestDb,
  createUser,
  type TeamTestDb
} from './support/team-db';

/**
 * 20261231999000 … 987400 — material tags: the third set of the tag dictionary, the links on
 * files and folders, the move of the colour dots and the old free text into tags, and every
 * read, search and copy path that has to carry them.
 */

const OWNER = '98100000-0000-4000-8000-000000000001';
const EDITOR = '98100000-0000-4000-8000-000000000002';
const VIEWER = '98100000-0000-4000-8000-000000000003';
const STRANGER = '98100000-0000-4000-8000-000000000004';
const BEFORE_MARKS = '20261231999000_material_labels.sql';

async function people(harness: TeamTestDb) {
  for (const [id, name] of [
    [OWNER, 'owner'],
    [EDITOR, 'editor'],
    [VIEWER, 'viewer'],
    [STRANGER, 'stranger']
  ] as const)
    await createUser(harness, { id, email: `${name}@labels.test` });
  await harness.root('insert into public.admin_users (user_id) values ($1)', [OWNER]);
}

async function member(harness: TeamTestDb, teamId: string, userId: string, role: string) {
  await harness.root(
    'insert into public.team_members(team_id,user_id,base_role) values($1,$2,$3)',
    [teamId, userId, role]
  );
}

async function driveSpace(harness: TeamTestDb, name: string, key: string) {
  const [team] = await harness.asUser<{ id: string }>(
    OWNER,
    'select id from public.create_team($1)',
    [name]
  );
  const teamId = team!.id;
  const [credential] = await harness.root<{ id: string }>(
    `insert into private.google_drive_credentials
       (google_permission_id, google_account_email, scope, vault_secret_id, connected_by)
     values ($1, 'owner@labels.test', 'https://www.googleapis.com/auth/drive.file',
             gen_random_uuid(), $2) returning id`,
    [`perm-${key}`, OWNER]
  );
  const [connection] = await harness.root<{ id: string }>(
    `insert into public.team_drive_connections
       (team_id, credential_id, root_folder_id, root_folder_name, drive_kind, state, connected_at)
     values ($1, $2, 'root', 'Root', 'my_drive', 'connected', now()) returning id`,
    [teamId, credential!.id]
  );
  return { teamId, connectionId: connection!.id };
}

interface FileInput {
  name: string;
  kind?: 'file' | 'folder';
  parent?: string;
  tags?: string[];
  color?: string | null;
  transcript?: string | null;
}

let driveCounter = 0;
async function driveFile(
  harness: TeamTestDb,
  space: { teamId: string; connectionId: string },
  input: FileInput
): Promise<string> {
  driveCounter += 1;
  const folder = input.kind === 'folder';
  const [row] = await harness.root<{ id: string }>(
    `insert into public.team_materials
       (team_id, connection_id, drive_file_id, parent_folder_id, name, kind, category, mime_type,
        tags, tag_color, transcript_text, size_bytes, checksum)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9::text[],$10,$11,$12,$13) returning id`,
    [
      space.teamId,
      space.connectionId,
      `drive-${driveCounter}`,
      input.parent ?? 'root',
      input.name,
      folder ? 'folder' : 'file',
      folder ? null : 'video',
      folder ? 'application/vnd.google-apps.folder' : 'video/mp4',
      input.tags ?? [],
      input.color ?? null,
      input.transcript ?? null,
      folder ? null : 100,
      folder ? null : driveCounter.toString(16).padStart(32, '0')
    ]
  );
  return row!.id;
}

async function createLabel(
  harness: TeamTestDb,
  teamId: string,
  name: string,
  scope = 'material',
  actor = OWNER
): Promise<string> {
  const [row] = await harness.asUser<{ id: string }>(
    actor,
    'select (public.create_team_label($1,$2,$3,$4)).id as id',
    [teamId, name, 'red', scope]
  );
  return row!.id;
}

interface SetResult {
  materials: Array<{ id: string; labels: string[] }>;
  skipped: string[];
}

async function setLabels(
  harness: TeamTestDb,
  teamId: string,
  materials: string[],
  add: string[] = [],
  remove: string[] = [],
  actor = OWNER
): Promise<SetResult> {
  const [row] = await harness.asUser<{ result: SetResult }>(
    actor,
    'select public.set_team_material_labels($1,$2::uuid[],$3::uuid[],$4::uuid[]) as result',
    [teamId, materials, add, remove]
  );
  return row!.result;
}

const labelNames = async (harness: TeamTestDb, materialId: string): Promise<string[]> =>
  (
    await harness.root<{ name: string }>(
      `select l.name from public.team_material_label_links k
        join public.team_labels l on l.id = k.label_id
       where k.material_id = $1 order by lower(l.name)`,
      [materialId]
    )
  ).map(row => row.name);

describe('material tags: dictionary, links and access', () => {
  let harness: TeamTestDb;
  let space: { teamId: string; connectionId: string };
  let video: string;
  let folder: string;

  beforeAll(async () => {
    harness = await createTeamTestDb({ extensions: { pg_trgm } });
    await people(harness);
    space = await driveSpace(harness, 'Tags', 'access');
    await member(harness, space.teamId, EDITOR, 'editor');
    await member(harness, space.teamId, VIEWER, 'viewer');
    folder = await driveFile(harness, space, { name: 'Folder', kind: 'folder' });
    video = await driveFile(harness, space, { name: 'clip.mp4' });
  }, 120_000);
  afterAll(async () => harness.close());

  it('keeps the third set apart from task and agent tags, under the same limits', async () => {
    const universal = await createLabel(harness, space.teamId, 'Universal', 'material', EDITOR);
    const task = await createLabel(harness, space.teamId, 'Universal', 'task');
    const list = (scope: string) =>
      harness.asUser<{ id: string; usage_count: number }>(
        VIEWER,
        'select id, usage_count::int from public.list_team_labels($1,$2)',
        [space.teamId, scope]
      );
    expect((await list('material')).map(row => row.id)).toEqual([universal]);
    expect((await list('task')).map(row => row.id)).toEqual([task]);
    expect(await list('agent')).toEqual([]);

    await expect(createLabel(harness, space.teamId, 'universal')).rejects.toThrow('NAME_CONFLICT');
    await expect(createLabel(harness, space.teamId, 'x'.repeat(25))).rejects.toThrow(
      'INVALID_INPUT'
    );
    await expect(createLabel(harness, space.teamId, 'No', 'material', VIEWER)).rejects.toThrow(
      'PERMISSION_DENIED'
    );
    // A material tag is not a task tag, and a task tag is not a material tag.
    const [made] = await harness.asUser<{ id: string }>(
      OWNER,
      'select (public.create_team_task($1,$2)).id as id',
      [space.teamId, 'Task']
    );
    await expect(
      harness.asUser(OWNER, 'select public.attach_team_task_label($1,$2,$3)', [
        space.teamId,
        made!.id,
        universal
      ])
    ).rejects.toThrow('NOT_FOUND');
    await expect(setLabels(harness, space.teamId, [video], [task])).rejects.toThrow('NOT_FOUND');
  });

  it('adds and removes on many files and folders at once, by edit access only', async () => {
    const rare = await createLabel(harness, space.teamId, 'Rare');
    const other = await createLabel(harness, space.teamId, 'Other');
    const missing = '98100000-0000-4000-8000-00000000dead';
    const added = await setLabels(
      harness,
      space.teamId,
      [video, folder, missing, video],
      [rare, other],
      [],
      EDITOR
    );
    expect(added.skipped).toEqual([missing]);
    expect(added.materials).toHaveLength(2);
    for (const row of added.materials) expect(row.labels).toEqual([other, rare]);
    // Again is the same state; removing leaves the other tag.
    await setLabels(harness, space.teamId, [video, folder], [rare]);
    const removed = await setLabels(harness, space.teamId, [folder], [], [other]);
    expect(removed.materials).toEqual([{ id: folder, labels: [rare] }]);

    const [usage] = await harness.asUser<{ n: number }>(
      VIEWER,
      `select usage_count::int as n from public.list_team_labels($1,'material') where id = $2`,
      [space.teamId, rare]
    );
    expect(usage!.n).toBe(2);

    await expect(setLabels(harness, space.teamId, [video], [rare], [], VIEWER)).rejects.toThrow(
      'PERMISSION_DENIED'
    );
    await expect(setLabels(harness, space.teamId, [video], [rare], [], STRANGER)).rejects.toThrow(
      'PERMISSION_DENIED'
    );
    await expect(setLabels(harness, space.teamId, [video])).rejects.toThrow('INVALID_INPUT');
    await expect(setLabels(harness, space.teamId, [], [rare])).rejects.toThrow('INVALID_INPUT');
    await expect(setLabels(harness, space.teamId, [missing], [rare])).rejects.toThrow('NOT_FOUND');
  });

  it('lets the browser read its own space’s links and write none', async () => {
    const count = async (userId: string) => {
      await harness.db.query("select set_config('request.jwt.claim.sub', $1, false)", [userId]);
      await harness.db.exec('set role authenticated');
      try {
        return (
          await harness.db.query<{ n: number }>(
            'select count(label_id)::int as n from public.team_material_label_links'
          )
        ).rows[0]!.n;
      } finally {
        await harness.db.exec('reset role');
      }
    };
    expect(await count(VIEWER)).toBeGreaterThan(0);
    expect(await count(STRANGER)).toBe(0);
    await harness.db.exec('set role authenticated');
    try {
      await expect(harness.db.exec('delete from public.team_material_label_links')).rejects.toThrow(
        'permission denied'
      );
    } finally {
      await harness.db.exec('reset role');
    }
    const [published] = await harness.root<{ n: number }>(
      `select count(*)::int as n from pg_publication_tables
        where pubname = 'supabase_realtime' and tablename = 'team_material_label_links'`
    );
    expect(published!.n).toBe(1);
  });

  it('stays inside the task cleanup fence', async () => {
    const [row] = await harness.root<{ ok: boolean }>(
      'select private.task_cleanup_coverage_verified() as ok'
    );
    expect(row!.ok).toBe(true);
  });

  it('drops the links with the tag or the file', async () => {
    const gone = await createLabel(harness, space.teamId, 'Gone');
    const doomed = await driveFile(harness, space, { name: 'doomed.mp4' });
    const kept = await createLabel(harness, space.teamId, 'Kept');
    await setLabels(harness, space.teamId, [doomed, video], [gone, kept]);
    await harness.asUser(OWNER, 'select public.delete_team_label($1,$2)', [space.teamId, gone]);
    expect(await labelNames(harness, doomed)).toEqual(['Kept']);
    await harness.root('delete from public.team_materials where id = $1', [doomed]);
    const [left] = await harness.root<{ n: number }>(
      'select count(*)::int as n from public.team_material_label_links where material_id = $1',
      [doomed]
    );
    expect(left!.n).toBe(0);
  });

  it('puts the tags on every Drive list', async () => {
    const listed = await driveFile(harness, space, { name: 'listed.mp4' });
    const inFolder = await createLabel(harness, space.teamId, 'Listed');
    await setLabels(harness, space.teamId, [listed, folder], [inFolder]);
    const [page] = await harness.asUser<{ page: { rows: Array<Record<string, unknown>> } }>(
      VIEWER,
      'select public.list_team_folder_page($1) as page',
      [space.teamId]
    );
    const row = (id: string) => page!.page.rows.find(item => item.id === id)!;
    expect(row(listed).labels).toEqual([inFolder]);
    expect(row(listed).tagColor).toBeNull();
    const tree = await harness.asUser<{ id: string; labels: string[] }>(
      VIEWER,
      'select id, labels from public.list_team_folder_tree($1)',
      [space.teamId]
    );
    expect(tree.find(node => node.id === folder)!.labels).toContain(inFolder);
    const materials = await harness.asUser<{ id: string; labels: string[] }>(
      VIEWER,
      'select id, labels from public.list_team_materials($1)',
      [space.teamId]
    );
    expect(materials.find(item => item.id === listed)!.labels).toEqual([inFolder]);
  });

  it('gives a processing result and a Drive duplicate the source’s tags', async () => {
    const source = await driveFile(harness, space, { name: 'source.mp4' });
    const result = await driveFile(harness, space, { name: 'source-small.mp4' });
    const duplicate = await driveFile(harness, space, { name: 'source (2).mp4' });
    const mark = await createLabel(harness, space.teamId, 'Only this');
    await setLabels(harness, space.teamId, [source], [mark]);
    await harness.root(
      `insert into public.team_material_links
         (team_id, source_material_id, derivative_material_id, relation, source_name_snapshot, created_by)
       values ($1,$2,$3,'processed_from','source.mp4',$4)`,
      [space.teamId, source, result, OWNER]
    );
    expect(await labelNames(harness, result)).toEqual(['Only this']);
    await harness.root('select public.service_clone_material_extras($1,$2,$3)', [
      space.teamId,
      source,
      duplicate
    ]);
    expect(await labelNames(harness, duplicate)).toEqual(['Only this']);
  });

  it('finds files by a tag name, narrows by tag and counts them', async () => {
    const banner = await driveFile(harness, space, { name: 'summer banner.mp4' });
    const plain = await driveFile(harness, space, { name: 'winter banner.mp4' });
    const spoken = await driveFile(harness, space, {
      name: 'talk.mp4',
      transcript: 'this is about zebra things'
    });
    const zebra = await createLabel(harness, space.teamId, 'Zebra');
    await setLabels(harness, space.teamId, [banner], [zebra]);
    interface Found {
      items: Array<{ id: string; labels: string[]; matchedIn: string | null }>;
      total: number;
      labelFacets: Array<{ value: string; count: number }>;
      facets: Record<string, unknown>;
    }
    const search = async (query: string | null, filters: Record<string, string[]> = {}) => {
      const [row] = await harness.asUser<{ result: Found }>(
        VIEWER,
        'select public.search_materials($1,$2,$3::jsonb) as result',
        [space.teamId, query, JSON.stringify(filters)]
      );
      return row!.result;
    };

    // The tagged file comes before the one that only mentions the word in its speech.
    const byName = await search('zebra');
    expect(byName.items.map(item => item.id)).toEqual([banner, spoken]);
    expect(byName.items.map(item => item.matchedIn)).toEqual(['tags', 'transcript']);
    expect(byName.items[0]!.labels).toEqual([zebra]);
    expect(byName.labelFacets).toEqual([{ value: zebra, count: 1 }]);
    expect(Object.keys(byName.facets)).not.toContain('label');

    expect((await search('zeb')).items[0]!.id).toBe(banner);
    expect((await search('ebra')).items[0]!.id).toBe(banner);
    expect((await search('banner zebra')).items.map(item => item.id)).toEqual([banner]);
    const without = (await search('banner -zebra')).items.map(item => item.id);
    expect(without).toEqual([plain]);

    const filtered = await search(null, { label: [zebra] });
    expect(filtered.items.map(item => item.id)).toEqual([banner]);
    expect((await search('banner', { label: [zebra] })).total).toBe(1);
    expect((await search(null, { label: [OWNER] })).total).toBe(0);
    await expect(search(null, { label: ['nope'] })).rejects.toThrow('INVALID_INPUT');
    // The colour filter of an open tab still answers.
    expect((await search(null, { marker: ['red'] })).total).toBe(0);
  });
});

describe('material tags: the colour dots and the free text become tags', () => {
  let harness: TeamTestDb;
  let space: { teamId: string; connectionId: string };
  let full: { teamId: string; connectionId: string };
  const ids: Record<string, string> = {};

  beforeAll(async () => {
    harness = await createTeamTestDb({ throughMigration: BEFORE_MARKS });
    await people(harness);
    space = await driveSpace(harness, 'Marks', 'marks');
    ids.red = await driveFile(harness, space, { name: 'red.mp4', color: 'red' });
    ids.folder = await driveFile(harness, space, { name: 'F', kind: 'folder', color: 'yellow' });
    ids.both = await driveFile(harness, space, {
      name: 'both.mp4',
      color: 'grey',
      tags: ['  Universal ', 'червоний', 'A very long mark that does not fit a tag name']
    });
    ids.text = await driveFile(harness, space, { name: 'text.mp4', tags: ['universal'] });
    await createLabel(harness, space.teamId, 'червоний');

    full = await driveSpace(harness, 'Full', 'full');
    for (let index = 0; index < 58; index += 1)
      await createLabel(harness, full.teamId, `held ${index}`);
    ids.blue = await driveFile(harness, full, { name: 'blue.mp4', color: 'blue', tags: ['rare'] });
    ids.popular = await driveFile(harness, full, { name: 'one.mp4', tags: ['popular', 'rare'] });
    await driveFile(harness, full, { name: 'two.mp4', tags: ['popular', 'late'] });
    await applyMigrationsAfter(harness, BEFORE_MARKS);
  }, 120_000);
  afterAll(async () => harness.close());

  it('makes one tag per used colour and per distinct text, and links every marked file', async () => {
    const labels = await harness.root<{ name: string; color: string }>(
      `select name, color from public.team_labels where team_id = $1 and scope = 'material'
        order by lower(name)`,
      [space.teamId]
    );
    expect(labels.map(label => label.name).sort()).toEqual(
      ['A very long mark that do', 'Universal', 'Жовтий', 'Сірий', 'червоний'].sort()
    );
    expect(Object.fromEntries(labels.map(label => [label.name, label.color]))).toMatchObject({
      Жовтий: 'honey',
      Сірий: 'slate'
    });
    // The tag that was already there is used, whatever its case.
    expect(await labelNames(harness, ids.red!)).toEqual(['червоний']);
    expect(await labelNames(harness, ids.folder!)).toEqual(['Жовтий']);
    expect((await labelNames(harness, ids.both!)).sort()).toEqual(
      ['A very long mark that do', 'Universal', 'Сірий', 'червоний'].sort()
    );
    expect(await labelNames(harness, ids.text!)).toEqual(['Universal']);
  });

  it('keeps the columns as they were', async () => {
    const [row] = await harness.root<{ tag_color: string; tags: string[] }>(
      'select tag_color, tags from public.team_materials where id = $1',
      [ids.both]
    );
    expect(row!.tag_color).toBe('grey');
    expect(row!.tags).toHaveLength(3);
  });

  it('stops at sixty, colours first, then the most used text', async () => {
    const names = await harness.root<{ name: string }>(
      `select name from public.team_labels
        where team_id = $1 and scope = 'material' and name not like 'held %'`,
      [full.teamId]
    );
    expect(names.map(row => row.name).sort()).toEqual(['popular', 'Синій'].sort());
    expect(await labelNames(harness, ids.blue!)).toEqual(['Синій']);
    expect(await labelNames(harness, ids.popular!)).toEqual(['popular']);
  });

  it('adds nothing when it runs again, and counts what did not fit', async () => {
    const [row] = await harness.root<{ result: Record<string, number> }>(
      'select private.migrate_material_marks() as result'
    );
    expect(row!.result).toEqual({
      labelsCreated: 0,
      linksCreated: 0,
      textTagsLeft: 2,
      marksLeft: 3
    });
  });
});

describe('material tags in an R2 space and through a space copy', () => {
  // An owner holds one R2 space, so each case starts on its own database.
  let harness: TeamTestDb;

  beforeEach(async () => {
    harness = await createTeamTestDb();
    await people(harness);
    await harness.root(
      'insert into public.storage_r2_pilots(user_id,max_space_bytes) values ($1, 100000)',
      [OWNER]
    );
  }, 120_000);
  afterEach(async () => harness.close());

  const value = async <T>(sql: string, params: unknown[] = []): Promise<T> =>
    (await harness.root<{ v: T }>(`select ${sql} as v`, params))[0]!.v;

  async function upload(teamId: string, content: string, input: Record<string, unknown>) {
    const admitted = await value<{ uploadId: string }>(
      'public.service_admit_space_upload($1, $2::jsonb)',
      [OWNER, JSON.stringify({ teamId, contentId: content, ingress: 'explorer', ...input })]
    );
    await value('public.service_attach_space_upload($1,$2,$3)', [
      admitted.uploadId,
      OWNER,
      `r2-${content.slice(0, 4)}`
    ]);
    await value('public.service_mark_space_upload_completing($1,$2,$3,$4,$5)', [
      admitted.uploadId,
      teamId,
      OWNER,
      content,
      `${'e'.repeat(32)}-1`
    ]);
    return (
      await value<{ id: string }>('public.service_complete_space_upload($1,$2,$3,$4::jsonb)', [
        admitted.uploadId,
        teamId,
        OWNER,
        JSON.stringify({ category: 'video', classificationSource: 'mime', fileExtension: 'mp4' })
      ])
    ).id;
  }

  it('shows them on R2 lists and search, and a copy keeps them', async () => {
    const space = await value<{ teamId: string; rootMaterialId: string }>(
      "public.service_create_r2_space($1,'R2 tags','r2-tags-space-key-0001')",
      [OWNER]
    );
    const mutate = (input: Record<string, unknown>) =>
      value<{ materials: Array<{ id: string }> }>(
        'public.service_mutate_space_materials($1,$2,$3::jsonb)',
        [OWNER, space.teamId, JSON.stringify(input)]
      );
    const folder = (await mutate({ action: 'create_folder', name: 'Folder' })).materials[0]!.id;
    const file = await upload(space.teamId, '1'.repeat(64), {
      parentMaterialId: folder,
      name: 'clip.mp4',
      contentType: 'video/mp4',
      bytes: '100',
      idempotencyKey: 'r2-tags-upload-key-0001',
      category: 'video',
      classificationSource: 'mime',
      fileExtension: 'mp4'
    });
    const mark = await createLabel(harness, space.teamId, 'Rare');
    await setLabels(harness, space.teamId, [folder, file], [mark]);

    const copy = (await mutate({ action: 'copy', materialIds: [file] })).materials[0]!.id;
    expect(copy).not.toBe(file);
    expect(await labelNames(harness, copy)).toEqual(['Rare']);

    const [page] = await harness.asUser<{
      page: { rows: Array<{ id: string; labels: string[] }> };
    }>(OWNER, 'select public.list_team_folder_page($1,$2) as page', [space.teamId, folder]);
    expect(page!.page.rows).toEqual([expect.objectContaining({ id: file, labels: [mark] })]);
    const tree = await harness.asUser<{ id: string; labels: string[] }>(
      OWNER,
      'select id, labels from public.list_team_folder_tree($1)',
      [space.teamId]
    );
    expect(tree).toEqual([{ id: folder, labels: [mark] }]);
    const listed = await harness.asUser<{ id: string; labels: string[] }>(
      OWNER,
      'select id, labels from public.list_team_materials($1,$2)',
      [space.teamId, folder]
    );
    expect(listed).toEqual([{ id: file, labels: [mark] }]);
    const [found] = await harness.asUser<{ result: { total: number } }>(
      OWNER,
      "select public.search_materials($1,'rare') as result",
      [space.teamId]
    );
    expect(found!.result.total).toBe(3);
  });

  it('carries tags and links into the copy of a Drive space', async () => {
    const source = await driveSpace(harness, 'Source', 'copy');
    const folder = await driveFile(harness, source, { name: 'Creatives', kind: 'folder' });
    const [folderRow] = await harness.root<{ drive_file_id: string }>(
      'select drive_file_id from public.team_materials where id = $1',
      [folder]
    );
    const file = await driveFile(harness, source, {
      name: 'clip.mp4',
      parent: folderRow!.drive_file_id
    });
    const mark = await createLabel(harness, source.teamId, 'Rare');
    await setLabels(harness, source.teamId, [folder, file], [mark]);
    const retired = await createLabel(harness, source.teamId, 'Retired');
    await setLabels(harness, source.teamId, [folder, file], [retired]);
    const remove = (label: string) =>
      harness.asUser(OWNER, 'select public.delete_team_label($1,$2)', [source.teamId, label]);
    await remove(retired);
    // The same on a task and on an agent.
    const [task] = await harness.asUser<{ id: string }>(
      OWNER,
      'select id from public.create_team_task($1,$2)',
      [source.teamId, 'Launch']
    );
    const [account] = await harness.asUser<{ id: string }>(
      OWNER,
      'select id from public.create_team_account($1,$2)',
      [source.teamId, 'Account']
    );
    const [agent] = await harness.asUser<{ id: string }>(
      OWNER,
      "select (public.add_team_account_agent($1,$2,$3)->>'id') as id",
      [source.teamId, account!.id, '2002']
    );
    const onTask = await createLabel(harness, source.teamId, 'Done', 'task');
    const onAgent = await createLabel(harness, source.teamId, 'Paid', 'agent');
    await harness.asUser(OWNER, 'select public.attach_team_task_label($1,$2,$3)', [
      source.teamId,
      task!.id,
      onTask
    ]);
    await harness.asUser(OWNER, 'select public.attach_team_agent_label($1,$2,$3)', [
      source.teamId,
      agent!.id,
      onAgent
    ]);
    await remove(onTask);
    await remove(onAgent);
    const late = await createLabel(harness, source.teamId, 'Late', 'task');

    const run = await value<{ runId: string; targetTeamId: string }>(
      "public.service_space_copy_begin($1,$2,'Copy','space-copy-labels-0001')",
      [source.teamId, OWNER]
    );
    const domain = (name: string) =>
      value<{ counts: Record<string, number> }>('public.service_space_copy_domain($1,$2)', [
        run.runId,
        name
      ]);
    for (const name of ['members', 'labels', 'folders', 'accounts', 'tasks', 'launch_setup'])
      await domain(name);
    // Removed once the dictionary is already across: it stays a live tag in the copy, only.
    await remove(late);
    const [owed] = await value<Array<Record<string, string>>>(
      'public.service_space_copy_files($1, null, 10)',
      [run.runId]
    );
    await value('public.service_space_copy_file_begin($1,$2,false)', [run.runId, file]);
    const copied = await upload(run.targetTeamId, '2'.repeat(64), {
      parentMaterialId: owed!.targetParentId,
      name: owed!.name,
      contentType: owed!.contentType,
      bytes: owed!.bytes,
      idempotencyKey: `space-copy:${run.runId}:${file}:1`,
      category: owed!.category,
      classificationSource: 'mime',
      fileExtension: owed!.fileExtension
    });
    await value('public.service_space_copy_bind_file($1,$2,$3,$4::jsonb)', [
      run.runId,
      file,
      copied,
      JSON.stringify({ md5: owed!.md5 })
    ]);
    await value('public.service_space_copy_finish_files($1)', [run.runId]);
    for (const name of ['attachments', 'launches', 'ranks', 'restitch']) await domain(name);
    const final = await domain('finalize');
    expect(final.counts.team_material_label_links).toBe(2);

    expect(await labelNames(harness, copied)).toEqual(['Rare']);
    const verify = await value<{
      source: Record<string, number>;
      target: Record<string, number>;
    }>('public.service_space_copy_verify($1)', [run.runId]);
    expect(verify.source.team_material_label_links).toBe(2);
    expect(verify.target.team_material_label_links).toBe(2);

    // The removed tag travels too, and comes back on the copies of what it was on.
    expect(final.counts.removed_labels).toBe(3);
    expect(verify.source.removed_labels).toBe(4);
    expect(verify.target.removed_labels).toBe(3);
    for (const [scope, name, links] of [
      ['task', 'Done', 'team_task_label_links'],
      ['agent', 'Paid', 'team_agent_labels']
    ] as const) {
      const list = await harness.asUser<{ id: string; name: string; usage_count: number }>(
        OWNER,
        'select id, name, usage_count from public.list_removed_team_labels($1,$2)',
        [run.targetTeamId, scope]
      );
      expect(list.map(row => [row.name, Number(row.usage_count)])).toEqual([[name, 1]]);
      await harness.asUser(OWNER, 'select public.restore_team_label($1,$2)', [
        run.targetTeamId,
        list[0]!.id
      ]);
      expect(
        await harness.root(`select 1 from public.${links} where team_id = $1 and label_id = $2`, [
          run.targetTeamId,
          list[0]!.id
        ])
      ).toHaveLength(1);
    }
    const removed = await harness.asUser<{ id: string; name: string; usage_count: number }>(
      OWNER,
      "select id, name, usage_count from public.list_removed_team_labels($1,'material')",
      [run.targetTeamId]
    );
    expect(removed).toEqual([expect.objectContaining({ name: 'Retired' })]);
    expect(Number(removed[0]!.usage_count)).toBe(2);
    expect(removed[0]!.id).not.toBe(retired);
    await harness.asUser(OWNER, 'select public.restore_team_label($1,$2)', [
      run.targetTeamId,
      removed[0]!.id
    ]);
    expect((await labelNames(harness, copied)).sort()).toEqual(['Rare', 'Retired']);
  });
});
