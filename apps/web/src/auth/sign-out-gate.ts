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
