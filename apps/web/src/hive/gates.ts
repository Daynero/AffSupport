import { useMemo } from 'react';
import { isInBuild, isLocked, useFeatureLock } from '../lib/feature-flags';
import { APP_ABILITIES } from '../updates/app-abilities';
import { HIVE_CAPS, type HiveCap, type HiveGate } from './caps';

/**
 * «Заливи» is a pilot: the server switches it on team by team, and a guest on the home page has no
 * team to ask about. So the page treats it as shut until the pilot ends; then this becomes `true`.
 */
const PILOT_OPEN = false;

export type HiveGates = Readonly<Record<HiveGate, boolean>>;

/** Whether the product itself would show this browser what waits behind the gate. */
export function gateOpen(gate: HiveGate): boolean {
  if (gate === 'studio') return !isLocked('studio');
  if (gate === 'landingEditor') return isInBuild('landingEditor');
  // A video at the end is work of the installed app, and a guest has none to ask. So the page asks
  // the list of abilities: `since` stays null until a published version can do it.
  if (gate === 'endVideo')
    return APP_ABILITIES.some(ability => ability.id === 'end-video' && ability.since !== null);
  return PILOT_OPEN;
}

export function readGates(): HiveGates {
  return {
    studio: gateOpen('studio'),
    landingEditor: gateOpen('landingEditor'),
    endVideo: gateOpen('endVideo'),
    pilot: gateOpen('pilot')
  };
}

/** The features the page may show, in the order of the list. */
export function visibleCaps(gates: HiveGates = readGates()): HiveCap[] {
  return HIVE_CAPS.filter(({ gate }) => !gate || gates[gate]);
}

export interface HiveCounts {
  /** Features that work without paying. */
  readonly open: number;
  /** Features that live in a space. */
  readonly space: number;
}

/** The two numbers the page names, always counted from what it shows. */
export function countCaps(caps: readonly HiveCap[]): HiveCounts {
  const open = caps.filter(cap => cap.open).length;
  return { open, space: caps.length - open };
}

/** The gates as state: the studio can be unlocked while the page is on screen. */
export function useHiveGates(): HiveGates {
  const studio = !useFeatureLock('studio');
  return useMemo(() => ({ ...readGates(), studio }), [studio]);
}

export function useVisibleCaps(): { gates: HiveGates; caps: HiveCap[]; counts: HiveCounts } {
  const gates = useHiveGates();
  return useMemo(() => {
    const caps = visibleCaps(gates);
    return { gates, caps, counts: countCaps(caps) };
  }, [gates]);
}
