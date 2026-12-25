import type { SupabaseClient } from '@supabase/supabase-js';

/**
 * What may stand between «Вийти» and the end of the session: a folder of a space on this Mac may
 * still hold files that are nowhere else. Asked before anything of the session is taken down, and
 * only when a person signs out by themselves: a session that is lost asks nothing.
 */
type SignOutGate = (person: string) => Promise<boolean>;

/**
 * In the browser's storage since the first folder here: what the server knows this computer by. It is
 * the same for whoever signs in, and the server ends only the folders of the one who signs out.
 */
export const FOLDER_COMPUTER = 'soty.folder-computer';

let gate: SignOutGate | null = null;
let ending: Promise<unknown> | null = null;

export function registerSignOutGate(next: SignOutGate): () => void {
  gate = next;
  return () => {
    if (gate === next) gate = null;
  };
}

/** `null` when nothing stands in the way; else its answer, `false` for «stay». A gate that broke is open. */
export function signOutGate(person: string | undefined): Promise<boolean> | null {
  return gate && person ? gate(person).catch(() => true) : null;
}

/**
 * The server ends the folders of whoever signs out on this computer, and the program there hears so to
 * its next request, however silent it is to the page. Asked while the session is still good, by signing
 * out itself: the question above may never have been loaded. Nobody waits for it longer than `ms`, and a
 * second press waits for the first one.
 */
export function endFolders(
  client: Pick<SupabaseClient, 'functions'>,
  ms: number
): Promise<unknown> {
  const ask = async () => {
    const computer = localStorage.getItem(FOLDER_COMPUTER);
    if (!computer) return;
    const body = JSON.parse(computer) as Record<string, unknown>;
    await client.functions.invoke('space-folder/sign-out', { body });
  };
  return (ending ??= Promise.race([
    ask().catch(() => undefined),
    new Promise(resolve => setTimeout(resolve, ms))
  ]).finally(() => {
    ending = null;
  }));
}
