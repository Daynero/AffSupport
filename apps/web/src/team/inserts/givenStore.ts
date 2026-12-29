/**
 * What the team gives this space (100), what the space itself gives, and the spaces it is a team
 * with: each read once for the settings, the Studio and the file browser.
 */

import { isR2Space } from '../../api/space-storage';
import {
  readCrew,
  readCrewAsks,
  readGivenInserts,
  readInsertsReview,
  type GivenInserts
} from '../../api/team-inserts';
import { createSpaceStore } from './spaceStore';

const given = createSpaceStore((teamId: string) => readGivenInserts(teamId));
export const insertsReview = createSpaceStore((teamId: string) => readInsertsReview(teamId));
export const crewStore = createSpaceStore((teamId: string) => readCrew(teamId));
/** The asks to join a team wait for the person, not for a space: always read under one key. */
export const crewAsks = createSpaceStore(() => readCrewAsks());

export const refreshGivenInserts = given.refresh;

/** undefined until it is known; null where there is no such thing (an old server, a Drive space). */
export const useGivenInserts = (teamId: string | null): GivenInserts | null | undefined =>
  given.use(teamId && isR2Space(teamId) ? teamId : null).value;
