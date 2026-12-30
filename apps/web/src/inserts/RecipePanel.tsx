/**
 * The «Вставки» tab (087): what the montage is made from and how, as a list the person reads
 * top to bottom, and at its foot the one step that costs anything.
 *
 * It draws the models of `model.ts` and knows nothing of requests, keys or storage. What costs
 * nothing is laid on the montage at once; for the rest the foot offers to make it again.
 */

import {
  CLIP_LOOKS_AUTO_DAILY,
  DEFAULT_INSERT_APART_SECONDS,
  INSERT_APART_SECONDS,
  INSERT_EVERY_SECONDS,
  INSERT_HOOK_MAX_SECONDS,
  INSERT_HOOK_MIN_SECONDS,
  INSERT_LEAD_IN_SECONDS,
  INSERT_RANGE_FROM_SECONDS,
  INSERTS_MAX_FOLDERS,
  INSERTS_MAX_VARIATIONS,
  steadyTiming,
  type InsertTimingMode,
  type InsertTimingSettings,
  type InsertZoom
} from '@video-compressor/shared';
import { ChevronRight, Dices, Film, Folder, Plus, Replace, UsersRound, X } from 'lucide-react';
import { useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { ICON_SIZE, ICON_STROKE } from '../components/icons';
import {
  Button,
  Checkbox,
  FileName,
  IconButton,
  Input,
  InputNumber,
  Progress,
  SegmentedControl,
  Spinner,
  Switch,
  Textarea
} from '../components/ui/index';
import {
  creditsCountKey,
  creditsUpToKey,
  montageAddKey,
  reinsertFoundKey,
  useI18n,
  type TranslationKey
} from '../i18n';
import { useAiWithheld } from '../credits/access';
import { useCellsVisible } from '../credits/useCellsVisible';
import { crossfadePart, leaveCopy } from '../lib/auto-crossfade';
import { BeforeChange } from '../lib/before-change';
import { moveFromPlaces, rememberPlaces } from '../lib/layout-move';
import { Describe } from './Describe';
import { SourceSwitch } from './SourceSwitch';
import { PaidButton } from '../studio/ai/PaidButton';
import { useFacts, useTile } from '../studio/media/hooks';
import { MenuValue, PanelValue, SettingRow } from '../studio/montage/settings';
import type { MediaLibrary } from '../studio/montage/types';
import { formatTimelineMs } from '../studio/time';
import type { InsertsGroup, InsertsRoot } from './job';
import type {
  FindModel,
  OtherClips,
  PlanModel,
  ReadingModel,
  RecipeModel,
  SightsModel
} from './model';
import { WishLines } from './WishLines';
import type { WishState } from './wish-state';
import { REINSERT_TOOL, type InsertsMode } from './project';

const TIMING: Record<InsertTimingMode, TranslationKey> = {
  fixed: 'insertsTimingFixed',
  full: 'insertsTimingFull',
  auto: 'insertsTimingAuto'
};
const ZOOM: Record<InsertZoom, TranslationKey> = {
  combo: 'insertsZoomCombo',
  alternate: 'insertsZoomAlternate',
  in: 'insertsZoomIn',
  out: 'insertsZoomOut',
  none: 'insertsZoomNone'
};
const PROBLEM: Record<NonNullable<PlanModel['problem']>, TranslationKey> = {
  'short-clips': 'insertsClipsShort',
  'no-room': 'insertsNoRoom'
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
  /** `reinsert`: the inserts of a finished video are replaced. */
  mode?: InsertsMode;
  /** Replace-inserts mode: the search for the old inserts. */
  finding?: FindModel;
  /** Other clips from the same answer; null while the tool has laid none. */
  other?: OtherClips | null;
  /** The clips were laid folder after folder, for nothing: the words were not looked at. */
  filled?: boolean;
}

/** What the panel's foot says; the same for every state it can be in, so a test can read it. */
export interface RecipeFootState {
  body:
    | { kind: 'agent' }
    | { kind: 'stopped' }
    | { kind: 'reading'; step: TranslationKey; fraction: number | null; search?: true }
    | { kind: 'composing' }
    | { kind: 'compose'; price: number; missing: number; again: boolean; adding: number }
    | { kind: 'problem'; text: TranslationKey }
    | null;
  /** In the person's words, over the button. */
  error: string | null;
  /** The error is the reading's: it can be tried again. */
  retry: boolean;
  /** Nothing came to be laid, and why: said over the button, instead of an empty lane alone. */
  unmatched: PlanModel['unmatched'];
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
  made,
  finding
}: RecipeFootInput): RecipeFootState | null {
  const error = recipe.error ?? reading.error ?? plan.error;
  const retry = recipe.error === null && reading.error !== null;
  let unmatched: PlanModel['unmatched'] = null;
  const done = (body: RecipeFootState['body']): RecipeFootState | null =>
    body || error || unmatched ? { body, error, retry, unmatched } : null;

  const fresh = plan.state === 'fresh';
  if (reading.needsAgent || (finding?.needsAgent && recipe.setup.voice))
    return done({ kind: 'agent' });
  const busy = reading.voice === 'running' || (reading.clips === 'running' && !fresh);
  // The search and the reading both fetch the video: one line says it, and it is this one. The
  // reading's share fills it until the search can tell its own.
  if (finding?.state === 'running') {
    const fetching = finding.stage === 'downloading';
    return done({
      kind: 'reading',
      step: fetching ? 'montageLoading' : 'reinsertFinding',
      fraction:
        finding.fraction ??
        (fetching && busy && reading.step === 'downloading' ? reading.fraction : null),
      search: true
    });
  }
  // A reading the person stopped: nothing can be composed until it goes on.
  if (reading.stopped && !fresh) return done({ kind: 'stopped' });
  if (busy)
    return done({
      kind: 'reading',
      step: STEP[reading.step ?? 'clips'],
      fraction: reading.fraction
    });
  if (plan.state === 'running') return done({ kind: 'composing' });
  const read = reading.voice === 'ready' && reading.clips === 'ready';
  unmatched = plan.unmatched;
  if (fresh || !read) return done(null);
  if (plan.problem) return done({ kind: 'problem', text: PROBLEM[plan.problem] });
  return done(
    plan.state === 'ready' && plan.price !== null
      ? {
          kind: 'compose',
          price: plan.price,
          missing: plan.missing,
          again: made,
          adding: plan.adding
        }
      : null
  );
}

export interface RecipeFootProps extends RecipeFootInput {
  /** What stands here when listening needs the Soty app and it is not there. */
  agent: ReactNode;
}

/**
 * The foot's box, and how it changes: what it said dissolves into what it says now, a taller or
 * shorter foot travels to its new edge, and one with nothing left to say fades where it stood.
 */
function Foot({ shows, children }: { shows: string | null; children?: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const change = () => {
    if (shows === null) return leaveCopy(box.current, 'is-leaving');
    rememberPlaces(box.current?.parentElement, '.montage-panel-foot, .montage-panel-foot > *');
    crossfadePart(box.current, { keep: true, brief: true });
  };
  useLayoutEffect(() => {
    moveFromPlaces(box.current?.parentElement);
  }, [shows]);
  return (
    <>
      <BeforeChange of={shows} run={change} />
      {shows !== null && (
        <div ref={box} className="montage-panel-foot">
          {children}
        </div>
      )}
    </>
  );
}

export function RecipeFoot({ agent, ...input }: RecipeFootProps) {
  const { t, language } = useI18n();
  const withheld = useAiWithheld();
  const cells = useCellsVisible();
  const foot = recipeFoot(input);
  const { error = null, retry = false, unmatched = null } = foot ?? {};
  // Without a bought space the montage is made by hand: composing it, and what stands in the way
  // of composing it, are the AI's.
  const kind = foot?.body?.kind;
  const composing = kind === 'compose' || kind === 'problem';
  const body = withheld && composing ? null : (foot?.body ?? null);
  // While something is read or made, that is all the foot says.
  const other = !body || body.kind === 'compose' ? (input.other ?? null) : null;
  if (!body && !error && !unmatched && !other) return <Foot shows={null} />;
  const { plan, reading, finding } = input;
  // One cross for one line: it stops all that the line stands for.
  const stop = () => {
    if (body?.kind !== 'reading') return;
    if (body.search) finding?.cancel();
    if (reading.voice === 'running' || reading.clips === 'running') reading.cancel();
  };
  // Not the share read so far: its bar moves by itself.
  const inTurn = body?.kind === 'compose' && input.filled === true;
  const shows = JSON.stringify([
    body && { ...body, fraction: null },
    error,
    retry,
    unmatched,
    cells,
    other !== null,
    inTurn
  ]);
  return (
    <Foot shows={shows}>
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
      {unmatched && (
        <p className="montage-muted">
          {t(unmatched === 'wish' ? 'insertsNoneWished' : 'insertsNoMatch')}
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
          <IconButton size="sm" label={t('cancel')} onClick={stop}>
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
      {inTurn && <p className="montage-muted">{t('reinsertInTurn')}</p>}
      {body?.kind === 'compose' && (
        <PaidButton
          label={
            body.adding > 0
              ? montageAddKey(language, body.adding)
              : input.mode === REINSERT_TOOL
                ? body.again
                  ? 'reinsertComposeAgain'
                  : 'reinsertCompose'
                : body.again
                  ? 'montageComposeAgain'
                  : 'montageCompose'
          }
          price={body.price}
          missing={body.missing}
          count={body.adding}
          // Variations that were asked for and are not there are not «another one instead».
          quiet={body.again && body.adding === 0}
          onPress={plan.run}
        />
      )}
      {other && (
        <Button
          block
          variant="ghost"
          leading={<Dices size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />}
          disabled={!other.ready}
          onClick={other.run}
        >
          {t('montageOtherClips')}
        </Button>
      )}
      {body?.kind === 'problem' && <p className="montage-muted">{t(body.text)}</p>}
    </Foot>
  );
}

// ---------------------------------------------------------------- the panel

export interface RecipePanelProps extends RecipeFootProps {
  library: MediaLibrary;
  sights: SightsModel;
  onPick(what: 'video' | 'folder' | 'hook' | 'music'): void;
  /** The same video in auto inserts, when it has no inserts to replace. */
  onInserts(): void;
  /** The tool lays inserts on this montage by itself, now or since it was paid for once. */
  assisted: boolean;
  /** How many variations the montage has, the ones not shown among them. */
  laid: number;
  /** Set while nothing lies on the timeline and only the person can lay it: to the clips. */
  onLay: (() => void) | null;
  /** What the wish has come to on the montage. */
  wished: WishState;
  /** Puts the clips the shares of the wish ask for, for nothing. */
  onWished(): void;
}

export function RecipePanel({
  library,
  sights,
  onPick,
  onInserts,
  assisted,
  laid,
  onLay,
  wished,
  onWished,
  ...foot
}: RecipePanelProps) {
  const scroll = useRef<HTMLDivElement>(null);
  const { t } = useI18n();
  const withheld = useAiWithheld();
  const { recipe, reading, mode, finding } = foot;
  const replacing = mode === REINSERT_TOOL;
  // The search is a paid step but for a video whose places are kept here.
  const search =
    replacing &&
    finding &&
    (!withheld ||
      finding.outdated ||
      finding.state === 'done' ||
      finding.price === 0 ||
      finding.error !== null);
  const { setup } = recipe;
  return (
    <>
      <div ref={scroll} className="montage-scroll">
        <section className="montage-section">
          <Source
            library={library}
            id={setup.voice?.id ?? null}
            name={setup.voice?.name ?? null}
            onPick={() => onPick('video')}
          />
        </section>
        {search && (
          <section className="montage-section">
            <Finding finding={finding} onInserts={onInserts} />
          </section>
        )}
        <section className="montage-section">
          <Folders recipe={recipe} reading={reading} onAdd={() => onPick('folder')} />
          <Sights sights={sights} root={scroll} />
          {onLay && reading.library.clips.length > 0 && (
            <Button block color="primary" onClick={onLay}>
              {t('montageLayClips')}
            </Button>
          )}
          {assisted && (
            <Checkbox
              size="sm"
              label={t('insertsMemory')}
              checked={setup.rememberAcrossJobs}
              onChange={rememberAcrossJobs => recipe.change({ rememberAcrossJobs })}
            />
          )}
        </section>
        <section className="montage-section">
          {!withheld && (
            <>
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
              <WishLines state={wished} onApply={onWished} />
            </>
          )}
          <Settings
            recipe={recipe}
            onPick={onPick}
            replacing={replacing}
            assisted={assisted}
            mostVariations={withheld ? laid : INSERTS_MAX_VARIATIONS}
          />
        </section>
      </div>
      <RecipeFoot {...foot} />
    </>
  );
}

// ---------------------------------------------------------------- the search

/**
 * The button that looks for the old inserts of a finished video, and what it says after. While it
 * looks, the panel's foot says so: there is one line for a wait, not one per thing waited for.
 */
function Finding({ finding, onInserts }: { finding: FindModel; onInserts(): void }) {
  const { t, language } = useI18n();
  const withheld = useAiWithheld();
  const { state, price, error } = finding;
  return (
    <>
      {state === 'done' && (
        <p className="montage-muted">
          {finding.count === 0
            ? t('reinsertNoInserts')
            : t(reinsertFoundKey(language, finding.count), { count: finding.count })}
        </p>
      )}
      {state === 'done' && finding.count === 0 && (
        <Button block color="primary" onClick={onInserts}>
          {t('insertsPageTitle')}
        </Button>
      )}
      {finding.outdated && (state === 'idle' || state === 'ready') && (
        <p className="montage-muted" role="status">
          {t(withheld && finding.price !== 0 ? 'reinsertOutdatedBare' : 'reinsertOutdated')}
        </p>
      )}
      {state === 'done' && finding.captionsUnsure && finding.count > 0 && (
        <p className="montage-muted">{t('reinsertCaptionsUnsure')}</p>
      )}
      {state === 'confirm' && (
        <>
          <p className="montage-muted" role="status">
            {t('reinsertCaptionsUnsure')}
          </p>
          <PaidButton
            label="reinsertGoOn"
            free="reinsertGoOnFree"
            price={price}
            missing={finding.missing}
            onPress={finding.confirm}
          />
          <Button block variant="ghost" color="neutral" onClick={finding.cancel}>
            {t('cancel')}
          </Button>
        </>
      )}
      {state === 'ready' && price !== null && (
        <PaidButton
          label="reinsertFind"
          free="reinsertFindFree"
          price={price}
          missing={finding.missing}
          onPress={finding.run}
        />
      )}
      {error && (
        <p className="montage-foot-error" role="alert">
          {error}
        </p>
      )}
    </>
  );
}

// ---------------------------------------------------------------- the themes

/**
 * The clips looked at: the offer with its price, then how far it is. What it says next takes the
 * place of what it said, and what stands under it moves to its new place.
 */
function Sights({ sights, root }: { sights: SightsModel; root: RefObject<HTMLElement | null> }) {
  const { t, language } = useI18n();
  const withheld = useAiWithheld();
  const box = useRef<HTMLDivElement>(null);
  const cells = useCellsVisible();
  const { waiting, today, unsorted, price, missing, rest, auto, turnsOn, progress, error } = sights;
  const kind = withheld
    ? null
    : progress
      ? progress.sorting && progress.done >= progress.total
        ? 'sorting'
        : 'looking'
      : waiting > 0 || unsorted
        ? 'offer'
        : error
          ? 'error'
          : auto !== null
            ? 'idle'
            : null;
  // Not the clips done so far: the line counts them by itself.
  const shows =
    kind &&
    JSON.stringify([
      kind,
      error,
      kind === 'offer' && [price, missing, today < waiting, rest, turnsOn]
    ]);
  const change = () => {
    rememberPlaces(root.current, '.montage-section, .montage-section > *');
    if (shows === null) leaveCopy(box.current, 'is-leaving');
    else crossfadePart(box.current, { keep: true, brief: true });
  };
  useLayoutEffect(() => {
    moveFromPlaces(root.current);
  }, [shows, root]);
  return (
    <>
      <BeforeChange of={shows} run={change} />
      {kind && (
        <div ref={box} className="montage-sights">
          {progress && (
            <div className="montage-foot-run">
              <span className="montage-source-copy">
                <span aria-live="polite">
                  {kind === 'sorting'
                    ? t('insertsNamingThemes')
                    : t('insertsLooking', { done: progress.done, total: progress.total })}
                </span>
                <Progress
                  value={
                    kind === 'looking' && progress.total
                      ? Math.round((progress.done / progress.total) * 100)
                      : undefined
                  }
                  size="xs"
                  color="primary"
                  decorative
                />
              </span>
              <IconButton size="sm" label={t('insertsLookStop')} onClick={sights.stop}>
                <X size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
              </IconButton>
            </div>
          )}
          {kind === 'offer' && (
            <>
              <PaidButton
                label="insertsLook"
                free="insertsSort"
                price={price}
                missing={missing}
                quiet
                onPress={sights.look}
              />
              {price > 0 && !missing && today < waiting ? (
                <p className="montage-muted">
                  {t('insertsLookToday', { count: today, total: waiting })}
                </p>
              ) : (
                sights.begun &&
                waiting > 0 && (
                  <p className="montage-muted">{t('insertsLookLeft', { count: waiting })}</p>
                )
              )}
            </>
          )}
          {kind === 'offer' && cells && price > 0 && !missing && rest !== null && (
            <p className="montage-muted">
              {t('insertsLookRest', {
                price: t(creditsCountKey(language, rest), { count: rest })
              })}
            </p>
          )}
          {kind === 'offer' && turnsOn && (
            <p className="montage-muted">
              {t('insertsAutoBegins', { count: CLIP_LOOKS_AUTO_DAILY })}
            </p>
          )}
          {error && !progress && (
            <p className="montage-foot-error" role="alert">
              {error}
            </p>
          )}
          {auto !== null && (
            <Switch
              size="sm"
              checked={auto}
              onChange={sights.setAuto}
              hint={t('insertsAutoHint', { count: CLIP_LOOKS_AUTO_DAILY })}
              label={
                cells
                  ? `${t('insertsAuto')} · ${t('insertsAutoPrice', {
                      price: t(creditsUpToKey(language, sights.autoPrice), {
                        count: sights.autoPrice
                      })
                    })}`
                  : t('insertsAuto')
              }
            />
          )}
        </div>
      )}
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
        <strong>
          <FileName name={name} />
        </strong>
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
  const { team } = recipe;
  const source = team?.source ?? 'mine';
  const own = source === 'team' ? [] : recipe.setup.folders;
  const folders = team && source !== 'mine' ? [...team.folders, ...own] : own;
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
      {team && <SourceSwitch value={source} onChange={team.choose} />}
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
      {source !== 'team' && own.length < INSERTS_MAX_FOLDERS && (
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
  const title = root.team?.space ? `${root.team.space} / ${root.name}` : root.name;
  const Icon = root.team ? UsersRound : Folder;
  const icon = searching ? (
    <Spinner />
  ) : (
    <Icon size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
  );

  return (
    <li className="montage-folder-item">
      <div className={root.team ? 'montage-folder is-team' : 'montage-folder'}>
        {many ? (
          <Button
            size="sm"
            variant="ghost"
            className="montage-folder-main"
            aria-expanded={expanded}
            onClick={onToggle}
          >
            {icon}
            <span className="montage-folder-name" title={title}>
              {root.team?.space && <span className="montage-muted">{root.team.space} / </span>}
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
            <span className="montage-folder-name" title={title}>
              {root.team?.space && <span className="montage-muted">{root.team.space} / </span>}
              {root.name}
            </span>
          </span>
        )}
        <span className="montage-muted" aria-live="polite">
          {count}
        </span>
        {whole && !root.team && (
          <Describe
            group={whole}
            name={root.name}
            describing={describing === whole.id}
            onDescribing={on => onDescribing(on ? whole.id : null)}
            onSave={description => onGroup(whole.id, { description })}
            part="button"
          />
        )}
        {!root.team && (
          <IconButton
            size="xs"
            label={t('insertsRemoveFolder', { name: root.name })}
            title=""
            onClick={onRemove}
          >
            <X size={16} strokeWidth={ICON_STROKE} aria-hidden="true" />
          </IconButton>
        )}
      </div>
      {whole && !root.team && (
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
                  {!root.team && (
                    <Describe
                      group={group}
                      name={label}
                      describing={describing === group.id}
                      onDescribing={next => onDescribing(next ? group.id : null)}
                      onSave={description => onGroup(group.id, { description })}
                      part="button"
                    />
                  )}
                </div>
                {!root.team && (
                  <Describe
                    group={group}
                    name={label}
                    describing={describing === group.id}
                    onDescribing={next => onDescribing(next ? group.id : null)}
                    onSave={description => onGroup(group.id, { description })}
                    part="line"
                  />
                )}
              </li>
            );
          })}
        </ul>
      )}
    </li>
  );
}

// ---------------------------------------------------------------- the settings

const HALF_SECOND = 0.5;

/**
 * The gap before the first insert is none at all or one that can be seen: a step over what is
 * between goes to the other side of it, a number typed there to the least gap.
 */
function leadInAsked(value: number, before: number): number {
  const [least] = INSERT_LEAD_IN_SECONDS;
  if (value <= 0 || value >= least) return value;
  return before - value === HALF_SECOND ? 0 : least;
}

function Settings({
  recipe,
  onPick,
  replacing,
  assisted,
  mostVariations
}: {
  recipe: RecipeModel;
  onPick(what: 'hook' | 'music'): void;
  /** The inserts of a finished video are replaced: no rhythm, no opening, no music. */
  replacing: boolean;
  /** The rhythm is what the tool lays inserts by: with nothing for it to lay there is none. */
  assisted: boolean;
  /** Without a bought space no more are composed: there are the ones that were made. */
  mostVariations: number;
}) {
  const { t, language } = useI18n();
  const { setup } = recipe;
  const { timing, hook } = setup;
  const seconds = t('secondsUnit');
  const changeTiming = (change: Partial<InsertTimingSettings>) =>
    recipe.change({ timing: steadyTiming({ ...timing, ...change }) });
  const { mode, everySeconds: from, untilSeconds: to = from } = timing;
  const apart = timing.apartSeconds ?? DEFAULT_INSERT_APART_SECONDS;
  const number = (value: number) => value.toLocaleString(language, { maximumFractionDigits: 1 });
  const rhythm =
    mode === 'auto'
      ? t('montageRhythmAuto', { every: number(apart) })
      : mode === 'full'
        ? t('insertsTimingFull')
        : from === to
          ? t('montageRhythmFixed', { every: number(from) })
          : t('montageRhythmRange', { from: number(from), to: number(to) });
  const fromFolder = hook.source === 'folder' && hook.folder !== null;

  return (
    <ul className="montage-rows">
      {!replacing && assisted && (
        <SettingRow label={t('montageRhythm')}>
          <PanelValue label={t('montageRhythm')} value={rhythm}>
            <div className="montage-fields is-rhythm">
              <SegmentedControl<InsertTimingMode>
                size="sm"
                label={t('insertsTiming')}
                value={timing.mode}
                options={(Object.keys(TIMING) as InsertTimingMode[]).map(value => ({
                  value,
                  label: t(TIMING[value])
                }))}
                onChange={asked => changeTiming({ mode: asked })}
              />
              {mode === 'auto' ? (
                <Field label={t('insertsApart')}>
                  <InputNumber
                    size="sm"
                    aria-label={t('insertsApart')}
                    suffix={seconds}
                    value={apart}
                    min={INSERT_APART_SECONDS[0]}
                    max={INSERT_APART_SECONDS[1]}
                    step={HALF_SECOND}
                    onChange={apartSeconds => changeTiming({ apartSeconds })}
                  />
                </Field>
              ) : (
                <Field label={t('insertsEvery')}>
                  <span className="montage-range">
                    <InputNumber
                      size="sm"
                      aria-label={t('insertsEveryFrom')}
                      value={from}
                      min={INSERT_RANGE_FROM_SECONDS}
                      max={INSERT_EVERY_SECONDS[mode][1]}
                      step={HALF_SECOND}
                      onChange={everySeconds => changeTiming({ everySeconds, untilSeconds: to })}
                    />
                    <span aria-hidden="true">–</span>
                    <InputNumber
                      size="sm"
                      aria-label={t('insertsEveryTo')}
                      suffix={seconds}
                      value={to}
                      min={INSERT_EVERY_SECONDS[mode][0]}
                      max={INSERT_EVERY_SECONDS[mode][1]}
                      step={HALF_SECOND}
                      onChange={untilSeconds => changeTiming({ untilSeconds })}
                    />
                  </span>
                </Field>
              )}
              <Field label={t('insertsLeadIn')}>
                <InputNumber
                  size="sm"
                  aria-label={t('insertsLeadIn')}
                  suffix={seconds}
                  value={timing.leadInSeconds}
                  min={0}
                  max={INSERT_LEAD_IN_SECONDS[1]}
                  step={HALF_SECOND}
                  onChange={value =>
                    changeTiming({ leadInSeconds: leadInAsked(value, timing.leadInSeconds) })
                  }
                />
              </Field>
            </div>
          </PanelValue>
        </SettingRow>
      )}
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
      {!replacing && (
        <SettingRow label={t('insertsHook')}>
          <PanelValue
            label={t('insertsHook')}
            value={
              // A folder of its own, whichever of the folders above are taken.
              fromFolder ? `${t('insertsHookFolder')}: ${hook.folder!.name}` : t('insertsHookNone')
            }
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
                      min={INSERT_HOOK_MIN_SECONDS}
                      max={INSERT_HOOK_MAX_SECONDS}
                      step={HALF_SECOND}
                      onChange={value =>
                        recipe.change({
                          hook: { ...hook, durationSeconds: value || INSERT_HOOK_MIN_SECONDS }
                        })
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
      )}
      {!replacing && (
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
      )}
      {mostVariations > 1 && (
        <SettingRow label={t('insertsVariations')}>
          <InputNumber
            size="sm"
            steppers
            aria-label={t('insertsVariations')}
            value={Math.min(mostVariations, setup.variations)}
            min={1}
            max={mostVariations}
            step={1}
            stepUpLabel={t('insertsMoreVariations')}
            stepDownLabel={t('insertsFewerVariations')}
            onChange={value =>
              recipe.change({
                variations: Math.min(mostVariations, Math.max(1, Math.round(value || 1)))
              })
            }
          />
        </SettingRow>
      )}
    </ul>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="montage-field">
      <span className="montage-row-label">{label}</span>
      {children}
    </div>
  );
}
