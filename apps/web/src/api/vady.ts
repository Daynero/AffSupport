/**
 * «Вади» in the admin: the detector's findings, their status and the Telegram link. Every RPC
 * checks public.is_admin() on the server; linking Telegram is the `vady` edge function.
 */
import type { Json } from '../lib/database.types';
import { requireSupabaseClient, withFreshSession } from '../lib/supabase.js';

export const VADY_STATUSES = [
  'new',
  'approved',
  'later',
  'in_progress',
  'fixed',
  'ignored'
] as const;
export type VadyStatus = (typeof VADY_STATUSES)[number];

/** The three the owner decides with, as the Telegram buttons do. */
export const VADY_OWNER_STATUSES = ['approved', 'later', 'ignored'] as const;

export interface VadyFinding {
  id: string;
  findingClass: string;
  classTitle: string;
  area: string;
  /** 1 information, 2 harm, 3 urgent. */
  severity: 1 | 2 | 3;
  status: VadyStatus;
  ownerLine: string | null;
  openSubjects: number;
  teams: number;
  firstSeenAt: string;
  clearedAt: string | null;
  reopenedCount: number;
}

export interface VadySubject {
  key: string;
  teamId: string | null;
  spaceName: string | null;
  clearedAt: string | null;
}

export interface VadyEvent {
  at: string;
  kind: string;
  detail: Record<string, unknown>;
}

export interface VadyFindingDetail extends VadyFinding {
  reportMd: string | null;
  subjects: VadySubject[];
  events: VadyEvent[];
}

export interface VadyState {
  telegramConnected: boolean;
  /** Null before the detector's first pass. */
  lastRun: { at: string; checksOk: number; checksFailed: number } | null;
  budget: { capUsd: number; spentUsd: number; exhausted: boolean };
}

export interface VadyConnectLink {
  url: string;
  expiresAt: string;
}

/** `code` is the server's, or INVALID_RESPONSE / FAILED. */
export class VadyError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = 'VadyError';
  }
}

const record = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
const text = (value: unknown): string | null => (typeof value === 'string' ? value : null);
const count = (value: unknown): number => {
  const parsed = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
};
const list = (value: unknown): Record<string, unknown>[] =>
  Array.isArray(value) ? value.map(record).filter(row => row !== null) : [];

export function parseVadyFinding(value: unknown): VadyFinding | null {
  const row = record(value);
  if (!row) return null;
  const id = text(row.id);
  const findingClass = text(row.class);
  const firstSeenAt = text(row.first_seen_at);
  const status = VADY_STATUSES.find(known => known === row.status);
  if (!id || !findingClass || !firstSeenAt || !status) return null;
  const severity = count(row.severity);
  return {
    id,
    findingClass,
    classTitle: text(row.class_title) ?? findingClass,
    area: text(row.area) ?? '',
    severity: severity >= 3 ? 3 : severity === 2 ? 2 : 1,
    status,
    ownerLine: text(row.owner_line),
    openSubjects: count(row.open_subjects),
    teams: count(row.teams),
    firstSeenAt,
    clearedAt: text(row.cleared_at),
    reopenedCount: count(row.reopened_count)
  };
}

export function parseVadyDetail(value: unknown): VadyFindingDetail | null {
  const row = record(value);
  const finding = parseVadyFinding(value);
  if (!row || !finding) return null;
  return {
    ...finding,
    reportMd: text(row.report_md),
    subjects: list(row.subjects).map(subject => ({
      key: text(subject.subject_key) ?? '',
      teamId: text(subject.team_id),
      spaceName: text(subject.space_name),
      clearedAt: text(subject.cleared_at)
    })),
    events: list(row.events).map(event => ({
      at: text(event.at) ?? '',
      kind: text(event.kind) ?? '',
      detail: record(event.detail) ?? {}
    }))
  };
}

export function parseVadyState(value: unknown): VadyState | null {
  const row = record(value);
  const budget = record(row?.budget);
  if (!row || !budget || typeof row.telegram_connected !== 'boolean') return null;
  const run = record(row.last_run);
  const at = text(run?.at);
  return {
    telegramConnected: row.telegram_connected,
    lastRun:
      run && at
        ? { at, checksOk: count(run.checks_ok), checksFailed: count(run.checks_failed) }
        : null,
    budget: {
      capUsd: count(budget.cap_usd),
      spentUsd: count(budget.spent_usd),
      exhausted: budget.exhausted === true
    }
  };
}

function settled<T>({ data, error }: { data: T; error: unknown }): T {
  if (error) throw new VadyError('FAILED');
  return data;
}

function parsed<T>(value: T | null): T {
  if (value === null) throw new VadyError('INVALID_RESPONSE');
  return value;
}

export const vadyApi = {
  async findings(): Promise<VadyFinding[]> {
    const data = settled<Json>(
      await withFreshSession(() => requireSupabaseClient().rpc('admin_vady_findings'))
    );
    if (!Array.isArray(data)) throw new VadyError('INVALID_RESPONSE');
    return data.map(row => parsed(parseVadyFinding(row)));
  },
  /** Null: there is no such finding. */
  async finding(id: string): Promise<VadyFindingDetail | null> {
    const data = settled<Json>(
      await withFreshSession(() => requireSupabaseClient().rpc('admin_vady_finding', { p_id: id }))
    );
    return data === null ? null : parsed(parseVadyDetail(data));
  },
  async setStatus(id: string, status: VadyStatus): Promise<void> {
    const data = settled<Json>(
      await withFreshSession(() =>
        requireSupabaseClient().rpc('admin_vady_set_status', { p_id: id, p_status: status })
      )
    );
    if (record(data)?.ok !== true) throw new VadyError(text(record(data)?.code) ?? 'FAILED');
  },
  async state(): Promise<VadyState> {
    const data = settled<Json>(
      await withFreshSession(() => requireSupabaseClient().rpc('admin_vady_state'))
    );
    return parsed(parseVadyState(data));
  },
  /** False: no chat is linked, so there is nowhere to send it. */
  async sendTest(): Promise<boolean> {
    const data = settled<Json>(
      await withFreshSession(() => requireSupabaseClient().rpc('admin_vady_send_test'))
    );
    return record(data)?.ok === true;
  },
  /** A one-time link to the bot, good for 15 minutes. */
  async connect(): Promise<VadyConnectLink> {
    const { data, error } = await requireSupabaseClient().functions.invoke<unknown>(
      'vady/connect',
      { method: 'POST' }
    );
    if (error) {
      // A refusal carries `{ ok: false, error: { code } }` in the response it came with.
      let code: string | null = null;
      try {
        const response = (error as { context?: Response }).context;
        code = text(record(record(await response?.json())?.error)?.code);
      } catch {
        /* Not JSON: an upstream failure. */
      }
      throw new VadyError(code ?? 'FAILED');
    }
    const url = text(record(data)?.url);
    const expiresAt = text(record(data)?.expires_at);
    if (!url?.startsWith('https://t.me/') || !expiresAt) throw new VadyError('INVALID_RESPONSE');
    return { url, expiresAt };
  }
};
