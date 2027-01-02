/**
 * The tag dictionary, in space settings (018).
 *
 * A space's tags are made here and nowhere else: the task editor hangs them,
 * the board filters by them, but the list of what exists is one thing a team
 * agrees on, and a picker that can also invent a tag is how a dictionary ends
 * up holding "UGC", "ugc " and "UCG".
 *
 * The panel is a list to be scanned, like the accounts table: one row per tag,
 * its colour carried by the chip itself, how many tasks carry it beside it,
 * and both row actions remain visible with comfortable targets.
 */

import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { Bot, ChevronDown, Pencil, Plus, Tag, Tags, Trash2, Undo2 } from 'lucide-react';
import {
  TEAM_TASK_LABEL_MAX,
  TEAM_TASK_LABEL_NAME_MAX,
  nextTeamTaskLabelColor,
  normalizeTeamTaskLabelName,
  type TeamLabelScope,
  type TeamTaskLabel,
  type TeamTaskLabelColor
} from '@video-compressor/shared';
import {
  Button,
  Collapse,
  IconButton,
  Input,
  EmptyState,
  PermissionState
} from '../../components/ui/index';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons';
import { Modal } from '../../components/Modal';
import { useToasts } from '../../components/toast';
import { useI18n, type TranslationKey } from '../../i18n';
import { crossfadePart } from '../../lib/auto-crossfade';
import { teamApi } from '../../api/team';
import { ownEscape } from '../../lib/own-escape';
import { useTeam } from '../TeamContext';
import { teamErrorMessageFor } from '../errors';
import { agentCountKey, taskCountKey } from '../accounts/plural';
import { TaskLabelChip, TaskLabelColorPicker } from './TaskLabelChip';
import { useTaskLabels, type RemovedTeamLabel, type TaskLabelsClient } from './useTaskLabels';
import { refreshMaterialTagDictionary } from './materialTagStore';
import { SettingsSection } from '../workspace/SettingsSection';
import { SaveStateWord, useSaveState } from '../workspace/SaveStateWord';

export type TaskLabelsSectionClient = TaskLabelsClient;

const codeOf = (error: unknown): unknown =>
  error && typeof error === 'object' && 'code' in error ? error.code : null;

/**
 * A duplicate name is the one failure this panel produces in normal use, and
 * the shared mapping's sentence for it is about files. Said in the tags' own
 * words here, as the accounts list says it in accounts'.
 */
function nameErrorKey(error: unknown): TranslationKey | null {
  const code = codeOf(error);
  if (code === 'NAME_CONFLICT') return 'teamTaskTagNameConflict';
  if (code === 'INVALID_INPUT') return 'teamTaskTagNameInvalid';
  return null;
}

/**
 * What each set is called and how it speaks. Materials say nothing under their title and their
 * field names no example (081): a hint there read as what a tag has to be.
 */
const SCOPES = {
  task: {
    icon: Tags,
    title: 'teamTaskTagsTitle',
    description: null,
    placeholder: 'teamTaskTagNamePlaceholder',
    empty: 'teamTaskTagsEmpty',
    body: 'teamTaskTagDeleteBody',
    bodyUsed: 'teamTaskTagDeleteBodyUsed'
  },
  agent: {
    icon: Bot,
    title: 'teamAgentTagsTitle',
    description: null,
    placeholder: 'teamAgentTagNamePlaceholder',
    empty: 'teamAgentTagsEmpty',
    body: 'teamAgentTagDeleteBody',
    bodyUsed: 'teamAgentTagDeleteBodyUsed'
  },
  material: {
    icon: Tag,
    title: 'materialTagsTitle',
    description: null,
    placeholder: 'materialTagName',
    empty: 'materialTagsEmpty',
    body: 'materialTagDeleteBody',
    bodyUsed: 'materialTagDeleteBodyUsed'
  }
} as const satisfies Record<TeamLabelScope, object>;

/** The row being renamed, with the values typed so far. */
type Editing = { id: string; name: string; color: TeamTaskLabelColor };

export function TaskLabelsSection({
  teamId,
  client,
  revision = 0,
  scope = 'task'
}: {
  teamId: string;
  client?: TaskLabelsSectionClient;
  revision?: number;
  /** Which set this panel keeps: the tags on tasks, on agents, or on files and folders. */
  scope?: TeamLabelScope;
}) {
  const { t, language } = useI18n();
  const { push } = useToasts();
  const { can } = useTeam();
  const canEdit = can('edit');
  const canErase = can('delete');
  /* Lost while the form is on screen: it stays, with what was typed, and only cannot add. */
  const [couldEdit, setCouldEdit] = useState(canEdit);
  if (canEdit && !couldEdit) setCouldEdit(true);
  const editLost = couldEdit && !canEdit;
  const source: TaskLabelsClient = client ?? teamApi;
  const labels = useTaskLabels({ teamId, revision, scope, client });
  const copy = SCOPES[scope];
  const countOf = (count: number) =>
    scope === 'material'
      ? t('materialTagUsage', { count })
      : t(scope === 'agent' ? agentCountKey(language, count) : taskCountKey(language, count), {
          count
        });
  /* The chips already on screen elsewhere learn of a change made here at once. */
  const written = () => {
    if (scope === 'material') void refreshMaterialTagDictionary(teamId);
  };
  const [name, setName] = useState('');
  const [color, setColor] = useState<TeamTaskLabelColor>('purple');
  /** Until someone picks a colour, the form offers the least-used one. */
  const [colorChosen, setColorChosen] = useState(false);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [confirming, setConfirming] = useState<TeamTaskLabel | null>(null);
  const [busy, setBusy] = useState(false);
  const [removed, setRemoved] = useState<RemovedTeamLabel[]>([]);
  const [removedOpen, setRemovedOpen] = useState(false);
  const [erasing, setErasing] = useState<RemovedTeamLabel | null>(null);
  const removedId = useId();
  const titleId = useId();
  const confirmId = useId();
  const full = labels.labels.length >= TEAM_TASK_LABEL_MAX;

  useEffect(() => {
    if (!colorChosen) setColor(nextTeamTaskLabelColor(labels.labels));
  }, [colorChosen, labels.labels]);

  /* The reason goes in a toast, where there is room for the server's own words; the
     panel's title line says the outcome in one, as every settings panel does (070, T052).
     What was typed stays in its field either way. */
  const saveState = useSaveState();
  const fail = (cause: unknown) => {
    saveState.setState('failed');
    const key = nameErrorKey(cause);
    push({ tone: 'error', text: key ? t(key) : teamErrorMessageFor(cause, t) });
  };

  /* Only an extra: when it cannot be read, what is on screen stays. */
  const removedRead = useRef(0);
  const readRemoved = useCallback(async () => {
    const read = ++removedRead.current;
    if (!canEdit || !source.listRemovedTaskLabels) return;
    try {
      const next = await source.listRemovedTaskLabels(teamId, scope);
      // A later read, or a tag put back meanwhile, knows better.
      if (read === removedRead.current) setRemoved(next);
    } catch {
      // The next read brings it.
    }
  }, [canEdit, scope, source, teamId]);
  useEffect(() => {
    setRemoved([]);
    setRemovedOpen(false);
    setErasing(null);
  }, [scope, teamId]);
  useEffect(() => {
    void readRemoved();
  }, [readRemoved, revision]);

  /* The row goes, or the whole block with the last one, and what stood below moves up: the
     settings dissolve into that instead of jumping to it. */
  const dropRemoved = (id: string) => {
    removedRead.current += 1;
    const title = document.getElementById(titleId);
    crossfadePart(
      title?.closest<HTMLElement>('[data-section-panel]') ?? title?.closest<HTMLElement>('section'),
      { brief: true }
    );
    setRemoved(current => current.filter(item => item.id !== id));
  };

  const restore = async (label: Pick<TeamTaskLabel, 'id' | 'name'>) => {
    setBusy(true);
    try {
      saveState.setState('saving');
      await labels.restore(label.id);
      written();
      saveState.setState('saved');
      dropRemoved(label.id);
      push({ tone: 'success', text: t('teamTaskTagRestored', { name: label.name }) });
    } catch (cause) {
      if (codeOf(cause) === 'WRONG_STATE') {
        saveState.setState('failed');
        push({ tone: 'error', text: t('teamTaskTagsFull') });
      } else fail(cause);
      // Somebody else may have put it back or erased it: the row must not stay to refuse again.
      void readRemoved();
    } finally {
      setBusy(false);
    }
  };

  const erase = async (label: RemovedTeamLabel) => {
    setBusy(true);
    try {
      saveState.setState('saving');
      await source.eraseTaskLabel?.({ teamId, labelId: label.id });
      saveState.setState('saved');
      dropRemoved(label.id);
      setErasing(null);
    } catch (cause) {
      fail(cause);
      if (codeOf(cause) === 'NOT_FOUND') setErasing(null);
      void readRemoved();
    } finally {
      setBusy(false);
    }
  };

  const create = async (event: FormEvent) => {
    event.preventDefault();
    if (!canEdit) return;
    const clean = normalizeTeamTaskLabelName(name);
    if (!clean) {
      push({ tone: 'error', text: t('teamTaskTagNameInvalid') });
      return;
    }
    setBusy(true);
    try {
      saveState.setState('saving');
      await labels.create(clean, color);
      written();
      saveState.setState('saved');
      // The field empties and keeps focus: a dictionary is written in one
      // sitting, several tags at a time.
      setName('');
      setColorChosen(false);
    } catch (cause) {
      fail(cause);
    } finally {
      setBusy(false);
    }
  };

  const saveEdit = async () => {
    if (!editing) return;
    const clean = normalizeTeamTaskLabelName(editing.name);
    if (!clean) {
      push({ tone: 'error', text: t('teamTaskTagNameInvalid') });
      return;
    }
    setBusy(true);
    try {
      saveState.setState('saving');
      await labels.update(editing.id, clean, editing.color);
      written();
      saveState.setState('saved');
      setEditing(null);
    } catch (cause) {
      fail(cause);
    } finally {
      setBusy(false);
    }
  };

  const remove = async (label: TeamTaskLabel) => {
    setBusy(true);
    try {
      saveState.setState('saving');
      await labels.remove(label.id);
      written();
      saveState.setState('saved');
      setConfirming(null);
      push({
        tone: 'info',
        text: t('teamTaskTagDeleted', { name: label.name }),
        action: source.restoreTaskLabel
          ? { label: t('teamTaskTagRestore'), run: () => void restore(label) }
          : undefined
      });
      void readRemoved();
    } catch (cause) {
      fail(cause);
    } finally {
      setBusy(false);
    }
  };

  return (
    <SettingsSection
      icon={copy.icon}
      titleId={titleId}
      title={t(copy.title)}
      description={copy.description ? t(copy.description) : undefined}
      className="team-task-labels"
      aside={
        <>
          <SaveStateWord state={saveState.state} />
          {(!labels.loading || labels.labels.length > 0) && (
            <span className="team-task-labels-total">
              {labels.labels.length} / {TEAM_TASK_LABEL_MAX}
            </span>
          )}
        </>
      }
    >
      {(canEdit || editLost) && (
        <form
          className="team-task-labels-create"
          onSubmit={event => void create(event)}
          onKeyDown={ownEscape(name !== '', () => setName(''))}
        >
          <label className="team-task-labels-name">
            <span>{t('teamTaskTagName')}</span>
            <Input
              value={name}
              maxLength={TEAM_TASK_LABEL_NAME_MAX}
              placeholder={t(copy.placeholder)}
              disabled={busy || full}
              onChange={event => setName(event.target.value)}
            />
          </label>
          <TaskLabelColorPicker
            value={color}
            disabled={busy || full}
            onChange={next => {
              setColor(next);
              setColorChosen(true);
            }}
          />
          <IconButton
            type="submit"
            color="success"
            variant="soft"
            label={t('teamTaskTagAdd')}
            loading={busy}
            disabled={full || !canEdit}
          >
            <Plus size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
          </IconButton>
        </form>
      )}
      <Collapse open={editLost}>
        <PermissionState message={t('teamTaskTagAddNoRight')} />
      </Collapse>
      {/* Said where it becomes true, not as a warning nobody near the limit
          needs to read. */}
      {full && (
        <p className="team-inline-error" role="alert">
          {t('teamTaskTagsFull')}
        </p>
      )}

      {labels.loading && labels.labels.length === 0 && (
        <p aria-live="polite">{t('teamTaskTagsLoading')}</p>
      )}
      {/* An empty dictionary says one thing, calmly: how to start it. A red
          line over a panel that has nothing in it yet is noise — and if the
          read genuinely failed, the very next press says so in a toast, with
          the server's own reason. A list already on screen keeps a quiet word
          that it may be out of date. */}
      {!labels.loading && labels.labels.length === 0 && (
        <EmptyState className="team-task-labels-empty" size="sm" title={t(copy.empty)} />
      )}
      {labels.error && labels.labels.length > 0 && (
        <p className="team-task-labels-stale" role="status">
          {t('teamTaskTagsLoadFailed')}
        </p>
      )}

      {labels.labels.length > 0 && (
        <div
          className="team-task-labels-scroll"
          role="region"
          aria-labelledby={titleId}
          tabIndex={0}
        >
          <ul className="team-task-labels-list">
            {labels.labels.map(label =>
              editing?.id === label.id ? (
                <li key={label.id} className="team-task-labels-row is-editing">
                  <Input
                    autoFocus
                    width="full"
                    value={editing.name}
                    maxLength={TEAM_TASK_LABEL_NAME_MAX}
                    /* Named for the row it edits: eight fields all called
                     "Name" are eight identical announcements. */
                    aria-label={`${t('teamTaskTagName')}: ${label.name}`}
                    disabled={busy}
                    onChange={event => setEditing({ ...editing, name: event.target.value })}
                    onKeyDown={event => {
                      if (event.key === 'Enter') {
                        event.preventDefault();
                        void saveEdit();
                      }
                      if (event.key === 'Escape') {
                        // Ours, not the dialog's: the field closes, settings stay.
                        event.preventDefault();
                        event.stopPropagation();
                        setEditing(null);
                      }
                    }}
                  />
                  <TaskLabelColorPicker
                    value={editing.color}
                    disabled={busy}
                    onChange={next => setEditing({ ...editing, color: next })}
                  />
                  <Button
                    type="button"
                    color="success"
                    loading={busy}
                    onClick={() => void saveEdit()}
                  >
                    {t('teamAccountsSave')}
                  </Button>
                  <Button type="button" variant="ghost" onClick={() => setEditing(null)}>
                    {t('teamCancel')}
                  </Button>
                </li>
              ) : (
                <li key={label.id} className="team-task-labels-row">
                  <span className="team-task-labels-tag" title={label.name}>
                    <TaskLabelChip label={label} />
                  </span>
                  {/* The count says what it counts: tasks in one set, agents in
                    the other. */}
                  <span className="team-task-labels-count">{countOf(label.taskCount)}</span>
                  {canEdit && (
                    <div className="team-task-labels-actions">
                      <IconButton
                        type="button"
                        label={`${t('teamTaskTagRename')}: ${label.name}`}
                        className="team-task-labels-action"
                        variant="soft"
                        disabled={busy}
                        onClick={() =>
                          setEditing({ id: label.id, name: label.name, color: label.color })
                        }
                      >
                        <Pencil size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
                      </IconButton>
                      <IconButton
                        type="button"
                        label={`${t('teamTaskTagDelete')}: ${label.name}`}
                        className="team-task-labels-action is-danger"
                        color="error"
                        variant="ghost"
                        disabled={busy}
                        onClick={() => setConfirming(label)}
                      >
                        <Trash2 size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
                      </IconButton>
                    </div>
                  )}
                </li>
              )
            )}
          </ul>
        </div>
      )}

      {canEdit && removed.length > 0 && (
        <div className="team-task-labels-removed">
          <Button
            type="button"
            size="sm"
            variant="ghost"
            aria-expanded={removedOpen}
            aria-controls={removedId}
            trailing={
              <ChevronDown
                className="team-task-labels-removed-mark"
                size={ICON_SIZE}
                strokeWidth={ICON_STROKE}
                aria-hidden="true"
              />
            }
            onClick={() => setRemovedOpen(value => !value)}
          >
            {t('teamTaskTagsRemoved', { count: removed.length })}
          </Button>
          <Collapse open={removedOpen}>
            <ul id={removedId} className="team-task-labels-list">
              {removed.map(label => (
                <li key={label.id} className="team-task-labels-row">
                  <span className="team-task-labels-tag" title={label.name}>
                    <TaskLabelChip label={label} />
                  </span>
                  <span className="team-task-labels-count">{countOf(label.taskCount)}</span>
                  <div className="team-task-labels-actions">
                    <IconButton
                      type="button"
                      label={`${t('teamTaskTagRestore')}: ${label.name}`}
                      className="team-task-labels-action"
                      variant="soft"
                      disabled={busy}
                      onClick={() => void restore(label)}
                    >
                      <Undo2 size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
                    </IconButton>
                    {canErase && source.eraseTaskLabel && (
                      <IconButton
                        type="button"
                        label={`${t('teamTaskTagErase')}: ${label.name}`}
                        className="team-task-labels-action is-danger"
                        color="error"
                        variant="ghost"
                        disabled={busy}
                        onClick={() => setErasing(label)}
                      >
                        <Trash2 size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
                      </IconButton>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          </Collapse>
        </div>
      )}

      {erasing && (
        <Modal labelledBy={confirmId} size="sm" onClose={() => setErasing(null)}>
          <h3 id={confirmId}>{t('teamTaskTagEraseTitle', { name: erasing.name })}</h3>
          <p>{t('teamTaskTagEraseBody')}</p>
          <div className="team-dialog-actions">
            <Button
              type="button"
              variant="danger"
              loading={busy}
              onClick={() => void erase(erasing)}
            >
              {t('teamTaskTagErase')}
            </Button>
            <Button type="button" variant="secondary" onClick={() => setErasing(null)}>
              {t('teamCancel')}
            </Button>
          </div>
        </Modal>
      )}

      {confirming && (
        <Modal labelledBy={confirmId} size="sm" onClose={() => setConfirming(null)}>
          <h3 id={confirmId}>{t('teamTaskTagDeleteTitle', { name: confirming.name })}</h3>
          {/* Names the consequence rather than asking "are you sure?": the tag
              leaves the tasks carrying it, and those tasks stay. */}
          <p>
            {confirming.taskCount > 0
              ? t(copy.bodyUsed, { count: countOf(confirming.taskCount) })
              : t(copy.body)}
          </p>
          <div className="team-dialog-actions">
            <Button
              type="button"
              variant="danger"
              loading={busy}
              onClick={() => void remove(confirming)}
            >
              {t('teamTaskTagDelete')}
            </Button>
            <Button type="button" variant="secondary" onClick={() => setConfirming(null)}>
              {t('teamCancel')}
            </Button>
          </div>
        </Modal>
      )}
    </SettingsSection>
  );
}
