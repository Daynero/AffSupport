/**
 * The «Вставки» tab (087): what the montage is made from and how, as a list the person reads
 * top to bottom, and at its foot the one step that costs anything.
 *
 * It draws the models of `model.ts` and knows nothing of requests, keys or storage. Changing a
 * setting never touches the montage; the foot then offers to make it again.
 */

import {
  INSERT_HOOK_MAX_SECONDS,
  INSERTS_MAX_FOLDERS,
  INSERTS_MAX_VARIATIONS,
  type InsertTimingMode,
  type InsertZoom
} from '@video-compressor/shared';
import { ChevronRight, Film, Folder, Pencil, Plus, Replace, X } from 'lucide-react';
import { useRef, useState, type ReactNode } from 'react';
import { ICON_SIZE, ICON_STROKE } from '../components/icons';
import {
  Button,
  Checkbox,
  IconButton,
  Input,
  InputNumber,
  Progress,
  SegmentedControl,
  Spinner,
  Textarea
} from '../components/ui/index';
import { creditsCountKey, useI18n, type TranslationKey } from '../i18n';
import { useFacts, useTile } from '../studio/media/hooks';
import { MenuValue, PanelValue, SettingRow } from '../studio/montage/settings';
import type { MediaLibrary } from '../studio/montage/types';
import { formatTimelineMs } from '../studio/time';
import type { InsertsGroup, InsertsRoot } from './job';
import type { PlanModel, ReadingModel, RecipeModel } from './model';

const TIMING: Record<InsertTimingMode, TranslationKey> = {
  fixed: 'insertsTimingFixed',
  random: 'insertsTimingRandom',
  full: 'insertsTimingFull'
};
const ZOOM: Record<InsertZoom, TranslationKey> = {
  combo: 'insertsZoomCombo',
  alternate: 'insertsZoomAlternate',
  in: 'insertsZoomIn',
  out: 'insertsZoomOut',
  none: 'insertsZoomNone'
};
const STEP: Record<'downloading' | 'listening' | 'clips', TranslationKey> = {
  downloading: 'montageLoading',
  listening: 'montageListening',
  clips: 'montageReading'
};

// ---------------------------------------------------------------- the foot

export interface RecipeFootInput {
  recipe: RecipeModel;
  reading: ReadingModel;
  plan: PlanModel;
  /** Inserts stand on the timeline: the button says «again» and steps back. */
  made: boolean;
}

/** What the panel's foot says; the same for every state it can be in, so a test can read it. */
export interface RecipeFootState {
  body:
    | { kind: 'agent' }
    | { kind: 'stopped' }
    | { kind: 'reading'; step: TranslationKey; fraction: number | null }
    | { kind: 'composing' }
    | { kind: 'compose'; price: number | null; short: number; again: boolean }
    | { kind: 'no-room' }
    | null;
  /** In the person's words, over the button. */
  error: string | null;
  /** The error is the reading's: it can be tried again. */
  retry: boolean;
}

/**
 * The foot of the recipe: null when there is nothing to say yet, or nothing left to do.
 *
 * What is being read is shown from the first file on, so the wait is never a guess. With a
 * montage made from this very recipe the clips are read again only for «swap»: that goes on in
 * silence, as nothing here waits for it.
 */
export function recipeFoot({
  recipe,
  reading,
  plan,
  made
}: RecipeFootInput): RecipeFootState | null {
  const error = recipe.error ?? reading.error ?? plan.error;
  const retry = recipe.error === null && reading.error !== null;
  const done = (body: RecipeFootState['body']): RecipeFootState | null =>
    body || error ? { body, error, retry } : null;

  const fresh = plan.state === 'fresh';
  if (reading.needsAgent) return done({ kind: 'agent' });
  // A reading the person stopped: nothing can be composed until it goes on.
  if (reading.stopped && !fresh) return done({ kind: 'stopped' });
  if (reading.voice === 'running' || (reading.clips === 'running' && !fresh))
    return done({
      kind: 'reading',
      step: STEP[reading.step ?? 'clips'],
      fraction: reading.fraction
    });
  if (plan.state === 'running') return done({ kind: 'composing' });
  const read = reading.voice === 'ready' && reading.clips === 'ready';
  if (fresh || !read) return done(null);
  if (plan.slots.length === 0) return done({ kind: 'no-room' });
  if (plan.state === 'ready')
    return done({ kind: 'compose', price: plan.price, short: plan.short, again: made });
  return done(null);
}

export interface RecipeFootProps extends RecipeFootInput {
  /** What stands here when listening needs the Soty app and it is not there. */
  agent: ReactNode;
}

export function RecipeFoot({ agent, ...input }: RecipeFootProps) {
  const { t, language } = useI18n();
  const foot = recipeFoot(input);
  if (!foot) return null;
  const { body, error, retry } = foot;
  const { plan, reading } = input;
  return (
    <div className="montage-panel-foot">
      {error && (
        <p className="montage-foot-error" role="alert">
          {error}
          {retry && (
            <>
              {' '}
              <Button size="xs" variant="link" onClick={reading.retry}>
                {t('retry')}
              </Button>
            </>
          )}
        </p>
      )}
      {body?.kind === 'agent' && agent}
      {body?.kind === 'stopped' && (
        <Button block variant="soft" onClick={reading.retry}>
          {t('jobResume')}
        </Button>
      )}
      {body?.kind === 'reading' && (
        <div className="montage-foot-run">
          <span className="montage-source-copy">
            <span>{t(body.step)}</span>
            <Progress
              value={body.fraction === null ? undefined : Math.round(body.fraction * 100)}
              size="xs"
              color="primary"
              decorative
            />
          </span>
          <IconButton size="sm" label={t('cancel')} onClick={reading.cancel}>
            <X size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
          </IconButton>
        </div>
      )}
      {body?.kind === 'composing' && (
        <div className="montage-foot-run">
          <span className="montage-source-copy">
            <span>{t('montageComposing')}</span>
            <Progress size="xs" color="primary" decorative />
          </span>
        </div>
      )}
      {body?.kind === 'compose' && (
        <>
          <Button
            block
            color="primary"
            variant={body.again ? 'soft' : 'solid'}
            disabled={body.short > 0}
            onClick={plan.run}
          >
            {t(body.again ? 'montageComposeAgain' : 'montageCompose', {
              price:
                body.price === null
                  ? '—'
                  : t(creditsCountKey(language, body.price), { count: body.price })
            })}
          </Button>
          {body.short > 0 && (
            <p className="montage-muted montage-foot-short">
              {t('studioShort', { count: body.short })}
            </p>
          )}
        </>
      )}
      {body?.kind === 'no-room' && <p className="montage-muted">{t('insertsNoRoom')}</p>}
    </div>
  );
}

// ---------------------------------------------------------------- the panel

export interface RecipePanelProps extends RecipeFootProps {
  library: MediaLibrary;
  onPick(what: 'video' | 'folder' | 'hook' | 'music'): void;
}

export function RecipePanel({ library, onPick, ...foot }: RecipePanelProps) {
  const { t } = useI18n();
  const { recipe, reading } = foot;
  const { setup } = recipe;
  return (
    <>
      <div className="montage-scroll">
        <section className="montage-section">
          <Source
            library={library}
            id={setup.voice?.id ?? null}
            name={setup.voice?.name ?? null}
            onPick={() => onPick('video')}
          />
        </section>
        <section className="montage-section">
          <Folders recipe={recipe} reading={reading} onAdd={() => onPick('folder')} />
          <Checkbox
            size="sm"
            label={t('insertsMemory')}
            checked={setup.rememberAcrossJobs}
            onChange={rememberAcrossJobs => recipe.change({ rememberAcrossJobs })}
          />
        </section>
        <section className="montage-section">
          <Textarea
            size="sm"
            className="montage-wish"
            rows={2}
            maxLength={400}
            value={setup.wish}
            placeholder={t('montageWish')}
            aria-label={t('montageWish')}
            onChange={event => recipe.change({ wish: event.target.value })}
          />
          <Settings recipe={recipe} onPick={onPick} />
        </section>
      </div>
      <RecipeFoot {...foot} />
    </>
  );
}

// ---------------------------------------------------------------- the video

function Source({
  library,
  id,
  name,
  onPick
}: {
  library: MediaLibrary;
  id: string | null;
  name: string | null;
  onPick(): void;
}) {
  const { t } = useI18n();
  const picture = useTile(library, id);
  const facts = useFacts(library, id);
  if (!name)
    return (
      <Button block variant="ghost" className="montage-source" onClick={onPick}>
        <span className="montage-thumb is-empty">
          <Film size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
        </span>
        <span className="montage-source-copy">
          <strong>{t('insertsChooseVoiceover')}</strong>
        </span>
      </Button>
    );
  return (
    <Button
      block
      variant="ghost"
      className="montage-source"
      aria-label={`${t('montageSource')}: ${name}`}
      title={t('montageSource')}
      trailing={<Replace size={16} strokeWidth={ICON_STROKE} aria-hidden="true" />}
      onClick={onPick}
    >
      <span
        className="montage-thumb"
        style={picture ? { backgroundImage: `url("${picture}")` } : undefined}
      />
      <span className="montage-source-copy">
        <strong title={name}>{name}</strong>
        {facts && (
          <span className="montage-muted">
            {formatTimelineMs(Math.floor(facts.durationMs / 1000) * 1000)}
          </span>
        )}
      </span>
    </Button>
  );
}

// ---------------------------------------------------------------- the folders

function Folders({
  recipe,
  reading,
  onAdd
}: {
  recipe: RecipeModel;
  reading: ReadingModel;
  onAdd(): void;
}) {
  const { t } = useI18n();
  const { folders } = recipe.setup;
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const [describing, setDescribing] = useState<string | null>(null);

  // One short line for what limits the search; the most pressing one wins.
  const limit = recipe.tooMany
    ? t('insertsTooManyFolders', { count: recipe.tooMany, max: INSERTS_MAX_FOLDERS })
    : folders.some(root => root.capped)
      ? t('insertsScanCapped')
      : reading.library.truncated
        ? t('insertsTruncated')
        : reading.library.unreadable > 0
          ? t('insertsUnreadable', { count: reading.library.unreadable })
          : null;

  const toggle = (id: string) =>
    setOpen(current => {
      const next = new Set(current);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  return (
    <>
      {folders.length > 0 && (
        <ul className="montage-folders">
          {folders.map(root => (
            <FolderRow
              key={root.id}
              root={root}
              found={recipe.found[root.id]}
              expanded={open.has(root.id)}
              describing={describing}
              onToggle={() => toggle(root.id)}
              onDescribing={setDescribing}
              onRemove={() => recipe.removeFolder(root.id)}
              onGroup={(groupId, patch) => recipe.setGroup(root.id, groupId, patch)}
              onAll={off => recipe.setAllGroups(root.id, off)}
            />
          ))}
        </ul>
      )}
      {limit && <p className="montage-muted montage-limit">{limit}</p>}
      {folders.length < INSERTS_MAX_FOLDERS && (
        <Button
          size="sm"
          variant="ghost"
          className="montage-add"
          leading={<Plus size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />}
          onClick={onAdd}
        >
          {t('insertsAddFolder')}
        </Button>
      )}
    </>
  );
}

/** The folders under a picked one that can be turned off one by one. */
const subfolders = (own: readonly InsertsGroup[]) =>
  own.length > 1 || own.some(group => group.path.length > 1);

function FolderRow({
  root,
  found,
  expanded,
  describing,
  onToggle,
  onDescribing,
  onRemove,
  onGroup,
  onAll
}: {
  root: InsertsRoot;
  found: { folders: number; clips: number } | undefined;
  expanded: boolean;
  describing: string | null;
  onToggle(): void;
  onDescribing(id: string | null): void;
  onRemove(): void;
  onGroup(groupId: string, patch: Partial<Pick<InsertsGroup, 'off' | 'description'>>): void;
  onAll(off: boolean): void;
}) {
  const { t } = useI18n();
  const own = root.groups ?? [];
  const on = own.filter(group => !group.off);
  const searching = root.groups === null;
  const count = searching ? (found?.clips ?? 0) : on.reduce((sum, group) => sum + group.clips, 0);
  const many = subfolders(own);
  // A folder with no folders of its own to switch is described as a whole.
  const whole = !many ? own[0] : undefined;
  const icon = searching ? (
    <Spinner />
  ) : (
    <Folder size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
  );

  return (
    <li className="montage-folder-item">
      <div className="montage-folder">
        {many ? (
          <Button
            size="sm"
            variant="ghost"
            className="montage-folder-main"
            aria-expanded={expanded}
            onClick={onToggle}
          >
            {icon}
            <span className="montage-folder-name" title={root.name}>
              {root.name}
            </span>
            <ChevronRight
              size={16}
              strokeWidth={ICON_STROKE}
              aria-hidden="true"
              className={expanded ? 'montage-chevron is-open' : 'montage-chevron'}
            />
          </Button>
        ) : (
          <span className="montage-folder-main">
            {icon}
            <span className="montage-folder-name" title={root.name}>
              {root.name}
            </span>
          </span>
        )}
        <span className="montage-muted" aria-live="polite">
          {count}
        </span>
        {whole && (
          <Describe
            group={whole}
            name={root.name}
            describing={describing === whole.id}
            onDescribing={on => onDescribing(on ? whole.id : null)}
            onSave={description => onGroup(whole.id, { description })}
            part="button"
          />
        )}
        <IconButton
          size="xs"
          label={t('insertsRemoveFolder', { name: root.name })}
          title=""
          onClick={onRemove}
        >
          <X size={16} strokeWidth={ICON_STROKE} aria-hidden="true" />
        </IconButton>
      </div>
      {whole && (
        <Describe
          group={whole}
          name={root.name}
          describing={describing === whole.id}
          onDescribing={on => onDescribing(on ? whole.id : null)}
          onSave={description => onGroup(whole.id, { description })}
          part="line"
        />
      )}
      {many && expanded && (
        <ul className="montage-groups">
          <li className="montage-group">
            <Checkbox
              size="sm"
              aria-label={t('insertsAllFolders', { name: root.name })}
              label={t('insertsAllFolders', { name: root.name })}
              // Partly on, a press brings the rest; only a full set is taken off whole.
              checked={on.length === own.length}
              indeterminate={on.length > 0 && on.length < own.length}
              onChange={next => onAll(!next)}
            />
          </li>
          {own.map(group => {
            const path = group.path.slice(1);
            const label = path.join(' / ') || root.name;
            const parent = path.slice(0, -1).join(' / ');
            return (
              <li key={group.id} className="montage-group">
                <div className="montage-group-row">
                  <Checkbox
                    size="sm"
                    checked={!group.off}
                    aria-label={label}
                    label={
                      <span className="montage-folder-name" title={label}>
                        {parent && <span className="montage-muted">{parent} / </span>}
                        {path.at(-1) ?? root.name}
                      </span>
                    }
                    onChange={next => onGroup(group.id, { off: !next })}
                  />
                  <span className="montage-muted">{group.clips}</span>
                  <Describe
                    group={group}
                    name={label}
                    describing={describing === group.id}
                    onDescribing={next => onDescribing(next ? group.id : null)}
                    onSave={description => onGroup(group.id, { description })}
                    part="button"
                  />
                </div>
                <Describe
                  group={group}
                  name={label}
                  describing={describing === group.id}
                  onDescribing={next => onDescribing(next ? group.id : null)}
                  onSave={description => onGroup(group.id, { description })}
                  part="line"
                />
              </li>
            );
          })}
        </ul>
      )}
    </li>
  );
}

/**
 * A folder's description, a side matter: the pencil shows when the row is pointed at or
 * focused, the field opens right where the line would be, and a description that exists is a
 * quiet line under the name. It is two parts (the pencil beside the name, the line under it)
 * that the row places apart.
 */
function Describe({
  group,
  name,
  describing,
  onDescribing,
  onSave,
  part
}: {
  group: InsertsGroup;
  name: string;
  describing: boolean;
  onDescribing(on: boolean): void;
  onSave(description: string): void;
  part: 'button' | 'line';
}) {
  const { t } = useI18n();
  if (part === 'button') {
    if (group.off) return null;
    return (
      <IconButton
        size="xs"
        className="montage-reveal"
        label={t('insertsFolderDescription', { name })}
        title=""
        onClick={() => onDescribing(true)}
      >
        <Pencil size={16} strokeWidth={ICON_STROKE} aria-hidden="true" />
      </IconButton>
    );
  }
  if (describing)
    return (
      <DescribeField
        label={t('insertsFolderDescription', { name })}
        value={group.description}
        onSave={onSave}
        onDone={() => onDescribing(false)}
      />
    );
  return group.description && !group.off ? (
    <p className="montage-muted montage-description" title={group.description}>
      {group.description}
    </p>
  ) : null;
}

/** Enter or leaving the field keeps what was written; Escape drops it. */
function DescribeField({
  label,
  value,
  onSave,
  onDone
}: {
  label: string;
  value: string;
  onSave(description: string): void;
  onDone(): void;
}) {
  const { t } = useI18n();
  const [draft, setDraft] = useState(value);
  // A field that is removed may still report its blur; the first ending is the only one.
  const ended = useRef(false);
  const finish = (save: boolean) => {
    if (ended.current) return;
    ended.current = true;
    if (save && draft !== value) onSave(draft);
    onDone();
  };
  return (
    <Input
      size="sm"
      className="montage-describe"
      autoFocus
      value={draft}
      maxLength={160}
      aria-label={label}
      placeholder={t('insertsFolderDescriptionPlaceholder')}
      onChange={event => setDraft(event.target.value)}
      onBlur={() => finish(true)}
      onKeyDown={event => {
        if (event.key === 'Enter') finish(true);
        else if (event.key === 'Escape') {
          event.stopPropagation();
          finish(false);
        }
      }}
    />
  );
}

// ---------------------------------------------------------------- the settings

function Settings({
  recipe,
  onPick
}: {
  recipe: RecipeModel;
  onPick(what: 'hook' | 'music'): void;
}) {
  const { t, language } = useI18n();
  const { setup } = recipe;
  const { timing, hook } = setup;
  const number = (value: number) => value.toLocaleString(language, { maximumFractionDigits: 1 });
  const tooLong = timing.mode === 'fixed' && timing.durationSeconds > timing.everySeconds;
  const seconds = t('secondsUnit');
  const rhythm =
    timing.mode === 'fixed'
      ? t('montageRhythmFixed', {
          every: number(timing.everySeconds),
          length: number(timing.durationSeconds)
        })
      : timing.mode === 'random'
        ? t('montageRhythmRandom', {
            length: timing.randomDurationSeconds.map(number).join('–')
          })
        : t('insertsTimingFull');
  const fromFolder = hook.source === 'folder' && hook.folder !== null;

  return (
    <ul className="montage-rows">
      <SettingRow label={t('montageRhythm')}>
        <PanelValue label={t('montageRhythm')} value={rhythm}>
          <div className="montage-fields">
            <SegmentedControl<InsertTimingMode>
              size="sm"
              label={t('insertsTiming')}
              value={timing.mode}
              options={(Object.keys(TIMING) as InsertTimingMode[]).map(value => ({
                value,
                label: t(TIMING[value])
              }))}
              onChange={mode => recipe.change({ timing: { ...timing, mode } })}
            />
            {timing.mode !== 'random' && (
              <Field label={t('insertsEvery')}>
                <InputNumber
                  size="sm"
                  aria-label={t('insertsEvery')}
                  suffix={seconds}
                  value={timing.everySeconds}
                  min={1}
                  max={60}
                  step={0.5}
                  onChange={value =>
                    recipe.change({ timing: { ...timing, everySeconds: value || 1 } })
                  }
                />
              </Field>
            )}
            {timing.mode === 'fixed' && (
              <Field
                label={t('insertsDuration')}
                error={tooLong ? t('insertsDurationTooLong') : null}
              >
                <InputNumber
                  size="sm"
                  aria-label={t('insertsDuration')}
                  suffix={seconds}
                  invalid={tooLong}
                  value={timing.durationSeconds}
                  min={0.6}
                  max={30}
                  // Steps are counted from the minimum: by halves, 3 would read 3.1.
                  step={0.1}
                  onChange={value =>
                    recipe.change({ timing: { ...timing, durationSeconds: value || 1 } })
                  }
                />
              </Field>
            )}
            <Field label={t('insertsLeadIn')}>
              <InputNumber
                size="sm"
                aria-label={t('insertsLeadIn')}
                suffix={seconds}
                value={timing.leadInSeconds}
                min={0}
                max={30}
                step={0.5}
                onChange={value =>
                  recipe.change({ timing: { ...timing, leadInSeconds: value || 0 } })
                }
              />
            </Field>
          </div>
        </PanelValue>
      </SettingRow>
      <SettingRow label={t('montageMotion')}>
        <MenuValue
          label={t('montageMotion')}
          value={t(ZOOM[setup.zoom])}
          items={(Object.keys(ZOOM) as InsertZoom[]).map(zoom => ({
            id: zoom,
            label: t(ZOOM[zoom]),
            checked: setup.zoom === zoom,
            onSelect: () => recipe.change({ zoom })
          }))}
        />
      </SettingRow>
      <SettingRow label={t('insertsHook')}>
        <PanelValue
          label={t('insertsHook')}
          value={fromFolder ? hook.folder!.name : t('insertsHookNone')}
        >
          <div className="montage-fields">
            <SegmentedControl<'none' | 'folder'>
              size="sm"
              label={t('insertsHook')}
              value={fromFolder ? 'folder' : 'none'}
              options={[
                { value: 'none', label: t('insertsHookNone') },
                { value: 'folder', label: t('insertsHookFolder') }
              ]}
              // A hook from a folder begins with the folder; backing out of it leaves no hook.
              onChange={source =>
                source === 'folder' && !hook.folder
                  ? onPick('hook')
                  : recipe.change({ hook: { ...hook, source } })
              }
            />
            {fromFolder && (
              <>
                <Field label={t('montageFolder')}>
                  <Button
                    size="sm"
                    variant="outline"
                    block
                    className="montage-pick"
                    aria-label={`${t('insertsHookFolderLabel')}: ${hook.folder!.name}`}
                    onClick={() => onPick('hook')}
                  >
                    {hook.folder!.name}
                  </Button>
                </Field>
                <Field label={t('montageLength')}>
                  <InputNumber
                    size="sm"
                    aria-label={t('insertsHookSeconds')}
                    suffix={seconds}
                    value={hook.durationSeconds}
                    min={0.5}
                    max={INSERT_HOOK_MAX_SECONDS}
                    step={0.5}
                    onChange={value =>
                      recipe.change({ hook: { ...hook, durationSeconds: value || 3 } })
                    }
                  />
                </Field>
                <Field label={t('montageText')}>
                  <Input
                    size="sm"
                    value={hook.text}
                    maxLength={120}
                    aria-label={t('insertsHookText')}
                    placeholder={t('insertsHookTextPlaceholder')}
                    onChange={event =>
                      recipe.change({ hook: { ...hook, text: event.target.value } })
                    }
                  />
                </Field>
              </>
            )}
          </div>
        </PanelValue>
      </SettingRow>
      <SettingRow label={t('insertsLaneMusic')}>
        <MenuValue
          label={t('insertsLaneMusic')}
          value={setup.music?.name ?? t('insertsNoMusic')}
          items={[
            {
              id: 'pick',
              label: t('insertsChooseFolder'),
              onSelect: () => onPick('music')
            },
            {
              id: 'none',
              label: t('insertsNoMusic'),
              disabled: !setup.music,
              onSelect: () => recipe.change({ music: null })
            }
          ]}
        />
      </SettingRow>
      <SettingRow label={t('insertsVariations')}>
        <InputNumber
          size="sm"
          steppers
          aria-label={t('insertsVariations')}
          value={setup.variations}
          min={1}
          max={INSERTS_MAX_VARIATIONS}
          step={1}
          stepUpLabel={t('insertsMoreVariations')}
          stepDownLabel={t('insertsFewerVariations')}
          onChange={value =>
            recipe.change({
              variations: Math.min(INSERTS_MAX_VARIATIONS, Math.max(1, Math.round(value || 1)))
            })
          }
        />
      </SettingRow>
    </ul>
  );
}

function Field({
  label,
  error = null,
  children
}: {
  label: string;
  error?: string | null;
  children: ReactNode;
}) {
  return (
    <div className="montage-field">
      <span className="montage-row-label">{label}</span>
      {children}
      {error && <span className="montage-field-error">{error}</span>}
    </div>
  );
}
