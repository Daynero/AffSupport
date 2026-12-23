import { PRODUCT_VERSION } from '@video-compressor/shared';
import { useCallback, useEffect, useRef, useState, type ComponentType } from 'react';
import { useAgentStatus } from '../../AgentContext';
import { analytics } from '../../analytics/service';
import { useAuth } from '../../auth/AuthContext';
import { isLocked } from '../../lib/feature-flags';
import { navigateTo } from '../../lib/navigation';
import { readRememberedSpaceId, useTeam } from '../../team/TeamContext';
import { useUpdateCenter } from '../UpdateCenter';
import { pageHoldsWork } from '../webAutoReload';
import { newsFor, type NewsItem } from './news';
import type { NewsSource } from './open';
import { appHasNews, claimNews, hasUnseen, keepSeen, newAccount } from './seen';
import type { WhatsNewProps } from './WhatsNew';

/** How often a page with news to show looks for a free moment. */
export const NEWS_LOOK_MS = 3_000;

export interface WhatsNewRootProps {
  /** A press that has not been answered yet. */
  asked: NewsSource | null;
  onAnswered: () => void;
}

interface Showing {
  Screen: ComponentType<WhatsNewProps>;
  items: readonly NewsItem[];
  at: number;
}

const loadScreen = () => import('./WhatsNew').then(module => module.WhatsNew);

/** Decides when the news are shown: once after an update in a free moment, and on a press. */
export default function WhatsNewRoot({ asked, onAnswered }: WhatsNewRootProps) {
  const { connection, agentVersion, capabilities } = useAgentStatus();
  const { user, status } = useAuth();
  const { teams, activeTeamId, loading } = useTeam();
  const update = useUpdateCenter();
  const [showing, setShowing] = useState<Showing | null>(null);
  const busy = useRef(false);

  const connected = connection === 'connected';
  const items = () =>
    newsFor(
      { locked: isLocked, can: name => !connected || capabilities.includes(name) },
      teams.length > 0
    );
  const latest = useRef(items);
  latest.current = items;

  const show = useCallback(async (source: NewsSource) => {
    if (busy.current) return;
    busy.current = true;
    try {
      const Screen = await loadScreen();
      const news = latest.current();
      const ids = news.map(item => item.id);
      if (source === 'update') {
        // The code took its time: the person may have begun something, or another tab was first.
        if (pageHoldsWork() || !(await claimNews(ids))) return;
      } else keepSeen(ids);
      setShowing({ Screen, items: news, at: Date.now() });
      analytics.track('whats_new_shown', { source_kind: source });
    } catch {
      // The code did not arrive: the next look or press asks again.
    } finally {
      busy.current = false;
    }
  }, []);

  useEffect(() => {
    if (!asked) return;
    onAnswered();
    void show(asked);
  }, [asked, onAnswered, show]);

  // The spaces first: they decide what the list says and where its buttons lead.
  const due =
    status === 'authenticated' &&
    connected &&
    !loading &&
    appHasNews(agentVersion, PRODUCT_VERSION);
  const born = user?.created_at;
  useEffect(() => {
    if (!due) return;
    if (newAccount(born, Date.now())) {
      keepSeen(latest.current().map(item => item.id));
      return;
    }
    const look = () => {
      if (!hasUnseen(latest.current().map(item => item.id))) return;
      if (!pageHoldsWork()) void show('update');
    };
    const timer = window.setInterval(look, NEWS_LOOK_MS);
    return () => window.clearInterval(timer);
  }, [born, due, show]);

  if (!showing) return null;
  const { Screen } = showing;
  const spaceId =
    [activeTeamId, readRememberedSpaceId()].find(id => teams.some(team => team.id === id)) ??
    teams[0]?.id ??
    null;
  const close = () => {
    analytics.track('whats_new_closed', { duration_ms: Date.now() - showing.at });
    setShowing(null);
  };
  const offered = update?.state?.kind === 'available' && !update.state.back;
  return (
    <Screen
      version={PRODUCT_VERSION}
      items={showing.items}
      hasSpace={teams.length > 0}
      onClose={close}
      onUpdate={
        offered
          ? () => {
              close();
              update.press();
            }
          : undefined
      }
      onTry={item => {
        analytics.track('whats_new_tried', { feature_identifier: item.id });
        close();
        navigateTo(item.go(spaceId));
      }}
    />
  );
}
