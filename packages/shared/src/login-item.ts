/**
 * «Запускати Soty під час входу» — starting Soty when the person signs in to the computer.
 *
 * The operating-system work belongs to the native host (the Windows tray host writes the
 * per-user Run value; the macOS launcher registers itself with SMAppService), because only it
 * runs as the signed-in person and only it knows its own executable. The agent and the page
 * never touch the OS: they read what the host observed and leave the person's choice for the
 * host to apply. Two small files in the agent's support directory carry that exchange:
 *
 * - `login-item.json` — the choice (`LoginItemPreference`). Written by the agent when the page
 *   flips the switch and by the host when its own menu does. Absent means «never chosen»: the
 *   host then applies its channel default (on for released builds, off for beta and dev).
 * - `login-item-state.json` — what the host observed (`LoginItemObservation`). Written only by
 *   the host, after it applied a choice and on every change it notices (a person who turns Soty
 *   off in Task Manager or System Settings is shown that, not the choice they made here).
 *
 * Both are versioned and parsed as untrusted input on every side.
 */

export const LOGIN_ITEM_PREFERENCE_FILE_NAME = 'login-item.json';
export const LOGIN_ITEM_STATE_FILE_NAME = 'login-item-state.json';

/**
 * What the operating system says about starting Soty at sign-in.
 *
 * - `enabled` — Soty starts by itself when this person signs in.
 * - `disabled` — it does not; nothing outside Soty is stopping it.
 * - `blocked` — Soty asked, but the system was told not to (Task Manager → Startup apps on
 *   Windows, System Settings → Login Items on macOS). Only the person can lift it there.
 * - `unsupported` — this host cannot register itself (a build without a host that speaks the
 *   protocol, or a system that has no such mechanism).
 * - `error` — the system refused the change; `detail` says which step.
 */
export const LOGIN_ITEM_STATUSES = [
  'enabled',
  'disabled',
  'blocked',
  'unsupported',
  'error'
] as const;
export type LoginItemStatus = (typeof LOGIN_ITEM_STATUSES)[number];

/** Why the status is what it is, as a word the page can translate. */
export const LOGIN_ITEM_DETAILS = [
  'task-manager',
  'system-settings',
  'requires-approval',
  'not-installed',
  'write-failed',
  'unknown'
] as const;
export type LoginItemDetail = (typeof LOGIN_ITEM_DETAILS)[number];

/** Who made the last choice. `default` is the host applying its channel default once. */
export const LOGIN_ITEM_CHANGED_BY = ['web', 'tray', 'menu', 'default'] as const;
export type LoginItemChangedBy = (typeof LOGIN_ITEM_CHANGED_BY)[number];

/**
 * How this run of the local app came to be started. Written by the host into the agent's
 * environment (`AGENT_START_REASON`) and into the first journal record of every boot.
 *
 * - `login` — the system started it at sign-in (the Run value's `--login`, or macOS's
 *   login-item launch).
 * - `manual` — the person opened it (Start menu, desktop, Applications, Dock).
 * - `update` — the host restarted itself into a newly installed build.
 * - `install` — the installer started it right after installing.
 * - `restart` — the agent stopped by itself and the host, which kept running, brought it back.
 *   The queues then go on from where they stood (`apps/agent/src/queue/crash-resume.ts`).
 * - `unknown` — an older host, or a value outside this list.
 */
export const AGENT_START_REASONS = [
  'login',
  'manual',
  'update',
  'install',
  'restart',
  'unknown'
] as const;
export type AgentStartReason = (typeof AGENT_START_REASONS)[number];

export function parseAgentStartReason(value: unknown): AgentStartReason {
  return typeof value === 'string' && (AGENT_START_REASONS as readonly string[]).includes(value)
    ? (value as AgentStartReason)
    : 'unknown';
}

export interface LoginItemPreference {
  version: 1;
  enabled: boolean;
  /** A fresh id per choice; the host echoes it back once it has applied that choice. */
  requestId: string;
  changedAt: string;
  changedBy: LoginItemChangedBy;
}

export interface LoginItemObservation {
  version: 1;
  status: LoginItemStatus;
  detail: LoginItemDetail | null;
  /** The `requestId` of the last preference the host applied; null before any. */
  appliedRequestId: string | null;
  observedAt: string;
}

/** What `GET /api/login-item` answers. */
export interface LoginItemState {
  /** False where no host here can register Soty; the page then shows no switch. */
  supported: boolean;
  /** Whether Soty starts at sign-in now, as the system says — the switch's position. */
  enabled: boolean;
  status: LoginItemStatus;
  detail: LoginItemDetail | null;
  /** True after a change the host has not confirmed yet (it applies within seconds). */
  pending: boolean;
  /** How the running app was started this time. */
  startReason: AgentStartReason;
}

export interface LoginItemRequest {
  enabled: boolean;
}

const REQUEST_ID_PATTERN = /^[A-Za-z0-9-]{8,64}$/u;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Narrows an untrusted request body; only a real boolean is a choice. */
export function parseLoginItemRequest(
  input: unknown
): { ok: true; value: LoginItemRequest } | { ok: false; error: 'LOGIN_ITEM_INVALID' } {
  if (!isRecord(input) || typeof input.enabled !== 'boolean')
    return { ok: false, error: 'LOGIN_ITEM_INVALID' };
  return { ok: true, value: { enabled: input.enabled } };
}

export function parseLoginItemPreference(input: unknown): LoginItemPreference | null {
  if (!isRecord(input) || input.version !== 1) return null;
  if (typeof input.enabled !== 'boolean') return null;
  if (typeof input.requestId !== 'string' || !REQUEST_ID_PATTERN.test(input.requestId)) return null;
  const changedBy = (LOGIN_ITEM_CHANGED_BY as readonly string[]).includes(input.changedBy as string)
    ? (input.changedBy as LoginItemChangedBy)
    : null;
  if (!changedBy) return null;
  return {
    version: 1,
    enabled: input.enabled,
    requestId: input.requestId,
    changedAt: typeof input.changedAt === 'string' ? input.changedAt : new Date(0).toISOString(),
    changedBy
  };
}

export function parseLoginItemObservation(input: unknown): LoginItemObservation | null {
  if (!isRecord(input) || input.version !== 1) return null;
  if (!(LOGIN_ITEM_STATUSES as readonly string[]).includes(input.status as string)) return null;
  const detail =
    input.detail === null || input.detail === undefined
      ? null
      : (LOGIN_ITEM_DETAILS as readonly string[]).includes(input.detail as string)
        ? (input.detail as LoginItemDetail)
        : 'unknown';
  const applied =
    typeof input.appliedRequestId === 'string' && REQUEST_ID_PATTERN.test(input.appliedRequestId)
      ? input.appliedRequestId
      : null;
  return {
    version: 1,
    status: input.status as LoginItemStatus,
    detail,
    appliedRequestId: applied,
    observedAt: typeof input.observedAt === 'string' ? input.observedAt : new Date(0).toISOString()
  };
}

/** Narrows an agent answer the page received; null when it is not one. */
export function parseLoginItemState(input: unknown): LoginItemState | null {
  if (!isRecord(input) || typeof input.supported !== 'boolean') return null;
  if (typeof input.enabled !== 'boolean' || typeof input.pending !== 'boolean') return null;
  if (!(LOGIN_ITEM_STATUSES as readonly string[]).includes(input.status as string)) return null;
  const detail =
    typeof input.detail === 'string' &&
    (LOGIN_ITEM_DETAILS as readonly string[]).includes(input.detail)
      ? (input.detail as LoginItemDetail)
      : null;
  return {
    supported: input.supported,
    enabled: input.enabled,
    status: input.status as LoginItemStatus,
    detail,
    pending: input.pending,
    startReason: parseAgentStartReason(input.startReason)
  };
}
