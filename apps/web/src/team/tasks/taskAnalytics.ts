import type { TeamTaskPatch, TeamTaskSummary } from '@video-compressor/shared';
import { analytics } from '../../analytics/service';
import { privateCacheActor } from '../private-cache-scope';

/*
 * How tasks are used (089, US8). One closed word per event and nothing else: no title, no
 * brief, no name, no address ever goes in. The words are `TEAM_TASK_ANALYTICS_KINDS`; the
 * analytics sanitizer drops anything outside them.
 *
 * Telemetry never decides what the person sees: a failure to send is swallowed here.
 */

export type TaskCreatedSource =
  | 'board'
  | 'material'
  | 'selection'
  | 'launch'
  | 'studio'
  | 'catalog'
  | 'duplicate'
  | 'assistant'
  | 'account';

/** The closed words of the task events' `source_kind`: where, to whom, by whom, what, which. */
export type TeamTaskAnalyticsKind =
  | TaskCreatedSource
  | 'self'
  | 'other'
  | 'cleared'
  | 'author'
  | 'assignee'
  | 'chip'
  | 'paragraph'
  | 'cards'
  | 'list'
  | 'mine'
  | 'member'
  | 'unassigned'
  | 'all';

function send(
  event:
    | 'team_task_created'
    | 'team_task_assigned'
    | 'team_task_completed'
    | 'team_task_brief_copied'
    | 'team_task_view_changed'
    | 'team_task_filter_person',
  word: TeamTaskAnalyticsKind
): void {
  try {
    analytics.track(event, { source_kind: word });
  } catch {
    /* Telemetry is never what stops a task. */
  }
}

/** Where a task was made. */
export const trackTaskCreated = (source: TaskCreatedSource) => send('team_task_created', source);

/** What was copied out of a brief: an address (a chip) or a whole paragraph. */
export const trackTaskBriefCopied = (what: 'chip' | 'paragraph') =>
  send('team_task_brief_copied', what);

/** The view the board was switched to. */
export const trackTaskViewChanged = (view: 'cards' | 'list') =>
  send('team_task_view_changed', view);

/** Whose tasks the board was switched to. */
export const trackTaskPersonFilter = (kind: 'mine' | 'member' | 'unassigned' | 'all') =>
  send('team_task_filter_person', kind);

/**
 * What a confirmed write says happened: a new assignee (to me, to somebody else, taken off), a
 * status that became «Done» (closed by the assignee, the author, or somebody else). `saved` is
 * the row the server answered with, so who is who is the server's word, not the form's.
 */
export function trackTaskWrite(
  patch: Pick<TeamTaskPatch, 'status' | 'assigneeId'>,
  saved: Pick<TeamTaskSummary, 'assigneeId' | 'createdBy' | 'status'>,
  me: string | null = privateCacheActor()
): void {
  if (patch.assigneeId !== undefined)
    send(
      'team_task_assigned',
      patch.assigneeId === null ? 'cleared' : patch.assigneeId === me ? 'self' : 'other'
    );
  if (patch.status === 'done' && saved.status === 'done')
    send(
      'team_task_completed',
      me && saved.assigneeId === me ? 'assignee' : me && saved.createdBy === me ? 'author' : 'other'
    );
}
