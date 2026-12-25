import type { SpaceFolderPrepare } from '@video-compressor/shared';
import { FOLDER_COMPUTER } from '../../auth/sign-out-gate';
import { callSpaceFolder, SpaceFolderServerError } from './access';
import { codeOf, connectFolder, prepareFolder } from './program';

/** Somebody else opens the same space at this moment; it is over in a second. */
const BUSY_REPEATS = 3;
const BUSY_PAUSE_MS = 1_000;

export type TurnOnStep = 'prepared' | 'allowed' | 'connected';

/** The server's yes to this computer: until when the pass is good. */
async function mount(
  { team, person }: SpaceFolderPrepare,
  pass: Awaited<ReturnType<typeof prepareFolder>>
): Promise<string> {
  const { installation, hostHash, tokenHash } = pass;
  for (let turn = 0; ; turn += 1) {
    try {
      const answer = (await callSpaceFolder('mount', {
        team,
        installation,
        hostHash,
        tokenHash
      })) as { expiresAt?: unknown; person?: unknown } | null;
      // Another person has signed in meanwhile, in another tab: the pass is not for this one.
      if (answer?.person !== person) throw new SpaceFolderServerError('PERSON_CHANGED', null);
      if (typeof answer.expiresAt !== 'string')
        throw new SpaceFolderServerError('INVALID_RESPONSE', null);
      try {
        localStorage.setItem(FOLDER_COMPUTER, JSON.stringify({ installation, hostHash }));
      } catch {
        // No room to remember it: only the program can then end the folder when the person signs out.
      }
      return answer.expiresAt;
    } catch (error) {
      const code = codeOf(error);
      if (code === 'NO_ANSWER' ? turn >= 1 : code !== 'BUSY' || turn >= BUSY_REPEATS) throw error;
      await new Promise(resolve => window.setTimeout(resolve, BUSY_PAUSE_MS));
    }
  }
}

/** Two tabs of the same space take turns, so that one secret is not made over another. */
async function alone<T>(team: string, run: () => Promise<T>): Promise<T> {
  if (!navigator.locks) return run();
  return navigator.locks.request(`soty-space-folder:${team}`, run);
}

/**
 * Makes the space a folder of this Mac, or gives a new pass to the one that is here: the program
 * makes the secret, the server says yes to its hash, and the program takes the folder in. What
 * comes after is told by the state of the program.
 *
 * `there`: the folder is on this Mac already and its pass works.
 */
export async function turnOn(
  input: { team: string; person: string; space: string },
  onStep: (step: TurnOnStep) => void = () => undefined
): Promise<'connected' | 'there'> {
  const { team, person, space } = input;
  return alone(team, async () => {
    for (let fresh = false; ; fresh = true) {
      let pass;
      try {
        pass = await prepareFolder({ team, person, ...(fresh ? { fresh } : {}) });
      } catch (error) {
        if (codeOf(error) === 'SPACE_FOLDER_CONNECTED') return 'there';
        throw error;
      }
      onStep('prepared');
      let expiresAt;
      try {
        expiresAt = await mount({ team, person }, pass);
      } catch (error) {
        // The hash has been used, by a request whose answer was lost for one: another secret, once.
        if (codeOf(error) === 'TOKEN_USED' && !fresh) continue;
        throw error;
      }
      onStep('allowed');
      await connectFolder({ team, person, space, expiresAt });
      onStep('connected');
      return 'connected';
    }
  });
}
