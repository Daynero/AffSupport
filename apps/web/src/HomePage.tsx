import { workspaceAnnouncementEnabled } from './lib/feature-flags';
/*
 * The tools home (024, US28) — rethought from the daily visit, not the first one.
 *
 * ## What was wrong
 *
 * The page was built as a catalogue for somebody deciding whether to use Soty,
 * and it is opened many times a day by somebody who already does.
 *
 * - Seven honey buttons on one surface. `primary` is "the one action this screen
 *   exists for" (docs/DESIGN.md); seven of them is none of them.
 * - «Готово до роботи», six times. It was never about the tool: it printed the
 *   local app's connection state under every tile, so one fact was said six
 *   times and the only tile it did not apply to — the browser-only 2FA notebook
 *   — said it too.
 * - A paragraph of pitch per tile. Read once, on the first day, then scrolled
 *   past forever; it made every tile 290px tall and pushed half the tools under
 *   the fold on a laptop.
 * - Only the button looked pressable. The card did take the click, but as a
 *   `role="button"` on an `<article>`: no address, so no middle-click, no
 *   "open in new tab", no link preview.
 * - Spaces — the place its users actually live in — was one announcement card
 *   with an «В розробці» chip nothing in the code backs (`teamWorkspace` is not
 *   a protected flag; access is decided by membership). Getting into *your*
 *   space took a click here, a resolver, and sometimes a lobby.
 * - A centred hero title over a page that is not a hero: it sat off the
 *   header's axis (80% against `--shell-width`), so nothing on the screen lined
 *   up with the logo above it.
 *
 * ## What the buyer needs, in the order they need it
 *
 * 1. Into my space in one click — the one I was last in, first.
 * 2. Or straight to a tool — find it by row, not by scanning six cards.
 * 3. Know at a glance whether the local app is running, because five of the six
 *    tools need it — said once, where the eye starts, with the way to fix it.
 *
 * The benchmarks agree on the shape. Raycast and Linear put the thing you were
 * just doing first and make every row one keystroke away. Google Workspace's
 * app tiles are icon + name, links all the way down, and carry no buttons.
 * Frame.io's home leads with your projects and keeps the product's own news out
 * of the way. None of them puts a call-to-action button inside a tile: the tile
 * *is* the action.
 *
 * ## The anatomy, top to bottom
 *
 * - A header row on the content axis: «Інструменти» left, the local app's state
 *   as one Badge right — with «Як запустити» beside it when there is something
 *   to do about it. That replaces six readiness lines.
 * - A panel under it only when the state needs an action nothing else carries
 *   (pair, update, reload, blocked) or when this browser has never met the app
 *   at all — real onboarding. Somebody whose app is merely closed gets the badge
 *   and the link, not an offer to install software they already run (D2).
 * - Spaces: the spaces themselves, remembered one first, each a link to its own
 *   address. Nobody's member yet — one tile that creates the first space; the
 *   empty state carries the action, not a sentence about where it lives.
 * - Tools in three columns named by the errand — video, landing pages, other.
 *   A tile is icon, name, one line of caption, and it is a link. The only thing
 *   a tile ever adds is the reason it will not open right now: «Потрібен
 *   локальний застосунок». Nothing is said while everything is fine.
 *
 * ## What the second pass changed (the owner, 024: "дрібно, і щоразу доводиться
 * читати, куди тицьнути")
 *
 * - Three *rows* of a three-wide grid meant two of them ended in blank cells:
 *   six tools read as a small cluster in a wide dark panel. One column per
 *   group fills the width, and — the point — a tool never moves: the compressor
 *   is the top of the first column on every visit, so the hand learns the page
 *   and the eye stops reading it.
 * - The icon was a 26px outline in a 44px plate, six of them the same violet:
 *   nothing to recognize, so the name had to be read. It is 32px in 52px now,
 *   which is what carries recognition; the name is bold above a quieter caption
 *   rather than the same weight beside it.
 * - The group label was 11px uppercase muted — a whisper announcing a grouping
 *   that then did no work. It is caption-sized and in the text colour.
 * - A single space sat at a third of the width with two empty cells beside it.
 *   The spaces row now fills whatever it is given: one space is a wide way in,
 *   three share the row.
 * - And spaces are no longer offered to people who cannot have one. The
 *   workspace opens in batches (`can_access_team_workspace`; `create_team`
 *   answers a stranger with a refusal), so a new customer's first sight used to
 *   be «Створіть перший простір» — above the tools that work — leading to a
 *   waiting-list gate. Asked here: inside the gate it is the first row and an
 *   offer, outside it is the last row and a fact.
 *
 * There is no primary button on this page, deliberately: a launcher has no
 * single action, and an honest zero reads calmer than a dishonest seven.
 */
import { useEffect, useId, useMemo, useState, type MouseEvent, type ReactNode } from 'react';
import { ArrowRight, Clapperboard, LayoutDashboard, Lock, Plus } from 'lucide-react';
import { Onboarding } from './App';
import { useAgent, type Availability } from './AgentContext';
import { useI18n, type TranslationKey } from './i18n';
import { analytics } from './analytics/service';
import { agentKnown } from './api/pairing-token';
import { teamApi, type TeamContextSnapshot } from './api/team';
import { insertsExportSupported, type SpaceAccess } from '@video-compressor/shared';
import { formatTariffShortDay } from './team/tariffs/format';
import { Alert, Badge, Button, Card, Skeleton } from './components/ui/index';
import { ReconnectAction } from './components/ReconnectAction';
import { ICON_SIZE, ICON_STROKE } from './components/icons';
import FeatureLockDialog from './components/FeatureLockDialog';
import { useAgentLock } from './agent-lock/AgentLockProvider';
import { canInstallAgentHere } from './lib/platform';
import type { ConnectionState } from './connection';
import { isLocked } from './lib/feature-flags';
import { INSERTS_PATH } from './inserts/path';
import { usePageEntrance } from './lib/navigation';
import {
  catalogueByGroup,
  catalogueTools,
  type AgentWebTool,
  type WebTool,
  type WebToolGroup
} from './lib/tool-registry';
import { spaceReadiness } from './team/lobby/SpaceCard';
import { buildTeamRoute, teamResolverRoute } from './team/routes';
import { readRememberedSpaceId, useTeam } from './team/TeamContext';

/** The home shortcut is the last space visited; the heading link opens the full lobby. */
const HOME_SPACES = 1;

const GROUP_LABEL: Record<WebToolGroup, TranslationKey> = {
  video: 'homeGroupVideo',
  landing: 'homeGroupLanding',
  other: 'homeGroupOther'
};

/** The same words the header's badge uses: one fact must not have two spellings. */
const STATUS_LABEL: Record<ConnectionState, TranslationKey> = {
  checking: 'connectingAgent',
  connecting: 'lookingForAgent',
  connected: 'agentConnected',
  // A way of working, not a fault (077) — the same words the header's badge uses.
  not_installed_or_not_running: 'agentChipNone',
  pairing_required: 'agentReady',
  agent_update_required: 'agentUpdateRequired',
  web_update_required: 'webUpdateRequired',
  connection_blocked: 'linkBrowserBlocked',
  entitlement_blocked: 'entitlementBlocked',
  disconnected: 'agentDisconnected'
};

/**
 * States whose way out is an action only the inline panel has — pair, update,
 * reload, reopen through the app. The setup dialog offers none of them.
 */
const NEEDS_PANEL: ReadonlySet<ConnectionState> = new Set<ConnectionState>([
  'pairing_required',
  'agent_update_required',
  'web_update_required',
  'connection_blocked',
  'entitlement_blocked'
]);

/** What a tile says under its caption for each reason it will not open; nothing when it will. */
const TILE_NOTE: Record<Availability, TranslationKey | undefined> = {
  ready: undefined,
  disconnected: 'toolTileNeedsSoty',
  too_old: 'agentUpdateRequired',
  blocked: 'linkBrowserBlocked',
  account: 'entitlementBlocked'
};

/** States the setup dialog answers: open the app, or get it. */
const DIALOG_HELPS: ReadonlySet<ConnectionState> = new Set<ConnectionState>([
  'not_installed_or_not_running',
  'disconnected'
]);

const AGENT_INVITE_DISMISSED_KEY = 'soty.agentInvite.dismissed';

function agentInviteDismissed(): boolean {
  try {
    return window.localStorage.getItem(AGENT_INVITE_DISMISSED_KEY) === '1';
  } catch {
    // Storage refused (a private window): the invitation is simply shown again.
    return false;
  }
}

function dismissAgentInvite(): void {
  try {
    window.localStorage.setItem(AGENT_INVITE_DISMISSED_KEY, '1');
  } catch {
    // Not remembered, then; it is still put away for this visit.
  }
}

/** A click the browser should keep: a new tab, a new window, a download. */
function plainClick(event: MouseEvent<HTMLAnchorElement>): boolean {
  return !(
    event.defaultPrevented ||
    event.button !== 0 ||
    event.metaKey ||
    event.ctrlKey ||
    event.shiftKey ||
    event.altKey
  );
}

function roleKey(role: TeamContextSnapshot['role']): TranslationKey {
  if (role === 'owner') return 'teamRoleOwner';
  if (role === 'admin') return 'teamRoleAdmin';
  if (role === 'editor') return 'teamRoleEditor';
  return 'teamRoleViewer';
}

/**
 * A tile: a Card whose title is a link stretched over the whole of it.
 *
 * The inventory's Card cannot be an anchor, and should not be: a link's name is
 * everything inside it, so an anchor-card is announced as "Video Compressor
 * Make videos smaller on this computer Needs the local app, link". Here the
 * link is the title, its name is the title, and the caption and the note
 * describe it (`aria-describedby`) — while the pointer still gets the whole
 * surface, because the link's `::after` covers the card (home.css).
 */
function Tile({
  href,
  onFollow,
  icon,
  artwork,
  title,
  caption,
  note,
  locked = false,
  badge,
  trailing,
  quiet = false
}: {
  /** Absent for a tile that goes nowhere yet — a tool that is only announced. */
  href?: string;
  onFollow?: () => void;
  icon: ReactNode;
  /** Decorative artwork reserved for the wider space banner. */
  artwork?: ReactNode;
  title: string;
  caption?: ReactNode;
  /** Why it will not simply open right now. Muted, and never colour alone. */
  note?: ReactNode;
  /** The note is a lock: Soty on a computer runs this, and the tile still opens (077). */
  locked?: boolean;
  badge?: ReactNode;
  trailing?: ReactNode;
  quiet?: boolean;
}) {
  const id = useId();
  const described = [caption ? `${id}-caption` : null, note ? `${id}-note` : null]
    .filter(Boolean)
    .join(' ');
  return (
    <Card
      as="li"
      interactive={Boolean(href)}
      className={`${quiet ? 'home-tile is-quiet' : 'home-tile'}${artwork ? ' has-artwork' : ''}`}
      /* The card of what it opens (058): going there it grows into the page,
         and the page folds back into it (lib/navigation.ts, heroFor). */
      data-morph={
        href ? (/^\/team\/[^/?#]+/u.exec(href)?.[0] ?? href.split(/[?#]/u, 1)[0]) : undefined
      }
    >
      {artwork && (
        <span className="home-tile-artwork" aria-hidden="true">
          {artwork}
        </span>
      )}
      <span className="home-tile-icon" aria-hidden="true">
        {icon}
      </span>
      <div className="home-tile-copy">
        <div className="home-tile-heading">
          <h4 className="home-tile-title">
            {href ? (
              <a
                className="home-tile-link"
                href={href}
                aria-describedby={described || undefined}
                onClick={event => {
                  if (!plainClick(event)) return;
                  event.preventDefault();
                  onFollow?.();
                }}
              >
                {title}
              </a>
            ) : (
              title
            )}
          </h4>
          {badge}
        </div>
        {caption && (
          <p className="home-tile-caption" id={`${id}-caption`}>
            {caption}
          </p>
        )}
        {note && (
          <p className={locked ? 'home-tile-note is-locked' : 'home-tile-note'} id={`${id}-note`}>
            {locked && <Lock strokeWidth={ICON_STROKE} aria-hidden="true" />}
            {note}
          </p>
        )}
      </div>
      {trailing && (
        <span className="home-tile-trailing" aria-hidden="true">
          {trailing}
        </span>
      )}
    </Card>
  );
}

export default function HomePage({ navigate }: { navigate: (path: string) => void }) {
  const { t, language } = useI18n();
  const {
    connection,
    connectedOnce,
    reconnect,
    toolAvailable,
    toolAvailability,
    teamWorkspaceAvailability,
    toolContracts
  } = useAgent();
  const { teams, loading: teamsLoading } = useTeam();
  const entering = usePageEntrance();
  const spacesTitleId = useId();
  const [help, setHelp] = useState(false);
  const [lockedTool, setLockedTool] = useState<WebTool | null>(null);
  // Video inserts are not a registry tool (they read spaces, not a tool contract of their own),
  // so their tile and its acknowledgement are kept here, beside the video tools.
  const [insertsLocked, setInsertsLocked] = useState(false);
  const agentLock = useAgentLock();
  /* The invitation to install, said once and put away for good when asked (077). */
  const [inviteDismissed, setInviteDismissed] = useState(agentInviteDismissed);
  const connected = connection === 'connected';
  // The inserts tile says what the agent tiles say: reading the voiceover and rendering need
  // Soty on the computer, and an agent without the inserts contract needs an update.
  const insertsNote =
    connection === 'checking'
      ? undefined
      : TILE_NOTE[
          connected && !insertsExportSupported(toolContracts)
            ? 'too_old'
            : teamWorkspaceAvailability
        ];

  useEffect(() => {
    document.title = 'Soty — Tools';
    document
      .querySelector('meta[name="description"]')
      ?.setAttribute('content', 'A collection of local Soty tools for working with your files.');
    analytics.track('home_viewed', {});
    for (const tool of catalogueTools) {
      analytics.track('tool_impression', { tool_identifier: tool.analyticsId });
    }
  }, []);

  const openTool = (tool: WebTool) => {
    analytics.track('tool_open_clicked', { tool_identifier: tool.analyticsId });
    // Web-only access gate: a protected, not-yet-unlocked tool shows the
    // developer-pass modal instead of opening.
    if (tool.featureFlag && isLocked(tool.featureFlag)) {
      setLockedTool(tool);
      return;
    }
    // A browser tool has nothing to wait for. Running it through the checks
    // below would offer to install software it never calls, to someone whose
    // only problem is that the local app happens to be closed.
    if (tool.runtime === 'browser') {
      navigate(tool.path);
      return;
    }
    if (connected && toolAvailable(tool.id)) {
      navigate(tool.path);
      return;
    }
    // The tile said Soty on a computer runs this; pressing it anyway is asking what it is
    // and how to get it (077). The tool's own page answers both — it is no longer empty —
    // where a dialog over the home page could only answer the second, and a link to the
    // tool from anywhere else lands on the same answer.
    analytics.track(connected ? 'tool_blocked_incompatible' : 'blocked_action_attempted', {
      tool_identifier: tool.analyticsId,
      action_identifier: 'open_tool',
      outcome: 'blocked'
    });
    navigate(tool.path);
  };

  /**
   * Unanswered invitations, counted for the spaces row.
   *
   * Strictly non-blocking: the home screen must render for people with no team
   * access at all, so a failed or forbidden probe simply means no badge rather
   * than an error anywhere (finding I1).
   */
  const [pendingInvitations, setPendingInvitations] = useState(0);
  useEffect(() => {
    let active = true;
    void teamApi
      .listMyInvitations()
      .then(invitations => {
        if (active) {
          setPendingInvitations(
            invitations.filter(invitation => invitation.state === 'pending').length
          );
        }
      })
      .catch(() => {
        if (active) setPendingInvitations(0);
      });
    return () => {
      active = false;
    };
  }, []);

  /*
   * May this person have a space at all? Only asked when they are in none — being in one is the
   * answer. Never blocking and never an error: the home screen renders for somebody with no team
   * access whatsoever, and "not yet" is a perfectly good answer to draw (finding I1).
   */
  /*
   * 034 — the same question as the team surface asks (`get_my_space_access`), once: it also says
   * whose term is running out and which space is paused, which the tile shows to its owner.
   */
  const [access, setAccess] = useState<SpaceAccess | null>(null);
  useEffect(() => {
    if (teamsLoading) return;
    let active = true;
    void teamApi.getMySpaceAccess().then(value => {
      if (active) setAccess(value);
    });
    return () => {
      active = false;
    };
  }, [teams.length, teamsLoading]);
  const pausedSpaces = (access?.teams ?? []).filter(team => team.accessState === 'blocked');
  const spacesOpen: boolean | null =
    teams.length > 0
      ? true
      : access === null
        ? null
        : access.mode === 'workspace' || pausedSpaces.length > 0;
  /* Keep the workspace entry in the same place before and after joining. */
  const spacesFirst = true;
  /* Reserve the workspace row while access refreshes, including return navigation. */
  const spacesKnown = true;

  /* Read once: the provider rewrites the stored id as spaces are entered, and
     a row that reshuffled itself while being looked at would be worse than one
     that is a visit out of date. */
  const rememberedSpaceId = useMemo(() => readRememberedSpaceId(), []);
  const spaces = useMemo(
    () =>
      [...teams]
        // Keep the last visited space first, then use the server order as a safe fallback when
        // the remembered space is no longer available.
        .sort(
          (first, second) =>
            Number(second.id === rememberedSpaceId) - Number(first.id === rememberedSpaceId)
        )
        .slice(0, HOME_SPACES),
    [rememberedSpaceId, teams]
  );

  /* The first agent tool stands in for "the local app" when the setup dialog is
     opened from the status line rather than from a tile: the dialog is about
     the application, and only its analytics care which tool asked. */
  const anyAgentTool = catalogueTools.find(
    (tool): tool is AgentWebTool => tool.runtime === 'agent'
  );
  /*
   * Someone who has never had Soty here (077). They used to be met by the install panel,
   * above their spaces and with no way to put it away: the first thing the product said
   * was "install something first", to a person who may have come to read a task from a
   * borrowed laptop. They are now shown their spaces, and one line that says what Soty on
   * a computer adds — with a way to get it and a way to say "not now" that is remembered.
   * A phone is not offered what it cannot run.
   */
  const firstVisit =
    (connection === 'not_installed_or_not_running' || connection === 'connecting') &&
    !connectedOnce &&
    !agentKnown();
  const showInvite = firstVisit && !inviteDismissed && canInstallAgentHere();
  // The panel is for a Soty that is here and needs something done — pair, update, reload.
  const showPanel = NEEDS_PANEL.has(connection);
  const offerHowToStart = !showPanel && DIALOG_HELPS.has(connection) && Boolean(anyAgentTool);
  const statusColor = connected
    ? 'success'
    : connection === 'checking' ||
        connection === 'connecting' ||
        // Working without Soty is not a warning (077); a link that dropped still is.
        (connection === 'not_installed_or_not_running' && !connectedOnce)
      ? 'neutral'
      : 'warning';
  // D2. Someone who has connected before is looking at a dropped connection,
  // not at an installation problem, and the words should say so.
  const statusLabel =
    !connected && connectedOnce && DIALOG_HELPS.has(connection)
      ? t('agentReconnecting')
      : t(STATUS_LABEL[connection]);

  const allSpacesHref = teamResolverRoute({ showAll: true });

  /* 034, US7.5 — what the owner is told on the tile: the last day when the term is running
     out, "paused" when it has. Members see neither; the server says who owns what. */
  const tariffBadge = (spaceId: string) => {
    const tariff = access?.teams.find(team => team.teamId === spaceId)?.tariff;
    if (!tariff || !tariff.isOwner) return undefined;
    if (tariff.state === 'blocked') {
      return (
        <Badge color="neutral" variant="soft" size="xs">
          {t('tariffStatePaused')}
        </Badge>
      );
    }
    if (tariff.state !== 'expiring' && tariff.state !== 'grace') return undefined;
    const day = tariff.state === 'grace' ? tariff.graceUntil : tariff.endsOn;
    return (
      <Badge color={tariff.state === 'grace' ? 'error' : 'warning'} variant="soft" size="xs">
        {t('tariffHomeUntil', { date: formatTariffShortDay(day, language) })}
      </Badge>
    );
  };
  const createSpaceHref = teamResolverRoute({ create: true });

  /*
   * Spaces are the first thing here for somebody who has one, and the last for somebody who
   * cannot have one yet (024). The workspace opens gradually — `can_access_team_workspace`
   * decides — and the home screen used to lead with "create your first space" for everybody,
   * which for a person outside the gate was a button that ended at a waiting list, above the
   * tools that do work. Asked here, the answer decides both the words and the order.
   */
  const spacesSection = (
    <section className="home-section home-section--spaces" aria-labelledby={spacesTitleId}>
      <div className="home-section-head">
        <h3 className="home-section-title" id={spacesTitleId}>
          {t('teamWorkspace')}
        </h3>
        {(teams.length > 0 || pendingInvitations > 0) && (
          <a
            className="home-section-link"
            href={allSpacesHref}
            aria-label={
              pendingInvitations > 0
                ? t('teamWorkspaceWithInvitations', { count: pendingInvitations })
                : undefined
            }
            onClick={event => {
              if (!plainClick(event)) return;
              event.preventDefault();
              navigate(allSpacesHref);
            }}
          >
            {pendingInvitations > 0 && (
              <Badge color="info" variant="soft">
                {t('teamInvitationBadge', { count: pendingInvitations })}
              </Badge>
            )}
            {t('homeAllSpaces')}
            <ArrowRight size={ICON_SIZE - 4} strokeWidth={ICON_STROKE} aria-hidden="true" />
          </a>
        )}
      </div>

      {teamsLoading && teams.length === 0 ? (
        <Skeleton shape="block" label={t('teamWorkspace')} className="home-spaces-loading" />
      ) : spaces.length > 0 ? (
        <ul className="home-grid">
          {spaces.map(space => {
            const readiness = spaceReadiness(space);
            // Only a connected space has somewhere to go; the lobby is
            // where an unfinished one is resumed or waited for.
            const href =
              readiness === 'ready' ? buildTeamRoute({ spaceId: space.id }) : allSpacesHref;
            return (
              <Tile
                key={space.id}
                href={href}
                onFollow={() => navigate(href)}
                icon={<LayoutDashboard />}
                artwork={
                  <>
                    <span className="home-tile-boxes-frame">
                      <img className="home-tile-boxes" src="/workspace-banner.png" alt="" />
                    </span>
                    <img className="home-tile-bee" src="/workspace-bee.png" alt="" />
                  </>
                }
                title={space.name}
                badge={tariffBadge(space.id)}
                caption={t(roleKey(space.role))}
                note={
                  readiness === 'setup_incomplete'
                    ? t('teamSpaceCardContinueSetup')
                    : readiness === 'preparing'
                      ? t('teamSpaceCardPreparingHint')
                      : undefined
                }
                trailing={
                  readiness === 'ready' ? (
                    <>
                      {t('teamSpaceCardEnter')}
                      <ArrowRight size={ICON_SIZE - 4} strokeWidth={ICON_STROKE} />
                    </>
                  ) : undefined
                }
              />
            );
          })}
        </ul>
      ) : pausedSpaces[0] ? (
        <ul className="home-grid">
          {/* A paused space is still this person's (034, US6.2): its tile leads to the screen
              that says so, at the space's own address. */}
          <Tile
            href={buildTeamRoute({ spaceId: pausedSpaces[0].teamId })}
            onFollow={() => navigate(buildTeamRoute({ spaceId: pausedSpaces[0]!.teamId }))}
            icon={<LayoutDashboard />}
            title={pausedSpaces[0].name}
            caption={t(roleKey(pausedSpaces[0].role as TeamContextSnapshot['role']))}
            badge={
              <Badge color="neutral" variant="soft" size="xs">
                {t('tariffStatePaused')}
              </Badge>
            }
          />
        </ul>
      ) : (
        <ul className="home-grid">
          {/* Outside the gate the tile says what a space is and how to get one (034, US7.5): it
              leads to the closed entry until the announcement, then to the retained showcase. */}
          <Tile
            href={spacesOpen ? createSpaceHref : allSpacesHref}
            onFollow={() => navigate(spacesOpen ? createSpaceHref : allSpacesHref)}
            icon={
              spacesOpen ? <Plus size={ICON_SIZE} strokeWidth={ICON_STROKE} /> : <LayoutDashboard />
            }
            artwork={
              <>
                <span className="home-tile-boxes-frame">
                  <img className="home-tile-boxes" src="/workspace-banner.png" alt="" />
                </span>
                <img className="home-tile-bee" src="/workspace-bee.png" alt="" />
              </>
            }
            title={t(
              spacesOpen
                ? 'teamSpaceEmptyAction'
                : workspaceAnnouncementEnabled
                  ? 'tariffHomeTitle'
                  : 'spaceComingSoonTitle'
            )}
            caption={t(
              spacesOpen
                ? 'teamSpaceEmptyBody'
                : workspaceAnnouncementEnabled
                  ? 'tariffHomeCaption'
                  : 'spaceComingSoonBody'
            )}
            trailing={
              spacesOpen || !workspaceAnnouncementEnabled ? undefined : (
                <>
                  {t('tariffHomeHow')}
                  <ArrowRight size={ICON_SIZE - 4} strokeWidth={ICON_STROKE} />
                </>
              )
            }
          />
        </ul>
      )}
    </section>
  );

  return (
    <>
      <main className={entering ? 'home page-enter' : 'home'}>
        {/* A `div`, not a `header`: the shell has the page's one header, and a
            second landmark of the same kind would need a name to be told apart. */}
        {/* Hidden while the panel below is shown, too (070, 9k): the panel says the same fact and
            carries the way out, and the header already has the chip — three statements of one fact
            stacked in the top 200 px of the page. */}
        <div className="home-head" hidden={connection === 'connected' || showPanel || showInvite}>
          {/* Only when there is something to say. The header above already
              carries "connected" on every page; repeating it four lines lower
              put the same green chip on the screen twice. What the header does
              not offer is the way out of "not running", so that is when the
              page speaks. */}
          <div className="home-status" hidden={connection === 'connected'}>
            {/* The live region is the fact alone: a button inside one is read
                out again every time the fact changes. */}
            <Badge
              role="status"
              color={statusColor}
              variant="soft"
              size="md"
              className="home-status-badge"
              leading={<span className="home-status-dot" />}
            >
              {statusLabel}
            </Badge>
            {/* The way back, beside the fact (032, FR-010): the panel below has
                its own action when it is shown, so this one only speaks when
                the panel does not. */}
            {!showPanel && DIALOG_HELPS.has(connection) && <ReconnectAction surface="home" />}
            {offerHowToStart && anyAgentTool && (
              <Button
                variant="link"
                size="sm"
                aria-haspopup="dialog"
                onClick={() => agentLock.explain({ tool: anyAgentTool.id })}
              >
                {t('homeHowToStart')}
              </Button>
            )}
          </div>
        </div>

        {showInvite && !showPanel && (
          <Alert
            color="neutral"
            variant="soft"
            live="none"
            className="home-agent-invite"
            title={t('homeAgentInviteTitle')}
            action={
              <>
                <Button
                  size="sm"
                  color="primary"
                  aria-haspopup="dialog"
                  onClick={() => agentLock.explain({ tool: anyAgentTool?.id })}
                >
                  {t('agentLockInstall')}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  color="neutral"
                  onClick={() => {
                    dismissAgentInvite();
                    setInviteDismissed(true);
                  }}
                >
                  {t('homeAgentInviteLater')}
                </Button>
              </>
            }
          >
            {t('homeAgentInviteBody')}
          </Alert>
        )}

        {showPanel && (
          <div className="home-panel">
            <Onboarding
              state={connection}
              help={help}
              setHelp={setHelp}
              connect={reconnect}
              t={t}
            />
          </div>
        )}

        {spacesKnown && spacesFirst && spacesSection}

        {/*
         * One column per errand, side by side (024).
         *
         * Three rows of a three-wide grid left the right half of two of them empty, so six tools
         * read as a small cluster in a large panel — and every visit began by reading captions,
         * because a tool moved whenever the row above it changed length. A column per group fills
         * the width, and every tool keeps the same place for ever: the compressor is the top of
         * the first column, and after a week nobody reads to find it.
         */}
        <div className="home-tools">
          {catalogueByGroup().map(({ group, tools }) => (
            <section
              className={`home-section home-section--${group}`}
              key={group}
              aria-label={t(GROUP_LABEL[group])}
            >
              <div className="home-section-head">
                <h3 className="home-section-title">{t(GROUP_LABEL[group])}</h3>
              </div>
              <ul className="home-stack">
                {tools.map(tool => {
                  const openable = tool.status !== 'coming-soon';
                  // Asked only of agent tools: a browser tool has no contract to
                  // be compatible with, and `toolAvailability` takes a `SotyToolId`.
                  // Nothing is said while the first check is still in flight —
                  // a note that appears and vanishes on every visit is noise.
                  // The reason, not a boolean (032 FR-013): "update" is only
                  // ever said of an agent that answered and is too old.
                  const noteKey =
                    !openable || tool.runtime !== 'agent' || connection === 'checking'
                      ? undefined
                      : TILE_NOTE[toolAvailability(tool.id)];
                  const note = noteKey ? t(noteKey) : undefined;
                  return (
                    <Tile
                      key={tool.id}
                      href={openable ? tool.path : undefined}
                      onFollow={() => openTool(tool)}
                      icon={<tool.icon />}
                      title={t(tool.labelKey)}
                      caption={t(tool.captionKey)}
                      note={note}
                      locked={noteKey === 'toolTileNeedsSoty'}
                      quiet={!openable}
                      badge={
                        tool.status === 'coming-soon' ? (
                          <Badge color="neutral" variant="subtle" size="xs">
                            {t('comingSoon')}
                          </Badge>
                        ) : tool.status === 'in-development' ? (
                          <Badge color="warning" variant="soft" size="xs">
                            {t('inDevelopment')}
                          </Badge>
                        ) : tool.status === 'beta' ? (
                          <Badge color="info" variant="soft" size="xs">
                            {t('betaTesting')}
                          </Badge>
                        ) : undefined
                      }
                    />
                  );
                })}
                {group === 'video' && (
                  <Tile
                    note={insertsNote && t(insertsNote)}
                    locked={insertsNote === 'toolTileNeedsSoty'}
                    href={INSERTS_PATH}
                    onFollow={() => {
                      if (isLocked('videoInserts')) setInsertsLocked(true);
                      else navigate(INSERTS_PATH);
                    }}
                    icon={<Clapperboard />}
                    title={t('insertsPageTitle')}
                    caption={t('insertsHomeCaption')}
                    badge={
                      <Badge color="warning" variant="soft" size="xs">
                        {t('inDevelopment')}
                      </Badge>
                    }
                  />
                )}
              </ul>
            </section>
          ))}
        </div>
        {spacesKnown && !spacesFirst && spacesSection}
      </main>

      {insertsLocked && (
        <FeatureLockDialog
          feature="videoInserts"
          onClose={() => setInsertsLocked(false)}
          onUnlocked={() => {
            setInsertsLocked(false);
            navigate(INSERTS_PATH);
          }}
        />
      )}
      {lockedTool?.featureFlag && (
        <FeatureLockDialog
          feature={lockedTool.featureFlag}
          onClose={() => setLockedTool(null)}
          onUnlocked={() => {
            const tool = lockedTool;
            setLockedTool(null);
            navigate(tool.path);
          }}
        />
      )}
    </>
  );
}
