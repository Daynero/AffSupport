import { useCallback, useEffect, useRef, useState, type ComponentType } from 'react';
import { useAgentStatus } from '../../AgentContext';
import { analytics } from '../../analytics/service';
import { useAuth } from '../../auth/AuthContext';
import { paidAccessState } from '../../credits/access';
import { isInBuild, isLocked } from '../../lib/feature-flags';
import { navigateTo } from '../../lib/navigation';
import { quietImport } from '../../lib/quiet-import';
import { SIDE_PANEL } from '../../lib/side-panel-flag';
import { readRememberedSpaceId, useTeam } from '../../team/TeamContext';
import { useUpdateCenter } from '../UpdateCenter';
import { pageActedOn, pageHoldsWork } from '../webAutoReload';
import { NEWS, alsoFor, newsFor, spaceFor, type NewsItem, type NewsWorld } from './news';
import { newsVersion } from './news-version';
import type { NewsPress } from './open';
import { appHasNews, claimNews, keepSeen, newAccount, unseen } from './seen';
import { withStyles } from './styles';
import type { WhatsNewProps } from './WhatsNew';

/** How often a page with news to show, and nobody acting on it yet, looks again. */
export const NEWS_LOOK_MS = 250;
/** Past this long after the page is there, the news would cover somebody reading it. */
export const NEWS_WINDOW_MS = 5_000;

export interface WhatsNewRootProps {
  /** A press that has not been answered yet. */
  asked: NewsPress | null;
  onAnswered: () => void;
  /** The code of the screen did not come to a press. */
  onFailed: (press: NewsPress) => void;
}

interface Showing {
  Screen: ComponentType<WhatsNewProps>;
  items: readonly NewsItem[];
  from: HTMLElement | null;
  at: number;
}

const fetchScreen = () =>
  import('./WhatsNew').then(
    // While the recovery in main.tsx reloads the page, the import answers with no module at all.
    (module?: typeof import('./WhatsNew')) => module?.WhatsNew
  );
/** Up to here the panel covers the whole screen: nothing stands beside the list. */
const NARROW = '(max-width: 768px)';

/** A person who came to pay pays first. */
const paying = () => window.location.pathname.startsWith('/billing');

/**
 * Decides when the news are shown: once after an update, in the first seconds of a page and only
 * to a person who has not begun anything on it (otherwise a later visit offers them), and on a
 * press.
 */
export default function WhatsNewRoot({ asked, onAnswered, onFailed }: WhatsNewRootProps) {
  const { connection, agentVersion, capabilities } = useAgentStatus();
  const { user, status } = useAuth();
  const { teams, activeTeamId, loading, error } = useTeam();
  const update = useUpdateCenter();
  const [showing, setShowing] = useState<Showing | null>(null);
  const busy = useRef(false);
  /** A press made while the code was on its way: it is answered by the showing under way. */
  const pressed = useRef<NewsPress | null>(null);
  /** The code did not come by itself once; from then on only a press asks for it. */
  const failed = useRef(false);
  /** Until when the news may open by themselves on this visit. */
  const until = useRef<number | null>(null);

  const connected = connection === 'connected';
  const here = activeTeamId ?? readRememberedSpaceId();
  const world: NewsWorld = {
    locked: isLocked,
    can: name => !connected || capabilities.includes(name),
    // Read when it is asked: the answer may come after this was drawn.
    get paid() {
      return paidAccessState().paid === true;
    },
    built: feature =>
      feature === 'sidePanel'
        ? SIDE_PANEL && !window.matchMedia?.(NARROW).matches
        : isInBuild(feature),
    spaces: [...teams.filter(team => team.id === here), ...teams.filter(team => team.id !== here)]
  };
  const latest = useRef(world);
  latest.current = world;

  const show = useCallback(
    async (press: NewsPress | null) => {
      if (press) pressed.current = press;
      if (busy.current) return;
      busy.current = true;
      try {
        const Screen = await withStyles('screen', () =>
          press ? fetchScreen() : quietImport(fetchScreen)
        );
        if (!Screen) {
          pressed.current = null;
          return;
        }
        let items = newsFor(latest.current);
        const ids = items.map(item => item.id);
        if (!pressed.current) {
          // The code took its time: the person may have begun something, or another tab was first.
          if (Date.now() > until.current! || paying() || pageActedOn() || pageHoldsWork()) return;
          const mine = await claimNews(ids);
          if (!pressed.current) {
            if (mine.length === 0) return;
            items = items.filter(item => mine.includes(item.id));
          }
        }
        const answered = pressed.current;
        pressed.current = null;
        if (answered) keepSeen(ids);
        setShowing({ Screen, items, from: answered?.from ?? null, at: Date.now() });
        analytics.track('whats_new_shown', { source_kind: answered?.source ?? 'update' });
      } catch {
        if (press) {
          pressed.current = null;
          onFailed(press);
        } else failed.current = true;
      } finally {
        busy.current = false;
      }
      // Pressed while a fetch of its own accord was failing: now it is asked for by a person.
      if (pressed.current) void show(pressed.current);
    },
    [onFailed]
  );

  useEffect(() => {
    if (!asked) return;
    onAnswered();
    void show(asked);
  }, [asked, onAnswered, show]);

  // The spaces first: they decide what the list says and where its buttons lead.
  const ready = status === 'authenticated' && !loading && !error;
  const due = ready && connected && appHasNews(agentVersion, newsVersion());
  // Counted from the page, not from Soty: a late connection must not open over a reader.
  useEffect(() => {
    if (ready) until.current ??= Date.now() + NEWS_WINDOW_MS;
  }, [ready]);
  const born = user?.created_at;
  useEffect(() => {
    if (!due) return;
    if (newAccount(born, Date.now())) {
      keepSeen(NEWS.map(item => item.id));
      return;
    }
    const look = () => {
      // Not marked as seen: they wait in the menu and for the next visit.
      if (Date.now() > until.current!) return window.clearInterval(timer);
      // Which news are theirs is not known until the site says whether they have a bought space.
      if (paying() || paidAccessState().paid === null) return;
      if (failed.current || unseen(newsFor(latest.current).map(item => item.id)).length === 0)
        return;
      if (!pageActedOn() && !pageHoldsWork()) void show(null);
    };
    const timer = window.setInterval(look, NEWS_LOOK_MS);
    look();
    return () => window.clearInterval(timer);
  }, [born, due, show]);

  if (!showing) return null;
  const { Screen } = showing;
  const close = () => {
    analytics.track('whats_new_closed', { duration_ms: Date.now() - showing.at });
    setShowing(null);
  };
  const offered =
    update?.state?.kind === 'available' &&
    !update.state.back &&
    !appHasNews(agentVersion, newsVersion());
  return (
    <Screen
      version={newsVersion()}
      items={showing.items}
      also={alsoFor(world)}
      returnFocus={showing.from}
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
        navigateTo(item.go(spaceFor(item, world.spaces)));
      }}
    />
  );
}
