/**
 * The pools whose every picture this computer refused (20261231943000).
 *
 * Soty on the computer keeps the pictures it could not decode (an animated or broken file) and
 * never draws them again. A pool made only of such pictures gives no video at all: a catalog round
 * fails on it. The settings say so on the pool itself, so the owner replaces the pictures there.
 *
 * The refusals live on this computer, the pool's pictures on the server: the server counts how
 * many of the pool's pictures the list names (`restitch_pool_refused`). Best effort — no app, an
 * older app or server, or a failed read shows no warning.
 */

import { useEffect, useState } from 'react';
import type { RestitchSlot, RestitchSourcesListing } from '@video-compressor/shared';
import { getRestitchScreenRefusals } from '../../../api/client';

export interface RefusedPoolsClient {
  restitchPoolRefused?: (
    teamId: string,
    scope: 'owner' | 'self',
    slot: RestitchSlot,
    refused: ReadonlyArray<{ materialId: string; checksum: string }>
  ) => Promise<{ images: number; refused: number }>;
  /** This computer's refusals, of every settings revision; injected by tests. */
  screenRefusals?: (
    teamId: string
  ) => Promise<ReadonlyArray<{ slot: string; materialId: string; checksum: string }>>;
}

const NONE: ReadonlySet<RestitchSlot> = new Set();
/** As many as the server reads in one question. */
const MAX_REFUSALS = 1024;

export function useRefusedPools(
  teamId: string,
  scope: 'owner' | 'self',
  listing: RestitchSourcesListing | null,
  connected: boolean,
  client: RefusedPoolsClient,
  /** How many pictures each end is drawn from, where the shared ones count too (102). */
  drawn?: Record<RestitchSlot, number>
): ReadonlySet<RestitchSlot> {
  const [refused, setRefused] = useState<ReadonlySet<RestitchSlot>>(NONE);
  const count = client.restitchPoolRefused;
  const readKey = client.screenRefusals;
  const drawnStart = drawn?.start;
  const drawnEnd = drawn?.end;
  useEffect(() => {
    if (!connected || !count || !listing) {
      setRefused(NONE);
      return;
    }
    let active = true;
    const read = readKey ?? ((id: string) => getRestitchScreenRefusals(id, '*'));
    void (async () => {
      const known = await read(teamId).catch(() => []);
      const found = new Set<RestitchSlot>();
      for (const slot of ['start', 'end'] as const) {
        const pool = listing.pools[slot];
        const all = slot === 'start' ? drawnStart : drawnEnd;
        if (all === undefined ? pool.state === 'empty' || pool.eligibleCount === 0 : all === 0)
          continue;
        const mine = new Map<string, { materialId: string; checksum: string }>();
        for (const item of known)
          if (item.slot === slot)
            mine.set(`${item.materialId}:${item.checksum.toLowerCase()}`, {
              materialId: item.materialId,
              checksum: item.checksum
            });
        if (mine.size === 0) continue;
        const answer = await count(
          teamId,
          scope,
          slot,
          [...mine.values()].slice(0, MAX_REFUSALS)
        ).catch(() => null);
        if (answer && answer.images > 0 && answer.refused >= answer.images) found.add(slot);
      }
      if (active)
        setRefused(previous =>
          previous.size === found.size && [...found].every(slot => previous.has(slot))
            ? previous
            : found
        );
    })();
    return () => {
      active = false;
    };
    // The client's two functions, not the object: a client rebuilt per render reads once.
  }, [teamId, scope, listing, connected, count, readKey, drawnStart, drawnEnd]);
  return refused;
}
