import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  LOGIN_ITEM_PREFERENCE_FILE_NAME,
  LOGIN_ITEM_STATE_FILE_NAME,
  parseAgentStartReason,
  parseLoginItemObservation,
  parseLoginItemPreference,
  type AgentStartReason,
  type LoginItemObservation,
  type LoginItemPreference,
  type LoginItemState
} from '@video-compressor/shared';

/**
 * The agent's side of «Запускати Soty під час входу» (packages/shared/src/login-item.ts).
 *
 * The agent never touches the operating system for this: the native host does, because only
 * it runs as the signed-in person and knows its own executable. The agent reads what the host
 * observed and leaves the person's choice in a file the host applies within seconds.
 */
export interface LoginItemServiceOptions {
  directory: string;
  /** Whether a host that serves the exchange started this agent. */
  supported: boolean;
  startReason: AgentStartReason;
  /** How long `setEnabled` waits for the host to confirm. */
  confirmTimeoutMs?: number;
  pollIntervalMs?: number;
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
  newRequestId?: () => string;
  onChange?: (state: LoginItemState, changed: { enabled: boolean; confirmed: boolean }) => void;
}

export const LOGIN_ITEM_CONFIRM_TIMEOUT_MS = 6_000;
const POLL_INTERVAL_MS = 200;

async function readJson(file: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(file, 'utf8')) as unknown;
  } catch {
    return null;
  }
}

async function writeJsonAtomically(file: string, value: unknown): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, `${JSON.stringify(value)}\n`, { encoding: 'utf8', mode: 0o600 });
    await rename(temporary, file);
  } catch (error) {
    await unlink(temporary).catch(() => undefined);
    throw error;
  }
}

export class LoginItemService {
  private readonly preferenceFile: string;
  private readonly stateFile: string;

  constructor(private readonly options: LoginItemServiceOptions) {
    this.preferenceFile = path.join(options.directory, LOGIN_ITEM_PREFERENCE_FILE_NAME);
    this.stateFile = path.join(options.directory, LOGIN_ITEM_STATE_FILE_NAME);
  }

  get supported(): boolean {
    return this.options.supported;
  }

  get startReason(): AgentStartReason {
    return this.options.startReason;
  }

  async preference(): Promise<LoginItemPreference | null> {
    return parseLoginItemPreference(await readJson(this.preferenceFile));
  }

  async observation(): Promise<LoginItemObservation | null> {
    return parseLoginItemObservation(await readJson(this.stateFile));
  }

  /**
   * The switch as it stands: the system's word when the host reported one, «pending» while a
   * choice made here is not confirmed yet. Without a host there is nothing true to say, and
   * the answer says so rather than guessing a position.
   */
  async state(): Promise<LoginItemState> {
    const startReason = this.options.startReason;
    if (!this.options.supported) {
      return {
        supported: false,
        enabled: false,
        status: 'unsupported',
        detail: null,
        pending: false,
        startReason
      };
    }
    const [preference, observation] = await Promise.all([this.preference(), this.observation()]);
    const pending = preference !== null && observation?.appliedRequestId !== preference.requestId;
    if (!observation) {
      // The host has not written yet (it does so seconds after it starts). The choice is the
      // best word available, and the answer is marked as not confirmed.
      return {
        supported: true,
        enabled: preference?.enabled ?? false,
        status: preference?.enabled ? 'enabled' : 'disabled',
        detail: null,
        pending: true,
        startReason
      };
    }
    return {
      supported: true,
      enabled: pending && preference ? preference.enabled : observation.status === 'enabled',
      status: observation.status,
      detail: observation.detail,
      pending,
      startReason
    };
  }

  /**
   * Records the person's choice and waits, briefly, for the host to apply it. The answer is
   * the state after that wait: confirmed, or still `pending` when the host was slow — never an
   * error for a choice that will still be applied.
   */
  async setEnabled(enabled: boolean): Promise<LoginItemState> {
    if (!this.options.supported) return this.state();
    const requestId = (this.options.newRequestId ?? randomUUID)();
    const now = this.options.now ?? (() => new Date());
    const preference: LoginItemPreference = {
      version: 1,
      enabled,
      requestId,
      changedAt: now().toISOString(),
      changedBy: 'web'
    };
    await writeJsonAtomically(this.preferenceFile, preference);
    const sleep =
      this.options.sleep ?? ((ms: number) => new Promise<void>(done => setTimeout(done, ms)));
    const timeout = this.options.confirmTimeoutMs ?? LOGIN_ITEM_CONFIRM_TIMEOUT_MS;
    const interval = this.options.pollIntervalMs ?? POLL_INTERVAL_MS;
    let waited = 0;
    let state = await this.state();
    while (state.pending && waited < timeout) {
      await sleep(interval);
      waited += interval;
      state = await this.state();
    }
    this.options.onChange?.(state, { enabled, confirmed: !state.pending });
    return state;
  }
}

/** The service as the packaged agent wires it: the support directory and the host's word. */
export function loginItemServiceFromEnvironment(
  directory: string,
  supported: boolean,
  onChange?: LoginItemServiceOptions['onChange'],
  environment: NodeJS.ProcessEnv = process.env
): LoginItemService {
  return new LoginItemService({
    directory,
    supported,
    startReason: parseAgentStartReason(environment.AGENT_START_REASON),
    ...(onChange ? { onChange } : {})
  });
}
