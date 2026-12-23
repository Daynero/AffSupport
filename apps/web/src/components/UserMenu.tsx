import { useRef, useState } from 'react';
import {
  BookOpen,
  ChevronDown,
  CircleUserRound,
  Gift,
  KeyRound,
  Languages,
  LayoutGrid,
  LifeBuoy,
  LogOut,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Snowflake,
  type LucideIcon
} from 'lucide-react';
import { Button, DropdownMenu, type MenuEntry } from './ui/index';
import { ICON_SIZE, ICON_STROKE } from './icons';
import { useAuth } from '../auth/AuthContext';
import { useOptionalAgentStatus } from '../AgentContext';
import { openNativeAppUpdate } from '../updates/openNativeAppUpdate';
import { openWhatsNew } from '../updates/whats-new/open';
import { behaviourFlag } from '../lib/feature-flags';
import { useI18n } from '../i18n';
import { navigateTo, useBrowserRoute } from '../lib/navigation';
import { useHolidayEnabled } from '../lib/holiday-switch';
import { analytics } from '../analytics/service';
import { useCellsKnown } from '../credits/access';
import { REFERRAL } from '../lib/tariff-plans';
import { LazyReferralInfoDialog } from './LazyReferralInfoDialog';
import { REFERRAL_UI_ENABLED } from '../lib/referral-flag';
import { SupportDialog } from './SupportDialog';
import { UserAvatar } from './UserAvatar';
import { useHasSavedKeys } from '../two-factor/saved-keys';
import { KNOWLEDGE_UI_ENABLED } from '../lib/knowledge-flag';

/**
 * The account menu (024, US27).
 *
 * What was wrong. The menu was a hand-rolled dropdown: a column of six bare
 * text rows, no icons, no grouping, nothing to say which of them was the place
 * the reader was already standing in, and a separator only before "Sign out".
 * It looked like a 2015 dropdown because it was built like one — its own
 * arrow-key walk, its own focus dance — while every other menu in the product
 * had already moved to the inventory's `DropdownMenu`.
 *
 * What a buyer wants from this corner, in the order they want it: get to
 * their space; manage the account; find help; sign out. That order is the
 * menu. Theme and language are two rows of it, before the way out (092, W4):
 * the bar keeps the cells, the limit, the connection and this button.
 *
 * What changed and why.
 * - It is the inventory `DropdownMenu` — the space's menu in the workspace
 *   header is the same component with the same sections, so the product has
 *   one menu, not two. Keyboard walk, typeahead, Escape and focus return come
 *   with it instead of being maintained here.
 * - The identity is the first section's header: avatar, name, e-mail. It is
 *   read, not pressed, and the e-mail is muted and truncated because it is the
 *   one line here that can be forty characters long.
 * - Places, then help, then the way out. Each row carries an icon, and the
 *   place the reader is on says "You are here" — the thing the old menu never
 *   said.
 * - Sign out is last, on its own, in the error colour — the destructive item
 *   is quieter than its neighbours and never next to them.
 * - The trigger is the inventory `Button`: avatar, name and a chevron in
 *   a pill at the small control height, so it stands on the same baseline as
 *   the chips beside it. Under 720px only the avatar remains.
 */
export function UserMenu() {
  const cells = useCellsKnown();
  const { user, profile, isAdmin, signOut, status } = useAuth();
  const { t, language, setLanguage } = useI18n();
  const holiday = useHolidayEnabled();
  const route = useBrowserRoute();
  const agent = useOptionalAgentStatus();
  // The update dialog is otherwise reachable only while an update is under way: a
  // cancelled optional update had no way back short of waiting for the next offer
  // (next QA, 2026-11-17). The dialog itself offers «Перевірити оновлення».
  const appUpdates =
    agent?.connection === 'connected' &&
    agent.capabilities.includes('native-app-updates-v1') &&
    agent.agentRuntime?.nativeAppUpdateStatus !== 'unsupported';
  const [open, setOpen] = useState(false);
  const [technicalSupportOpen, setTechnicalSupportOpen] = useState(false);
  const [referralOpen, setReferralOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const savedKeys = useHasSavedKeys(user?.id, open);
  const email = profile?.email || user?.email || '';
  const fullName = profile?.display_name || '';
  // The whole name, cut by the stylesheet when it is long: a first name alone
  // turned "Beta Tester" into "Beta", which is nobody.
  const shortName = fullName || email.split('@')[0] || '';
  const here = (path: string) =>
    route === path || route.startsWith(`${path}/`) || route.startsWith(`${path}?`);
  const hereMark = <span className="user-menu-here">{t('userMenuHere')}</span>;

  const openTechnicalSupport = () => {
    setTechnicalSupportOpen(true);
    analytics.track('support_opened', { source_kind: 'technical_support' });
  };

  const icon = (Icon: LucideIcon) => (
    <Icon size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
  );

  const items: MenuEntry[] = [
    /* The reader, as a section header: a React Aria collection is built from
       items, sections and headers, so the identity rides as the first
       section's header rather than as a stray element the menu would reject. */
    {
      heading: (
        <span className="user-menu-identity">
          <UserAvatar
            url={profile?.avatar_url}
            name={fullName}
            email={email}
            alt={t('avatarAlt')}
            size="medium"
          />
          <span className="user-menu-identity-copy">
            <strong>{fullName || email}</strong>
            {fullName && <span>{email}</span>}
          </span>
        </span>
      )
    },
    {
      id: 'spaces',
      label: t('teamWorkspace'),
      icon: icon(LayoutGrid),
      trailing: here('/team') ? hereMark : undefined,
      onSelect: () => navigateTo('/team')
    },
    {
      id: 'account',
      label: t('account'),
      icon: icon(CircleUserRound),
      trailing: here('/account') ? hereMark : undefined,
      onSelect: () => navigateTo('/account')
    },
    // The page of keys saved in Soty has no tile any more; whoever has some finds it here.
    ...(savedKeys
      ? [
          {
            id: 'saved-keys',
            label: t('twoFactorNotebook'),
            icon: icon(KeyRound),
            trailing: here('/2fa') ? hereMark : undefined,
            onSelect: () => navigateTo('/2fa')
          } satisfies MenuEntry
        ]
      : []),
    ...(REFERRAL_UI_ENABLED
      ? [
          {
            // «Приведи друга · 15 %» (093): the rules window, the same one the pricing page opens.
            id: 'referral',
            label: t('referralBannerTitle'),
            icon: icon(Gift),
            trailing: language === 'uk' ? `${REFERRAL.percent} %` : `${REFERRAL.percent}%`,
            onSelect: () => setReferralOpen(true)
          }
        ]
      : []),
    'separator',
    ...(appUpdates
      ? [
          {
            id: 'app-update',
            label: t('appUpdateMenu'),
            icon: icon(RefreshCw),
            onSelect: openNativeAppUpdate
          } satisfies MenuEntry
        ]
      : []),
    ...(behaviourFlag('whatsNew')
      ? [
          {
            id: 'whats-new',
            // Two words not worth a line in the locale files every reader downloads first.
            label: language === 'uk' ? 'Що нового' : 'What’s new',
            icon: icon(Sparkles),
            onSelect: () => openWhatsNew('menu', trigger.current)
          } satisfies MenuEntry
        ]
      : []),
    {
      id: 'support',
      label: t('technicalSupport'),
      icon: icon(LifeBuoy),
      onSelect: openTechnicalSupport
    },
    /* 094 — the atlas of the product's places, one entry; its code arrives on the press. */
    ...(KNOWLEDGE_UI_ENABLED
      ? [
          {
            id: 'knowledge',
            label: t('knowledgeAtlas'),
            icon: icon(BookOpen),
            onSelect: () =>
              void import('../knowledge/KnowledgeRoot').then(root =>
                root.openKnowledgeAtlas({ source: 'menu' })
              )
          } satisfies MenuEntry
        ]
      : []),
    ...(isAdmin
      ? [
          {
            id: 'admin',
            label: t('adminPanel'),
            icon: icon(ShieldCheck),
            trailing: here('/admin') ? hereMark : undefined,
            onSelect: () => navigateTo('/admin')
          } satisfies MenuEntry
        ]
      : []),
    /* Language lives here, not in the bar (092, W4): one row, naming the value
       it has now; pressing it switches to the other. The bar keeps cells, limit, connection and
       this menu.
       The holiday decorations' switch sits here in a season only (the same hook as /account, so
       one event). NEIGHBOURS: «Атлас» lands in this group later (its own wave). Keep it together. */
    'separator',
    {
      id: 'language',
      label: t('language'),
      icon: icon(Languages),
      trailing: language === 'uk' ? 'Українська' : 'English',
      ariaLabel: `${t('language')}: ${language === 'uk' ? 'Українська' : 'English'}`,
      onSelect: () => setLanguage(language === 'uk' ? 'en' : 'uk')
    },
    ...(holiday.holiday
      ? [
          // Its own section: a ticked row turns the section it stands in into checkboxes, and
          // language is a command.
          'separator' as const,
          {
            id: 'holiday',
            label: t('accountHolidayDecorations'),
            icon: icon(Snowflake),
            checked: holiday.enabled,
            toggle: true,
            keepOpen: true,
            onSelect: () => holiday.setEnabled(!holiday.enabled)
          } satisfies MenuEntry
        ]
      : []),
    'separator',
    {
      id: 'sign-out',
      label: t('signOut'),
      icon: icon(LogOut),
      destructive: true,
      disabled: status === 'signing-out',
      onSelect: () => void signOut()
    }
  ];

  return (
    <div className="user-menu">
      <Button
        ref={trigger}
        variant="ghost"
        size="sm"
        className="user-menu-trigger"
        aria-label={t('userMenu')}
        aria-haspopup="menu"
        aria-expanded={open}
        leading={
          <UserAvatar
            url={profile?.avatar_url}
            name={fullName}
            email={email}
            alt={t('avatarAlt')}
            size="small"
          />
        }
        trailing={<ChevronDown size={14} strokeWidth={ICON_STROKE} aria-hidden="true" />}
        onClick={() => setOpen(true)}
      >
        {shortName}
      </Button>
      <DropdownMenu
        open={open}
        onClose={() => setOpen(false)}
        anchor={trigger}
        placement="bottom-end"
        minWidth={296}
        label={t('userMenu')}
        className="user-menu-panel"
        items={items}
      />
      {technicalSupportOpen && (
        <SupportDialog
          onClose={() => setTechnicalSupportOpen(false)}
          returnFocus={trigger.current}
        />
      )}
      {referralOpen && (
        <LazyReferralInfoDialog cells={cells} onClose={() => setReferralOpen(false)} />
      )}
    </div>
  );
}
