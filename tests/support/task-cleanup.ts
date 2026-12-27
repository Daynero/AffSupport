import { createUser, type TeamTestDb } from './team-db';

/**
 * The search of 20270408100000 to its end, as its minutes would run it: every file that is due gets
 * a whole pass. Answers what the steps said. A day between two passes is taken as gone.
 */
export async function searchTaskFiles(db: Pick<TeamTestDb, 'root'>): Promise<string[]> {
  await db.root(
    "update private.task_cleanup_passes set started_at = started_at - interval '2 days' where state <> 'running'"
  );
  const answers: string[] = [];
  for (;;) {
    const answer = (
      await db.root<{ answer: string | null }>(
        "select private.task_cleanup_search_step('infinity') answer"
      )
    )[0]!.answer;
    if (answer === null) return answers;
    answers.push(answer);
    if (answers.length > 50) throw new Error(`the search does not end: ${answers.join(' ')}`);
  }
}

const OWNER = 'c9700000-0000-4000-8000-000000000001';
const MONTAGE = 'c9700000-0000-4000-8000-0000000000b1';

/** An R2 space with a folder for the files of its tasks. */
export async function cleanupSpace(db: TeamTestDb) {
  await createUser(db, { id: OWNER, email: 'portions@example.invalid' });
  await db.root('insert into public.admin_users(user_id)values($1)', [OWNER]);
  const team = (
    await db.asUser<{ id: string }>(OWNER, "select id from public.create_team('Portions')")
  )[0]!.id;
  await db.root('set session_replication_role = replica');
  await db.root("update public.teams set storage_backend='r2',storage_pilot=false where id=$1", [
    team
  ]);
  const inside = async (name: string, parent: string | null) =>
    (
      await db.root<{ id: string }>(
        "insert into public.team_materials(team_id,parent_folder_id,name,kind,placement_state)values($1,$2,$3,'folder','ready')returning id",
        [team, parent, name]
      )
    )[0]!.id;
  const root = await inside('Root', null);
  await db.root('update public.teams set storage_root_material_id=$2 where id=$1', [team, root]);
  const folder = await inside('Task attachments', root);
  await db.root('set session_replication_role = origin');

  /** A file of an R2 space that its task brought in and let go of a minute ago. */
  const letGo = async (): Promise<string> => {
    const task = (
      await db.asUser<{ id: string }>(OWNER, "select id from public.create_team_task($1,'Task')", [
        team
      ])
    )[0]!.id;
    const content = (crypto.randomUUID() + crypto.randomUUID()).replaceAll('-', '');
    const object = (
      await db.root<{ id: string }>(
        "insert into public.space_objects(team_id,content_id,byte_size,content_type,r2_key)values($1::uuid,$2::text,7,'video/mp4','t/'||$1::uuid||'/o/'||$2::text)returning id",
        [team, content]
      )
    )[0]!.id;
    const material = (
      await db.root<{ id: string }>(
        "insert into public.team_materials(team_id,name,kind,mime_type,size_bytes,space_object_id,placement_state,parent_folder_id)values($1,'clip.mp4','file','video/mp4',7,$3,'ready',$2)returning id",
        [team, folder, object]
      )
    )[0]!.id;
    await db.root('set session_replication_role = replica');
    await db.root(
      'insert into private.task_owned_uploads(material_id,team_id,task_id,actor_id,upload_operation_id,parent_folder_id)values($1,$2,$5,$3,gen_random_uuid(),$4)',
      [material, team, OWNER, folder, task]
    );
    await db.root(
      "insert into private.task_attachment_cleanup(team_id,task_id,material_id,actor_id,state,not_before)select team_id,task_id,material_id,actor_id,'waiting',now()-interval '1 minute' from private.task_owned_uploads where material_id=$1",
      [material]
    );
    await db.root('set session_replication_role = origin');
    return material;
  };
  /** A project of the Studio that names a file. `at` is the connection of the person who saves it. */
  const montage = (material: string, id = MONTAGE, at: Pick<TeamTestDb, 'root'> = db) =>
    at.root(
      `insert into private.studio_projects(owner_id,team_id,id,tool,summary,data,revision,seq,device)
       values($1,$2,$3,'montage','{}',$4,1,(random()*1e9)::bigint,repeat('d',32))
       on conflict(owner_id,team_id,id) do update set data=excluded.data`,
      [OWNER, team, id, JSON.stringify({ clips: [{ id: material, name: 'clip.mp4' }] })]
    );
  const file = async (material: string) =>
    (
      await db.root<{ lifecycle: string; state: string; reason: string | null; cleared: boolean }>(
        `select m.lifecycle, c.state, c.reason, c.cleared_pass is not null cleared
           from public.team_materials m join private.task_attachment_cleanup c on c.material_id=m.id where m.id=$1`,
        [material]
      )
    )[0]!;
  /** A person puts a file in the trash, or takes it out. */
  const moved = (action: 'trash' | 'restore', material: string, at: Pick<TeamTestDb, 'root'>) =>
    at.root('select public.service_mutate_space_materials($1,$2,$3::jsonb)', [
      OWNER,
      team,
      JSON.stringify({ action, materialIds: [material] })
    ]);
  return { team, letGo, montage, moved, file };
}
