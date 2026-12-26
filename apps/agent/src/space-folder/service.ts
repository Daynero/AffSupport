import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, watch, type FSWatcher } from 'node:fs';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  SPACE_FOLDER_ERRORS,
  parseSpaceFolderBoard,
  parseSpaceFolderPass,
  type SpaceFolderBoard,
  type SpaceFolderCommand,
  type SpaceFolderConnect,
  type SpaceFolderError,
  type SpaceFolderPass,
  type SpaceFolderPrepare
} from '@video-compressor/shared';

/**
 * The agent's side of a space as a folder (packages/shared/src/space-folder.ts).
 *
 * The native host has the folders, their secrets and everything it knows about them; the page has
 * the person. The agent carries words between the two, as files: `asks/<id>.json`, the answer
 * `answers/<id>.json`, and the state `board.json`, which only the host writes. The other side of
 * the exchange is packaging/FolderProvider/App/FolderExchange.swift.
 */
export interface SpaceFolderServiceOptions {
  /** Of this exchange alone, in the support directory. */
  directory: string;
  /** Whether a host that serves folders started this agent. */
  supported: boolean;
  /** `https://…/functions/v1/space-folder`. Never taken from the page. */
  base: string;
  /** The site of Soty; null when this build does not name one. */
  site: string | null;
  /** Whose computer this is now; undefined when this build asks nobody to sign in. */
  person: () => string | null | undefined;
  /** How every question ended: the action and the code, and nothing of what was in it. */
  onAsked?: (action: string, outcome: 'ok' | SpaceFolderError) => void;
  confirmTimeoutMs?: number;
  /** The first pause of `welcome`; each one after it is twice as long. */
  welcomePauseMs?: number;
  pollIntervalMs?: number;
  throttleMs?: number;
}

export class SpaceFolderRefusal extends Error {
  constructor(readonly code: SpaceFolderError) {
    super(code);
  }
}

/** The page waits as long as for the start at sign-in. */
export const SPACE_FOLDER_CONFIRM_TIMEOUT_MS = 6_000;
const POLL_INTERVAL_MS = 100;
const WELCOME_PAUSE_MS = 1_000;
const LONGEST_WELCOME_PAUSE_MS = 60_000;
/** The state changes with every part of a file on its way up. */
const THROTTLE_MS = 500;

type Words = Partial<Omit<SpaceFolderPrepare & SpaceFolderConnect, 'person'>> & {
  base?: string;
  site?: string;
};
type Ask = Words & { person: string; action: 'prepare' | 'connect' | 'signed-in' };

const isError = (value: unknown): value is SpaceFolderError =>
  (SPACE_FOLDER_ERRORS as readonly unknown[]).includes(value);

export class SpaceFolderService {
  private welcoming: NodeJS.Timeout | undefined;
  private welcomes = 0;

  constructor(private readonly options: SpaceFolderServiceOptions) {}

  get supported(): boolean {
    return this.options.supported;
  }

  async prepare(input: SpaceFolderPrepare): Promise<SpaceFolderPass> {
    this.checkPerson(input.person);
    const answer = await this.ask({ ...input, action: 'prepare' });
    const pass = parseSpaceFolderPass(answer.pass);
    if (!pass) throw new SpaceFolderRefusal('SPACE_FOLDER_FAILED');
    return pass;
  }

  async connect(input: SpaceFolderConnect): Promise<void> {
    this.checkPerson(input.person);
    const { base, site } = this.options;
    if (!site) throw new SpaceFolderRefusal('SPACE_FOLDER_UNSUPPORTED');
    const place = `${site.replace(/\/+$/u, '')}/team/${input.team}`;
    await this.ask({ ...input, action: 'connect', base, site: place });
  }

  async command(input: SpaceFolderCommand): Promise<void> {
    // The word that another person's sign-in has taken a folder away is read when the program is theirs.
    if (input.action !== 'close-gone') this.checkPerson(input.person);
    await this.ask(input);
  }

  /**
   * Tells the host whose computer this is now: the folders of everybody else leave. It is said for a
   * person only. That there is nobody is a lost session, and that takes no folder away.
   */
  async announce(): Promise<void> {
    const person = this.options.person();
    if (this.options.supported && person) await this.ask({ person, action: 'signed-in' });
  }

  /**
   * Somebody signs in, or was here when the agent started: `announce` until the host has answered,
   * for until then the folders of the person before stay on this computer. A sign-in may still fail,
   * and one that has not come through when the pauses are at their longest is given up.
   */
  welcome(person: string | null | undefined): void {
    clearTimeout(this.welcoming);
    const turn = (this.welcomes += 1);
    if (!this.options.supported || !person) return;
    const say = async (pause: number): Promise<void> => {
      const isHere = this.options.person() === person;
      if (isHere && (await this.isAnnounced())) return;
      // Somebody else has come meanwhile, or nobody is here any more.
      if (turn !== this.welcomes) return;
      if (isHere || pause < LONGEST_WELCOME_PAUSE_MS) later(pause * 2);
    };
    const later = (wanted: number): void => {
      const pause = Math.min(wanted, LONGEST_WELCOME_PAUSE_MS);
      this.welcoming = setTimeout(() => void say(pause), pause);
      this.welcoming.unref();
    };
    later(this.options.welcomePauseMs ?? WELCOME_PAUSE_MS);
  }

  /** Whether the host has answered, whatever it said. How it ended is told to `onAsked`. */
  private async isAnnounced(): Promise<boolean> {
    try {
      await this.announce();
      return true;
    } catch (error) {
      return error instanceof SpaceFolderRefusal && error.code !== 'SPACE_FOLDER_NO_ANSWER';
    }
  }

  /** null: the host has said nothing that can be read. */
  board(): SpaceFolderBoard | null {
    try {
      const file = path.join(this.options.directory, 'board.json');
      return parseSpaceFolderBoard(JSON.parse(readFileSync(file, 'utf8')) as unknown);
    } catch {
      return null;
    }
  }

  /** Every new state until it is stopped, and none of them sooner than half a second after another. */
  watch(onBoard: (board: SpaceFolderBoard | null) => void): () => void {
    const throttle = this.options.throttleMs ?? THROTTLE_MS;
    let timer: NodeJS.Timeout | undefined;
    let last = JSON.stringify(this.board());
    const look = (): void => {
      timer ??= setTimeout(() => {
        timer = undefined;
        const board = this.board();
        const text = JSON.stringify(board);
        if (text === last) return;
        last = text;
        onBoard(board);
      }, throttle);
    };
    let watcher: FSWatcher | undefined;
    try {
      mkdirSync(this.options.directory, { recursive: true, mode: 0o700 });
      watcher = watch(this.options.directory, look);
      watcher.on('error', () => watcher?.close());
    } catch {
      // Without it the page still gets the state whenever it connects.
    }
    return () => {
      watcher?.close();
      clearTimeout(timer);
    };
  }

  private checkPerson(person: string): void {
    const owner = this.options.person();
    if (owner !== undefined && owner !== person) {
      throw new SpaceFolderRefusal('SPACE_FOLDER_NOT_FOUND');
    }
  }

  private async ask(ask: Ask | SpaceFolderCommand): Promise<Record<string, unknown>> {
    const tell = this.options.onAsked;
    try {
      const answer = await this.exchange(ask);
      tell?.(ask.action, 'ok');
      return answer;
    } catch (error) {
      tell?.(ask.action, error instanceof SpaceFolderRefusal ? error.code : 'SPACE_FOLDER_FAILED');
      throw error;
    }
  }

  private async exchange(ask: Ask | SpaceFolderCommand): Promise<Record<string, unknown>> {
    const id = randomUUID();
    const [question, answer] = ['asks', 'answers'].map(folder =>
      path.join(this.options.directory, folder, `${id}.json`)
    ) as [string, string];
    await mkdir(path.dirname(question), { recursive: true, mode: 0o700 });
    // The host looks for `*.json` and must not find half a file.
    const half = `${question}.tmp`;
    try {
      await writeFile(half, JSON.stringify({ ...ask, id, at: Date.now() }), { mode: 0o600 });
      await rename(half, question);
    } catch (error) {
      await unlink(half).catch(() => undefined);
      throw error;
    }
    const interval = this.options.pollIntervalMs ?? POLL_INTERVAL_MS;
    const end = Date.now() + (this.options.confirmTimeoutMs ?? SPACE_FOLDER_CONFIRM_TIMEOUT_MS);
    for (;;) {
      const text = await readFile(answer, 'utf8').catch(() => null);
      if (text !== null) {
        // There may be hashes in it.
        await unlink(answer).catch(() => undefined);
        return this.read(text);
      }
      if (Date.now() >= end) break;
      await new Promise(done => setTimeout(done, interval));
    }
    // What the page was told has failed must not happen later.
    await unlink(question).catch(() => undefined);
    throw new SpaceFolderRefusal('SPACE_FOLDER_NO_ANSWER');
  }

  private read(text: string): Record<string, unknown> {
    const answer: unknown = JSON.parse(text);
    if (typeof answer !== 'object' || answer === null) {
      throw new SpaceFolderRefusal('SPACE_FOLDER_FAILED');
    }
    const fields = answer as Record<string, unknown>;
    if (fields.error === undefined) return fields;
    throw new SpaceFolderRefusal(isError(fields.error) ? fields.error : 'SPACE_FOLDER_FAILED');
  }
}
