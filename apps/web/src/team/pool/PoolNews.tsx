import { useEffect } from 'react';
import { usePoolNews } from './usePoolNews';

/** The news of the pool behind the header: draws nothing, tells how many ask (`usePoolNews`). */
export function PoolNews({
  teamId,
  settingsOpen,
  onAsking
}: {
  teamId: string;
  settingsOpen: boolean;
  onAsking: (count: number) => void;
}) {
  const asking = usePoolNews(teamId, settingsOpen);
  useEffect(() => {
    onAsking(asking);
    return () => onAsking(0);
  }, [asking, onAsking]);
  return null;
}
