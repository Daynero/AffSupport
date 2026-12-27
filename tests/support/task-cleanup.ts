import type { TeamTestDb } from './team-db';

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
