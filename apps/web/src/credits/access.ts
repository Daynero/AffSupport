/**
 * Who is shown чарунки (owner, 2026-12-23): a person with a current tariff of a space, or a member
 * of a space with one (the three grace days still count). Nobody else sees a balance, a price or
 * the word. The balance itself says nothing — the daily grant reaches accounts without a tariff.
 *
 * This module holds the answer and imports nothing of the app, so the api layer can feed it every
 * access reply it reads and plain functions (error copy) can ask it.
 */
import { useSyncExternalStore } from 'react';
import type { SpaceAccess, SpaceAccessTeam } from '@video-compressor/shared';

type State = { owner: string | null; paid: boolean | null };

let state: State = { owner: null, paid: null };
/** A reply counts only for the account it was asked for, and never over a later one. */
let generation = 0;
let asked = 0;
let settled = 0;
const listeners = new Set<() => void>();

function emit(next: State) {
  if (next.owner === state.owner && next.paid === state.paid) return;
  state = next;
  for (const listener of listeners) listener();
}

function teamPaid(team: SpaceAccessTeam, today: string | undefined): boolean {
  const tariff = team.tariff;
  if (typeof tariff.current === 'boolean') return tariff.current || tariff.state === 'internal';
  if (['internal', 'active', 'expiring', 'grace'].includes(tariff.state)) return true;
  // A database without `current`: under the legacy rule only the owner is told the dates.
  return (
    tariff.state === 'legacy' &&
    Boolean(tariff.planCode && tariff.graceUntil && today) &&
    tariff.graceUntil!.slice(0, 10) >= today!
  );
}

export function paidFromAccess(access: SpaceAccess): boolean {
  // Bought and not yet turned into a space; `canCreate` is also the administrator.
  if (access.pendingTariff || access.canCreate) return true;
  return access.teams.some(team => teamPaid(team, access.tariffToday));
}

export function setPaidOwner(owner: string | null): void {
  if (owner === state.owner) return;
  generation += 1;
  emit({ owner, paid: null });
}

export function beginPaidAccess(): { generation: number; asked: number } {
  return { generation, asked: ++asked };
}

export function settlePaidAccess(
  ticket: { generation: number; asked: number },
  access: SpaceAccess
): void {
  if (ticket.generation !== generation || ticket.asked <= settled) return;
  settled = ticket.asked;
  emit({ owner: state.owner, paid: paidFromAccess(access) });
}

export const paidAccessState = () => state;

export function subscribePaidAccess(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The answer as it stands, for a place beside the header chip that already keeps it fresh. */
export function useCellsKnown(): boolean {
  return useSyncExternalStore(subscribePaidAccess, paidAccessState, paidAccessState).paid === true;
}

/** For tests: the answer as if it had been read. */
export function primeCellsVisible(paid: boolean | null, owner: string | null = null): void {
  generation += 1;
  emit({ owner, paid });
}

/** Sentences that name чарунки, and what a person without them reads instead. */
const PLAIN = {
  aiInsufficientCredits: 'aiLimitToday',
  assistantModelUnavailable: 'assistantModelUnavailablePlain',
  assistantOutputRejected: 'assistantOutputRejectedPlain',
  aiUnavailable: 'aiUnavailableRetry',
  aiRejected: 'aiRejectedPlain',
  aiPriceChanged: 'aiPriceChangedPlain',
  reinsertPriceMoved: 'aiPriceChangedPlain'
} as const;

export function cellsCopy<K extends string>(key: K): K | (typeof PLAIN)[keyof typeof PLAIN] {
  if (state.paid === true) return key;
  return (PLAIN as Record<string, (typeof PLAIN)[keyof typeof PLAIN]>)[key] ?? key;
}
