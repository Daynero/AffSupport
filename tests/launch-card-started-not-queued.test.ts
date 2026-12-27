import { describe, expect, it } from 'vitest';
import type { LaunchGeneration } from '@video-compressor/shared';
import {
  launchCardStageLabel,
  launchCardState
} from '../apps/web/src/team/launches/launchPresentation.js';

// Production 2026-12-17: two catalog Launches in an R2 space read «У черзі» for minutes while
// their variations and R2 copies were being made. Between tries the server hands a generation
// back as accepted, and the card took that for a launch nobody had picked up yet.
function generation(over: Partial<LaunchGeneration>): LaunchGeneration {
  return {
    id: 'g',
    attemptNo: 1,
    state: 'accepted',
    stage: 'catalog_planning',
    stateVersion: '1',
    progress: null,
    errorCode: null,
    childOperationIds: [],
    steps: [
      { id: 's1', stage: 'catalog_planning', state: 'succeeded', attemptNo: 1, errorCode: null }
    ],
    ...over
  };
}
const card = (g: LaunchGeneration) => ({ generation: g, generationState: g.state });

describe('a launch card whose work has started', () => {
  it('is still queued before any work was taken up', () => {
    const g = generation({});
    expect(launchCardState(card(g))).toBe('queued');
    expect(launchCardStageLabel(card(g))).toBeUndefined();
  });
  it('is running, with its stage named, once work was taken up and it is handed back', () => {
    const g = generation({
      stateVersion: '36',
      steps: [
        { id: 's1', stage: 'catalog_planning', state: 'succeeded', attemptNo: 1, errorCode: null },
        { id: 's2', stage: 'preparing', state: 'succeeded', attemptNo: 1, errorCode: null },
        { id: 's3', stage: 'catalog_planning', state: 'running', attemptNo: 1, errorCode: null }
      ]
    });
    expect(launchCardState(card(g))).toBe('running');
    expect(launchCardStageLabel(card(g))).toBe('launchesStageCatalogPlanning');
    // The same while it holds the work: the label does not flicker between tries.
    expect(launchCardStageLabel(card({ ...g, state: 'running' }))).toBe(
      'launchesStageCatalogPlanning'
    );
  });
  it('is running once progress was made', () => {
    const g = generation({ progress: { completed: 2, total: 5, unit: 'v', source: 's' } });
    expect(launchCardState(card(g))).toBe('running');
  });
  it('is queued again for a retry whose own try has not started', () => {
    const g = generation({
      attemptNo: 2,
      steps: [
        { id: 's1', stage: 'catalog_planning', state: 'succeeded', attemptNo: 1, errorCode: null },
        { id: 's2', stage: 'preparing', state: 'failed', attemptNo: 1, errorCode: null },
        { id: 's3', stage: 'catalog_planning', state: 'succeeded', attemptNo: 2, errorCode: null }
      ]
    });
    expect(launchCardState(card(g))).toBe('queued');
  });
});
