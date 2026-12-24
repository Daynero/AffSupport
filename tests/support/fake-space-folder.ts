import { FunctionsHttpError } from '@supabase/supabase-js';
import { act } from '@testing-library/react';
import { useEffect, useRef } from 'react';
import {
  parseSpaceFolderCommand,
  parseSpaceFolderConnect,
  parseSpaceFolderPrepare,
  SPACE_FOLDER_CHANNEL,
  SPACE_FOLDER_ROUTES,
  type SpaceFolder,
  type SpaceFolderAside,
  type SpaceFolderCommand,
  type SpaceFolderFailure,
  type SpaceFolderNotice,
  type SpaceFolderPrepare
} from '../../packages/shared/src/index.js';

/**
 * The other side of the contract (`packages/shared/src/space-folder.ts`), for the page's tests: a
 * program on a Mac that serves folders, and the two answers of the server. Every request of the page
 * goes through the parsers the real program uses, so one it would refuse is refused here too.
 */

export const GB = 1_000_000_000;

const withProblem = (files: SpaceFolder['files']) => files.filter(file => file.problem).length;

export function aFolder(of: SpaceFolderPrepare, about: Partial<SpaceFolder> = {}): SpaceFolder {
  return {
    team: of.team,
    person: of.person,
    name: 'Soty – Простір',
    phase: 'on',
    listed: 40,
    total: 40,
    connection: 'good',
    since: Date.now(),
    unsent: 0,
    problems: withProblem(about.files ?? []),
    files: [],
    storage: {
      used: 12 * GB,
      kept: 3 * GB,
      free: 200 * GB,
      space: 64 * GB,
      limit: 'auto',
      whole: false,
      refused: null
    },
    power: false,
    questions: [],
    notices: [],
    ...about
  };
}

export class FakeProgram {
  folders: SpaceFolder[] = [];
  aside: SpaceFolderAside[] = [];
  failed: { team: string; person: string; why: SpaceFolderFailure } | null = null;
  /** What the page asked, in order. */
  readonly prepared: SpaceFolderPrepare[] = [];
  readonly connected: unknown[] = [];
  readonly commands: SpaceFolderCommand[] = [];
  /** The code the next request of this name is refused with: a route's or an action's. */
  readonly refuses = new Map<string, string>();
  /** What becomes of a folder that was taken in. */
  takes: 'enable' | 'on' | 'nothing' | SpaceFolderFailure = 'enable';
  /** It carries a command out and tells of it; off, a test tells the state by itself. */
  acts = true;
  /** It has said nothing yet. */
  silent = false;
  /** Holds back the answer to `connect`, not what it does: the board may be ahead of the answer. */
  answersAfter: Promise<void> | null = null;
  private readonly listeners = new Set<(event: unknown) => void>();

  asked(action: SpaceFolderCommand['action']) {
    return this.commands.filter(command => command.action === action);
  }

  listen(channel: string | undefined, listener: (event: unknown) => void): () => void {
    if (channel !== SPACE_FOLDER_CHANNEL) return () => undefined;
    this.listeners.add(listener);
    // A new listener is told how things stand, as the agent's stream does.
    queueMicrotask(() => {
      if (!this.silent && this.listeners.has(listener)) act(() => listener(this.board()));
    });
    return () => void this.listeners.delete(listener);
  }

  speak() {
    this.silent = false;
    act(() => this.listeners.forEach(listener => listener(this.board())));
  }

  /** The folder is otherwise now, and the page is told. */
  goes(about: Partial<SpaceFolder>) {
    const counted = about.files ? { problems: withProblem(about.files) } : {};
    this.folders = this.folders.map((folder, at) =>
      at ? folder : { ...folder, ...counted, ...about }
    );
    this.speak();
  }

  leaves() {
    this.folders = [];
    this.speak();
  }

  async request(route: string, body: unknown): Promise<unknown> {
    if (route === SPACE_FOLDER_ROUTES.prepare) return this.prepare(body);
    if (route === SPACE_FOLDER_ROUTES.connect) {
      const answer = this.connect(body);
      if (this.answersAfter) await this.answersAfter;
      return answer;
    }
    if (route === SPACE_FOLDER_ROUTES.command) return this.command(body);
    throw new Error(`NOT_A_ROUTE ${route}`);
  }

  private board() {
    const { folders, aside, failed } = this;
    return JSON.parse(JSON.stringify({ version: 1, folders, aside, failed })) as unknown;
  }

  private refuse(name: string) {
    const code = this.refuses.get(name);
    if (!code) return;
    this.refuses.delete(name);
    throw new Error(code);
  }

  private prepare(body: unknown) {
    const input = parseSpaceFolderPrepare(body);
    if (!input) throw new Error('SPACE_FOLDER_INVALID');
    this.prepared.push(input);
    this.refuse('prepare');
    const here = this.folders.find(folder => folder.team === input.team);
    if (here?.person === input.person && here.connection !== 'sign-in')
      throw new Error('SPACE_FOLDER_CONNECTED');
    this.failed = null;
    return {
      installation: 'mac-0001',
      hostHash: 'a'.repeat(64),
      tokenHash: (input.fresh ? 'c' : 'b').repeat(64)
    };
  }

  private connect(body: unknown) {
    const input = parseSpaceFolderConnect(body);
    if (!input) throw new Error('SPACE_FOLDER_INVALID');
    this.connected.push(input);
    this.refuse('connect');
    const here = this.folders.find(folder => folder.team === input.team);
    if (here) this.goes({ connection: 'good' });
    else if (this.takes === 'enable' || this.takes === 'on') {
      this.folders = [aFolder(input, { phase: this.takes, listed: 0, total: null })];
      this.speak();
    } else if (this.takes !== 'nothing') {
      this.failed = { team: input.team, person: input.person, why: this.takes };
      this.speak();
    }
    return { ok: true };
  }

  private command(body: unknown) {
    const command = parseSpaceFolderCommand(body);
    if (!command) throw new Error('SPACE_FOLDER_INVALID');
    this.commands.push(command);
    this.refuse(command.action);
    if (this.acts) this.carry(command);
    return { ok: true };
  }

  private carry(command: SpaceFolderCommand) {
    const folder = this.folders[0];
    if (command.action === 'sign-out') {
      this.leaves();
      return;
    }
    if (!folder) return;
    switch (command.action) {
      case 'answer': {
        const { group, shown } = command;
        this.goes({
          questions: folder.questions.filter(one => one.group !== group || one.files !== shown)
        });
        break;
      }
      case 'dismiss':
        this.goes({
          notices: folder.notices
            .map((notice): SpaceFolderNotice =>
              notice.kind !== command.kind
                ? notice
                : {
                    ...notice,
                    entries: notice.entries.filter(
                      entry => command.item !== undefined && entry.item !== command.item
                    )
                  }
            )
            .filter(notice => notice.entries.length > 0)
        });
        break;
      case 'limit':
        this.goes({ storage: { ...folder.storage, limit: command.limit, refused: null } });
        break;
      case 'keep-whole':
        this.goes({ storage: { ...folder.storage, whole: command.on, refused: null } });
        break;
      case 'free-up':
        this.goes({ storage: { ...folder.storage, used: folder.storage.kept } });
        break;
      case 'stay':
        this.goes({ phase: 'on' });
        break;
      case 'turn-off':
        if (command.when === 'sent' && folder.unsent > 0) this.goes({ phase: 'waiting' });
        else {
          if (folder.unsent)
            this.aside = [{ team: folder.team, person: folder.person, files: folder.unsent }];
          this.leaves();
        }
        break;
    }
  }
}

export class FakeServer {
  /** The answer to `/available`; an error is no answer at all. */
  folder: unknown = 'available';
  /** The code the next `/mount` or `/sign-out` is refused with. */
  readonly refuses: { code: string; status: number }[] = [];
  asked = 0;
  readonly mounts: Record<string, unknown>[] = [];
  readonly signOuts: Record<string, unknown>[] = [];
  /** Holds back the answer to `/sign-out`. */
  answersAfter: Promise<void> | null = null;

  constructor(readonly person: string) {}

  readonly invoke = async (path: string, { body }: { body: Record<string, unknown> }) => {
    if (path === 'space-folder/available') {
      this.asked += 1;
      if (this.folder instanceof Error) return { data: null, error: this.folder };
      return { data: { folder: this.folder }, error: null };
    }
    const leaving = path === 'space-folder/sign-out';
    if (!leaving && path !== 'space-folder/mount') throw new Error(`NOT_A_PATH ${path}`);
    (leaving ? this.signOuts : this.mounts).push(body);
    if (leaving && this.answersAfter) await this.answersAfter;
    const no = this.refuses.shift();
    if (no)
      return {
        data: null,
        error: new FunctionsHttpError(
          new Response(JSON.stringify({ error: no.code }), { status: no.status })
        )
      };
    if (leaving) return { data: { ok: true }, error: null };
    return {
      data: { person: this.person, expiresAt: '2030-01-01T00:00:00.000Z', mountId: 'm' },
      error: null
    };
  };
}

/** Who plays the program and the server in the test that runs. */
export const played = { program: new FakeProgram(), server: new FakeServer('') };

/* What stands in for the page's three doors to the outside, for a suite's `vi.mock`. */

/** `api/client` */
export const programRequests = {
  requestBody: (route: string, body: unknown) => played.program.request(route, body)
};

/** `api/useAgentEventStream` */
export const programStream = {
  useAgentEventStream(input: {
    channel?: string;
    enabled: boolean;
    onMessage: (event: unknown) => void;
  }) {
    const latest = useRef(input);
    latest.current = input;
    const { channel, enabled } = input;
    useEffect(
      () =>
        enabled
          ? played.program.listen(channel, event => latest.current.onMessage(event))
          : undefined,
      [channel, enabled]
    );
  }
};

/** `lib/supabase` */
export const serverRequests = {
  requireSupabaseClient: () => ({ functions: { invoke: played.server.invoke } }),
  withFreshSession: (run: () => unknown) => run()
};
