import {
  launchCardState,
  launchCardLabels,
  launchCardStageLabel,
  launchCardProgress,
  campaignCountLabel,
  type LaunchCardState
} from './launchPresentation.js';
import { formatTaskDate } from '../tasks/TaskDateField';
import { useRef, useState } from 'react';
import {
  Check,
  CircleDashed,
  Clock3,
  AlertCircle,
  Square,
  Link2,
  FolderOpen,
  ListTodo,
  MoreHorizontal,
  Trash2
} from 'lucide-react';
import { teamTaskDate, type LaunchSummary } from '@video-compressor/shared';
import {
  Button,
  Card,
  Badge,
  Checkbox,
  DropdownMenu,
  IconButton,
  Progress
} from '../../components/ui/index';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons';
import { useI18n } from '../../i18n';
import { CreativePicture, useCreativePictures } from './creativePictures';
import type { LaunchCardSummary } from '../../api/launch-card-creatives';

/**
 * The launch's creatives on its card (owner, 2026-12-04): the source files as a row of small
 * pictures in the card's free space — beside the dates at its foot, two lines high — one line
 * that scrolls sideways and never makes the card taller (beta 1440×800: under the facts there
 * were 19 px to spare); a video's frames under the pointer. A press anywhere opens the launch.
 */
function LaunchCardCreatives({
  teamId,
  ids,
  total,
  kind
}: {
  teamId: string;
  ids: readonly string[];
  total: number;
  kind: LaunchSummary['creativeKind'] | null;
}) {
  const { t } = useI18n();
  const pictures = useCreativePictures(teamId, ids, kind ?? null, { readFacts: false });
  const more = total - ids.length;
  return (
    <ul className="launch-creative-tiles launch-card-creatives" aria-label={t('launchesCreatives')}>
      {ids.map(id => (
        <li key={id} className="launch-card-creative">
          <CreativePicture
            picture={pictures.picture(id)}
            sprite={pictures.sprite(id)}
            kind={kind ?? null}
          />
        </li>
      ))}
      {more > 0 && <li className="launch-card-creatives-more text-caption">+{more}</li>}
    </ul>
  );
}

/** One formatter a language for every card: building it was the costliest line of a card. */
const stamps = new Map<string, Intl.DateTimeFormat>();
function createdStamp(language: string): Intl.DateTimeFormat {
  let stamp = stamps.get(language);
  if (!stamp) {
    stamp = new Intl.DateTimeFormat(language === 'uk' ? 'uk-UA' : 'en-US', {
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit'
    });
    stamps.set(language, stamp);
  }
  return stamp;
}

export function LaunchCard({
  teamId,
  value,
  onOpen,
  onCopyLink,
  onCreateTask,
  onOpenTask,
  onShowInFolder,
  taskTitle,
  onDelete,
  selected = false,
  recent = false,
  onSelectedChange,
  queueState,
  actionsDisabled = false,
  deleteNote
}: {
  /** The space the launch is in; without it the card shows no pictures. */
  teamId?: string;
  value: LaunchCardSummary;
  onOpen: () => void;
  onCopyLink?: () => void;
  /** «Створити завдання» on this launch; absent for someone who may not edit. */
  onCreateTask?: () => void;
  /** The task this launch was made from (096): named on the card, and a way back to it. */
  taskTitle?: string;
  onOpenTask?: () => void;
  /** Only for a launch of exactly one creative file. */
  onShowInFolder?: () => void;
  onDelete?: () => void;
  selected?: boolean;
  /**
   * Its window was the last one closed (096): marked, so the eye finds where it came back to —
   * with motion or without.
   */
  recent?: boolean;
  onSelectedChange?: (selected: boolean, modifiers?: { shiftKey: boolean }) => void;
  actionsDisabled?: boolean;
  /** Why "Delete" cannot run now, shown under it while it is dimmed. */
  deleteNote?: string;
  queueState?: LaunchCardState;
}) {
  const { t, language } = useI18n();
  const menuAnchor = useRef<HTMLButtonElement>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const state = queueState ?? launchCardState(value);
  // Forward only (096): the videos' count filled the bar, then the catalog's own count started
  // it again from nothing. What a generation has reached on this card it keeps.
  const reached = useRef<{ generation: string | null; value: number }>({
    generation: null,
    value: 0
  });
  const generationId = value.generation?.id ?? null;
  if (reached.current.generation !== generationId)
    reached.current = { generation: generationId, value: 0 };
  const rawProgress = queueState ? undefined : launchCardProgress(value);
  if (rawProgress !== undefined)
    reached.current.value = Math.max(reached.current.value, rawProgress);
  const progress = rawProgress === undefined ? undefined : reached.current.value;
  const stateLabel = (!queueState && launchCardStageLabel(value)) || launchCardLabels[state];
  const color =
    state === 'ready'
      ? 'success'
      : state === 'failed'
        ? 'error'
        : state === 'partial'
          ? 'warning'
          : state === 'running' || state === 'queued'
            ? 'info'
            : 'neutral';
  const StateIcon =
    state === 'ready'
      ? Check
      : state === 'failed' || state === 'partial'
        ? AlertCircle
        : state === 'running' || state === 'queued'
          ? Clock3
          : state === 'canceled'
            ? Square
            : CircleDashed;
  // The card names the day the launch is for: the list filters by it, and a copy's
  // toast tells the user to look the copy up by it. When it was made goes in the title.
  const createdOn = value.createdAt
    ? teamTaskDate({ dateOn: null, createdAt: value.createdAt })
    : null;
  const shownOn = value.launchDate ?? createdOn;
  const ageLabel =
    value.gender === 'M'
      ? language === 'uk'
        ? 'Чоловіки'
        : 'Men'
      : value.gender === 'W'
        ? language === 'uk'
          ? 'Жінки'
          : 'Women'
        : value.gender === 'ALL'
          ? language === 'uk'
            ? 'Усі'
            : 'All'
          : null;
  const accountLabel = value.accountName?.trim() || value.social.trim();
  const agentSuffix = value.agentSuffix?.trim() || value.agentId?.trim().slice(-3);
  // A very long social name is shortened here, so the ad account's digits are never the cut part.
  const social = value.social.trim() || accountLabel;
  const shortSocial = social.length > 12 ? `${social.slice(0, 9)}…` : social;
  const accountChipLabel = agentSuffix
    ? [shortSocial, agentSuffix].filter(Boolean).join('-')
    : accountLabel;
  const assignment = value.assignment;
  const matchingCurrentAssignment =
    assignment?.state === 'assigned' &&
    assignment.agentRowId !== null &&
    assignment.agentRowId === assignment.sourceAgentRowId;
  /*
   * Busy or free, nothing in between (owner, beta 25.11): a launch held on the account — confirmed
   * or carried over from before assignments were recorded — makes it busy. "historical" is not an
   * occupancy but this launch's own story (it ran on an account it no longer holds); "neutral" is
   * only a page that has not been told yet, and says nothing rather than guess.
   */
  const accountStatus: 'free' | 'busy' | 'historical' | 'neutral' = assignment
    ? assignment.state === 'legacy_unknown' || matchingCurrentAssignment
      ? 'busy'
      : 'historical'
    : value.agentFree === true
      ? 'free'
      : value.agentFree === false
        ? 'busy'
        : 'neutral';
  const accountTooltip = [
    t('teamAgentTooltipAccount', { name: accountLabel }),
    t('teamAgentTooltipId', { id: value.agentId || value.agentSuffix || '' }),
    ...(matchingCurrentAssignment ? [t('launchesAssignmentCurrentAccount')] : []),
    ...(accountStatus === 'historical'
      ? [t('launchesAssignmentOriginalAccount')]
      : accountStatus === 'neutral'
        ? []
        : [t(accountStatus === 'busy' ? 'teamAgentBusy' : 'teamAgentFree')])
  ].join('\n');
  // 062: the first creative names the launch; the others show as a count — unless several
  // creatives were given a name of their own, which then names them here as everywhere.
  const others = (value.creativeCount ?? 1) - 1;
  const creativeLabel =
    others > 0 && value.creativeLabel
      ? value.creativeLabel
      : value.creativeAlias.trim()
        ? `${value.creativeAlias.trim()}${others > 0 ? ` +${others}` : ''}`
        : '';
  const methodLabel = [
    t(value.method === 'catalog' ? 'launchesCatalog' : 'launchesOther'),
    value.creativeKind === 'image' ? t('launchCreativeKindImage') : ''
  ]
    .filter(Boolean)
    .join(' · ');
  const heading =
    value.offer.trim() || creativeLabel || [accountLabel, methodLabel].filter(Boolean).join(' · ');
  return (
    <Card
      role="surface"
      interactive
      selected={selected}
      className="launch-card team-task-card"
      data-state={state}
      data-launch-id={value.id}
      data-recent={recent || undefined}
      onClick={event => {
        const target = event.target;
        // Keep selection and the menu independent, including portal menu events.
        if (!(target instanceof Element) || !event.currentTarget.contains(target)) return;
        if (target.closest('button, a, input, label, [role="checkbox"], [role="menuitem"]')) return;
        if (window.getSelection()?.toString()) return;
        if ((event.metaKey || event.ctrlKey || event.shiftKey) && onSelectedChange) {
          onSelectedChange(!selected, { shiftKey: event.shiftKey });
          return;
        }
        onOpen();
      }}
    >
      <div className="team-task-card-strip">
        {onSelectedChange && (
          <Checkbox
            className="team-task-card-select"
            checked={selected}
            aria-label={t('launchesSelectCard')}
            onChange={onSelectedChange}
          />
        )}
        <Button
          variant="ghost"
          className="launch-card-heading"
          title={heading}
          onClick={event => {
            if (window.getSelection()?.toString()) return;
            if ((event.metaKey || event.ctrlKey || event.shiftKey) && onSelectedChange)
              onSelectedChange(!selected, { shiftKey: event.shiftKey });
            else onOpen();
          }}
        >
          {heading}
        </Button>
        {accountChipLabel && (
          <span
            className={`team-task-agent-chip${accountStatus === 'free' ? ' is-free' : accountStatus === 'neutral' || accountStatus === 'historical' ? ' is-neutral' : ''}`}
            data-availability={accountStatus}
            title={accountTooltip}
          >
            <span className="team-task-agent-chip-dot" aria-hidden="true" />
            <span className="launch-card-account-label">{accountChipLabel}</span>
          </span>
        )}
        {(onCopyLink || onCreateTask || onOpenTask || onShowInFolder || onDelete) && (
          <>
            <IconButton
              ref={menuAnchor}
              title=""
              size="xs"
              variant="ghost"
              color="neutral"
              className="team-task-card-menu"
              label={t('launchesCardActions')}
              onClick={() => setMenuOpen(current => !current)}
            >
              <MoreHorizontal size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
            </IconButton>
            <DropdownMenu
              open={menuOpen}
              onClose={() => setMenuOpen(false)}
              anchor={menuAnchor}
              placement="start-top"
              label={t('launchesCardActions')}
              items={[
                ...(onCopyLink
                  ? [
                      {
                        id: 'link',
                        label: t('launchesCopyLink'),
                        icon: <Link2 size={ICON_SIZE} />,
                        onSelect: onCopyLink
                      }
                    ]
                  : []),
                ...(onOpenTask
                  ? [
                      {
                        id: 'task',
                        label: t('quickCatalogBatchOpenTask'),
                        icon: <ListTodo size={ICON_SIZE} />,
                        onSelect: onOpenTask
                      }
                    ]
                  : []),
                ...(onShowInFolder
                  ? [
                      {
                        id: 'folder',
                        label: t('studioFolder'),
                        icon: <FolderOpen size={ICON_SIZE} />,
                        onSelect: onShowInFolder
                      }
                    ]
                  : []),
                ...(onCreateTask
                  ? [
                      {
                        id: 'create-task',
                        label: t('launchesCreateTask'),
                        icon: <ListTodo size={ICON_SIZE} strokeWidth={ICON_STROKE} />,
                        onSelect: onCreateTask
                      }
                    ]
                  : []),
                ...(onDelete
                  ? [
                      {
                        id: 'delete',
                        label: t('launchesArchive'),
                        icon: <Trash2 size={ICON_SIZE} />,
                        destructive: true,
                        disabled: actionsDisabled,
                        ...(actionsDisabled && deleteNote ? { note: deleteNote } : {}),
                        onSelect: onDelete
                      }
                    ]
                  : [])
              ]}
            />
          </>
        )}
      </div>
      <div className="launch-card-body">
        <span className="launch-card-content">
          <Badge color={color} className="launch-card-state">
            <StateIcon size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
            {t(stateLabel)}
          </Badge>
          <span
            className="launch-card-context"
            title={[creativeLabel, methodLabel].filter(Boolean).join(' · ')}
          >
            {creativeLabel && creativeLabel !== heading && <strong>{creativeLabel} · </strong>}
            <span>{methodLabel}</span>
          </span>
          <span className="launch-card-facts">
            {value.campaignCount ? (
              <span>
                {value.campaignCount} {campaignCountLabel(language, value.campaignCount)}
              </span>
            ) : null}
            {ageLabel && value.age ? (
              <span>
                {ageLabel} {value.age}+
              </span>
            ) : null}
            {value.advantagePlus ? <span>Advantage+</span> : null}
            {taskTitle ? (
              <span className="flex min-w-0 items-center gap-1">
                <ListTodo className="shrink-0" size={ICON_SIZE} />
                <span className="truncate">{taskTitle}</span>
              </span>
            ) : null}
          </span>
        </span>
        {/* The card's empty middle, its whole width, between the facts and the dates
            (owner, 2026-12-05): the pictures are what a launch is told apart by. */}
        {teamId && value.creativeMaterialIds?.length ? (
          <LaunchCardCreatives
            teamId={teamId}
            ids={value.creativeMaterialIds}
            total={Math.max(value.creativeCount ?? 1, value.creativeMaterialIds.length)}
            kind={value.creativeKind ?? null}
          />
        ) : null}
      </div>
      <div className="launch-card-progress">
        {(state === 'running' || state === 'queued' || state === 'partial') && (
          <Progress size="xs" color={color} label={t(stateLabel)} value={progress} />
        )}
      </div>
      <div className="team-task-card-footer">
        {shownOn && (
          <>
            <time
              className="team-task-card-date"
              dateTime={shownOn}
              title={
                value.launchDate
                  ? t('launchesCardDateTitle', {
                      date: formatTaskDate(language, value.launchDate, true),
                      created: createdOn ? formatTaskDate(language, createdOn, true) : '—'
                    })
                  : t('teamTaskCreatedAt', { date: formatTaskDate(language, shownOn, true) })
              }
            >
              {formatTaskDate(language, shownOn)}
            </time>
            {value.createdAt && Number.isFinite(Date.parse(value.createdAt)) && (
              <span className="text-micro text-ink-muted">
                {t('launchesBulkCreated', {
                  date: createdStamp(language).format(new Date(value.createdAt))
                })}
              </span>
            )}
          </>
        )}
      </div>
    </Card>
  );
}
