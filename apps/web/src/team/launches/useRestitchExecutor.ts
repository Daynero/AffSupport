import { useEffect, useState } from 'react';
import { teamApi } from '../../api/team';
import { useAgentMode } from '../../lib/agent-mode';

/**
 * Who would re-stitch the videos, asked before the start (077).
 *
 * Re-stitching is work a computer does: Soty on this one, or the computer the space has
 * allowed to work in the background. A person with neither used to find that out after
 * pressing Start — the batch was admitted, and its rows came back saying there was nobody
 * to prepare the video. The product catalog's dialog already asked first (072); this is the
 * same question for the forms that did not.
 *
 * `agent` — Soty is here, and the form behaves exactly as it always has: the server decides.
 * `background` — no Soty here, and the space has a computer that will do it.
 * `none` — nobody will: the start is locked until the re-stitch is switched off or Soty arrives.
 * `unknown` — not asked, still asking, or the server could not say: nothing is locked.
 */
export type RestitchExecutor = 'agent' | 'background' | 'none' | 'unknown';

export function useRestitchExecutor(teamId: string, asking: boolean): RestitchExecutor {
  const mode = useAgentMode();
  const here = mode === 'ready';
  const [background, setBackground] = useState<boolean | null>(null);
  useEffect(() => {
    if (!asking || here) return;
    const abort = new AbortController();
    setBackground(null);
    teamApi.catalogCreationPreflight(teamId, { signal: abort.signal }).then(
      preflight => {
        if (!abort.signal.aborted) setBackground(preflight ? preflight.backgroundExecutor : null);
      },
      () => {
        // Not answered: the form is left as it was, and the server has the last word.
      }
    );
    return () => abort.abort();
  }, [asking, here, teamId]);
  if (here) return 'agent';
  // The first check has no answer yet, and neither has anything that hangs on it.
  if (!asking || mode === 'pending' || background === null) return 'unknown';
  return background ? 'background' : 'none';
}
