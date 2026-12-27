// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { analytics } from '../apps/web/src/analytics/service';
import { analyticsEventNames, sanitizeAnalyticsProperties } from '../apps/web/src/analytics/events';
import {
  trackTaskBriefCopied,
  trackTaskCreated,
  trackTaskPersonFilter,
  trackTaskViewChanged,
  trackTaskWrite
} from '../apps/web/src/team/tasks/taskAnalytics';
import { TaskNoteEditor } from '../apps/web/src/team/tasks/TaskNoteEditor';

/*
 * 089 (US8): what the task events say is one closed word, and never what a person wrote.
 */

const ME = '10000000-0000-4000-8000-000000000001';
const OTHER = '10000000-0000-4000-8000-000000000002';
const track = vi.fn();

beforeEach(() => {
  track.mockReset();
  vi.spyOn(analytics, 'track').mockImplementation(track as never);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const saved = (patch: object) => ({
  assigneeId: ME,
  createdBy: OTHER,
  status: 'todo' as const,
  ...patch
});
const words = () => track.mock.calls.map(call => [call[0], call[1].source_kind]);

it('declares all six events in the client contract', () => {
  for (const name of [
    'team_task_created',
    'team_task_assigned',
    'team_task_completed',
    'team_task_brief_copied',
    'team_task_view_changed',
    'team_task_filter_person'
  ])
    expect(analyticsEventNames as readonly string[]).toContain(name);
});

it('says where a task was made, and which view and whose tasks were chosen', () => {
  trackTaskCreated('studio');
  trackTaskViewChanged('list');
  trackTaskPersonFilter('unassigned');
  trackTaskBriefCopied('paragraph');
  expect(track.mock.calls).toEqual([
    ['team_task_created', { source_kind: 'studio' }],
    ['team_task_view_changed', { source_kind: 'list' }],
    ['team_task_filter_person', { source_kind: 'unassigned' }],
    ['team_task_brief_copied', { source_kind: 'paragraph' }]
  ]);
});

it('says to whom a task was assigned: me, somebody else, nobody', () => {
  trackTaskWrite({ assigneeId: ME }, saved({}), ME);
  trackTaskWrite({ assigneeId: OTHER }, saved({ assigneeId: OTHER }), ME);
  trackTaskWrite({ assigneeId: null }, saved({ assigneeId: null }), ME);
  expect(words()).toEqual([
    ['team_task_assigned', 'self'],
    ['team_task_assigned', 'other'],
    ['team_task_assigned', 'cleared']
  ]);
});

it('says who closed a task only when it became «Done», and nothing about other writes', () => {
  trackTaskWrite({ status: 'done' }, saved({ status: 'done' }), ME);
  trackTaskWrite(
    { status: 'done' },
    saved({ status: 'done', assigneeId: null, createdBy: ME }),
    ME
  );
  trackTaskWrite({ status: 'done' }, saved({ status: 'done', assigneeId: OTHER }), ME);
  trackTaskWrite({ status: 'in_progress' }, saved({ status: 'in_progress' }), ME);
  trackTaskWrite({}, saved({}), ME);
  expect(words()).toEqual([
    ['team_task_completed', 'assignee'],
    ['team_task_completed', 'author'],
    ['team_task_completed', 'other']
  ]);
});

it('keeps every text out: a title, a brief or an address does not survive the sanitizer', () => {
  for (const name of ['team_task_created', 'team_task_completed', 'team_task_assigned'] as const) {
    const clean = sanitizeAnalyticsProperties(
      {
        source_kind: 'self',
        title: 'Залити офер',
        note: 'https://x.test/team/1',
        assignee_name: 'Іван',
        email: 'a@b.c'
      },
      name
    );
    expect(Object.keys(clean)).toEqual(['source_kind']);
  }
});

it('never lets a failure to send stop the task', () => {
  track.mockImplementation(() => {
    throw new Error('offline');
  });
  expect(() => trackTaskCreated('board')).not.toThrow();
});

it('says what was copied out of a brief: a chip, by its click', async () => {
  const team = '20000000-0000-4000-8000-000000000001';
  const address = `https://next.soty.pp.ua/some/long/path/that/is/not/a/thing/${'x'.repeat(60)}`;
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText: vi.fn().mockResolvedValue(undefined) }
  });
  render(
    <TaskNoteEditor
      teamId={team}
      label="Description"
      value={address}
      maxLength={2_000}
      onChange={() => undefined}
    />
  );
  const chip = screen.getByRole('textbox', { name: 'Description' }).querySelector('[data-link]')!;
  fireEvent.click(chip);
  await waitFor(() =>
    expect(track).toHaveBeenCalledWith('team_task_brief_copied', { source_kind: 'chip' })
  );
});
