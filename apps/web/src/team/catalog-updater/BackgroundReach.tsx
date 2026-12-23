import { useEffect, useRef } from 'react';
import { spaceStorageAgentSupported } from '@video-compressor/shared';
import type { TeamContextSnapshot } from '../../api/team.js';
import { useOptionalAgent } from '../../AgentContext.js';
import { useOptionalAuth } from '../../auth/AuthContext.js';
import { useBrowserRoute } from '../../lib/navigation.js';
import { privateCacheActorEpoch, usePrivateCacheEpoch } from '../private-cache-scope.js';
import { withReadDeadline } from '../readCoordinator.js';
import { spaceOnR2 } from '../storage/spaceSignals.js';
import { useOptionalTeam } from '../TeamContext.js';
import { reachBackgroundSpaces, type ReachPauses } from './walkBackgroundSpaces.js';
import { observeBackgroundSetup } from './backgroundSetupAnalytics.js';

/** The open space goes first, and the page finishes opening. */
export const REACH_START_MS = 10_000;
/** The pace the open space looks at its own permission. */
export const REACH_EVERY_MS = 5 * 60_000;
/**
 * The page reads its spaces once and then only inside a space. Behind a tool a space that was
 * given to the person since, or a first read that failed, would be missed until a reload.
 */
export const REACH_LIST_MS = 15 * 60_000;

/** Draws nothing: keeps background work alive in every space of the person (walkBackgroundSpaces.ts). */
export default function BackgroundReach({
  listSpaces
}: {
  listSpaces: (signal: AbortSignal) => Promise<TeamContextSnapshot[]>;
}) {
  const agent = useOptionalAgent();
  const auth = useOptionalAuth();
  const team = useOptionalTeam();
  usePrivateCacheEpoch();
  const session = privateCacheActorEpoch();
  const actorId = auth?.status === 'authenticated' ? (auth.user?.id ?? null) : null;
  const ready =
    agent?.connection === 'connected' &&
    agent.capabilities?.includes('team-background-recovery-actor-bound') === true;
  const manySpaces = agent?.capabilities?.includes('team-background-recovery-many-spaces') === true;
  // A Soty older than the space's storage is refused there on its first claim.
  const worksOnR2 = spaceStorageAgentSupported(agent?.toolContracts ?? {});
  const shown = team?.teams;
  const seen = useRef<typeof shown>(undefined);
  /** The newest list, the page's or this walk's own, and whose it is. */
  const spaces = useRef<{ who: unknown; at: number; list: readonly TeamContextSnapshot[] }>({
    who: null,
    at: 0,
    list: []
  });
  if (seen.current !== shown) {
    seen.current = shown;
    spaces.current = { who: session, at: shown?.length ? Date.now() : 0, list: shown ?? [] };
  }
  const openSpace = useRef<string | null>(null);
  // Behind a tool the last space is still the active one, and nothing there looks after it.
  openSpace.current = useBrowserRoute().startsWith('/team') ? (team?.activeTeamId ?? null) : null;
  const instanceId = agent?.lastKnownAgent?.instanceId;

  useEffect(() => {
    if (!actorId || !ready) return;
    const controller = new AbortController();
    const pauses: ReachPauses = new Map();
    const { signal } = controller;
    const once = async () => {
      if (spaces.current.who !== session || Date.now() - spaces.current.at >= REACH_LIST_MS) {
        // Not through the page's own list: nothing on the screen reads or reloads for this.
        const list = await withReadDeadline(listSpaces, signal, 10_000).catch(() => null);
        if (signal.aborted) return;
        if (list) spaces.current = { who: session, at: Date.now(), list };
      }
      if (spaces.current.who !== session) return;
      const spaceIds = spaces.current.list
        .filter(space => space.permissions.process && (worksOnR2 || !spaceOnR2(space.id, space)))
        .map(space => space.id);
      if (spaceIds.length === 0) return;
      await reachBackgroundSpaces(
        {
          actorId,
          spaceIds,
          openSpaceId: () => openSpace.current,
          isCurrent: () => !signal.aborted,
          signal,
          manySpaces,
          onSetupStage: observeBackgroundSetup
        },
        pauses
      );
    };
    let timer = window.setTimeout(function walk() {
      void once().finally(() => {
        if (!signal.aborted) timer = window.setTimeout(walk, REACH_EVERY_MS);
      });
    }, REACH_START_MS);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [actorId, session, ready, instanceId, manySpaces, worksOnR2, listSpaces]);
  return null;
}
