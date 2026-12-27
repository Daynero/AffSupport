/**
 * Tells the database that this build is out: it makes the updater's videos with the length and the
 * end a catalog was created with (20270409100000). When drive-ops, space-storage and team-recovery have
 * all said so, the database puts aside what the build before made ahead (20270409110000); it has no other way
 * to know. Said once in the life of a process, and never in the way of the request.
 */
const RETRY_MS = 60_000;

export type RestitchChoiceFunction = 'drive-ops' | 'space-storage' | 'team-recovery';

export function restitchChoiceBuildNote(
  name: RestitchChoiceFunction,
  now: () => number = Date.now
): (call: (fn: string, args: Record<string, unknown>) => PromiseLike<unknown>) => Promise<void> {
  let said = false;
  let notBefore = 0;
  return async call => {
    if (said || now() < notBefore) return;
    // Taken back below if it fails; until then the requests beside this one stay silent.
    said = true;
    try {
      const answer = await call('service_note_restitch_choice_build', { p_function: name });
      if ((answer as { error?: unknown } | null | undefined)?.error) throw new Error('refused');
    } catch {
      // A database without the migration, or a passing trouble: a later request says it.
      said = false;
      notBefore = now() + RETRY_MS;
    }
  };
}
