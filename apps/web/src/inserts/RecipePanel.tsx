/**
 * The «Вставки» tab (087). What the montage is made from scrolls above: the video, the clips, how
 * they are laid. What the person wants of it, what came of that and the one step to press stand
 * together at the foot and never scroll away.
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
import { usePersistedState } from '../team/persistedView';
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
  /** The search for the old inserts asks and answers here, over the step that follows it. */
  search?: FindModel | null;
  /** The same video in auto inserts, when it has no inserts to replace. */
  onInserts?: () => void;
  /** Only the person can lay the clips, and there are clips: the step that takes there. */
  onLay?: (() => void) | null;
  /** What the foot stands in with the wish over it, so that the two move as one. */
  around?: RefObject<HTMLElement | null>;
}

/** What the search for the old inserts has to say at the foot, null when it is nothing. */
function searchFoot(finding: FindModel | null, withheld: boolean) {
  if (!finding) return null;
  const { state, price, error } = finding;
  const outdated = finding.outdated && (state === 'idle' || state === 'ready');
  const ask =
    state === 'confirm'
      ? ('confirm' as const)
      : state === 'ready' && price !== null
        ? ('find' as const)
        : state === 'done' && finding.count === 0
          ? ('none' as const)
          : null;
  if (!outdated && !ask && !error) return null;
  return { outdated, ask, error, bare: withheld && price !== 0, price, missing: finding.missing };
}

/**
 * The foot's box, and how it changes: what it said dissolves into what it says now, a taller or
 * shorter foot travels to its new edge, and one with nothing left to say fades where it stood.
 */
function Foot({
  shows,
  around,
  children
}: {
  shows: string | null;
  around?: RefObject<HTMLElement | null>;
  children?: ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  // What the foot stands in is known while the foot is not there too: the wish over it travels
  // to its new place when the foot comes, grows or goes.
  const within = () => around?.current ?? box.current?.parentElement;
  const change = () => {
    rememberPlaces(
      within(),
      '.montage-wishes, .montage-panel-foot:not(.is-leaving), .montage-panel-foot > *'
    );
    if (shows === null) return leaveCopy(box.current, 'is-leaving');
    crossfadePart(box.current, { keep: true, brief: true });
  };
  useLayoutEffect(() => {
    moveFromPlaces(around?.current ?? box.current?.parentElement);
  }, [shows, around]);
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

export function RecipeFoot({
  agent,
  search = null,
  onInserts,
  onLay = null,
  around,
  ...input
}: RecipeFootProps) {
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
  const { plan, reading, finding } = input;
  const asks = searchFoot(search, withheld);
  const lay = onLay && reading.library.clips.length > 0 ? onLay : null;
  if (!body && !error && !unmatched && !other && !asks && !lay)
    return <Foot shows={null} around={around} />;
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
    inTurn,
    asks && { ...asks, missing: asks.missing > 0 },
    lay !== null
  ]);
  return (
    <Foot shows={shows} around={around}>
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
      {asks?.error && (
        <p className="montage-foot-error" role="alert">
          {asks.error}
        </p>
      )}
      {unmatched && (
        <p className="montage-muted">
          {t(unmatched === 'wish' ? 'insertsNoneWished' : 'insertsNoMatch')}
        </p>
      )}
      {asks?.outdated && (
        <p className="montage-muted" role="status">
          {t(asks.bare ? 'reinsertOutdatedBare' : 'reinsertOutdated')}
        </p>
      )}
      {asks?.ask === 'confirm' && (
        <>
          <p className="montage-muted" role="status">
            {t('reinsertCaptionsUnsure')}
          </p>
          <PaidButton
            label="reinsertGoOn"
            free="reinsertGoOnFree"
            price={asks.price}
            missing={asks.missing}
            onPress={search!.confirm}
          />
          <Button block variant="ghost" color="neutral" onClick={search!.cancel}>
            {t('cancel')}
          </Button>
        </>
      )}
      {asks?.ask === 'find' && (
        <PaidButton
          label="reinsertFind"
          free="reinsertFindFree"
          price={asks.price}
          missing={asks.missing}
          onPress={search!.run}
        />
      )}
      {asks?.ask === 'none' && (
        <>
          <p className="montage-muted" role="status">
            {t('reinsertNoInserts')}
          </p>
          <Button block color="primary" onClick={onInserts}>
            {t('insertsPageTitle')}
          </Button>
        </>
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
      {lay && (
        <Button block color="primary" onClick={lay}>
          {t('montageLayClips')}
        </Button>
      )}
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
  const dock = useRef<HTMLDivElement>(null);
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
      finding.error !== null)
      ? finding
      : null;
  const found = search?.state === 'done' ? search : null;
  const { setup } = recipe;
  return (
    <>
      <div ref={scroll} className="montage-scroll">
        <section className="montage-section">
          <Source
            library={library}
            id={setup.voice?.id ?? null}
            name={setup.voice?.name ?? null}
            found={found?.count || null}
            onPick={() => onPick('video')}
          />
          {found && found.captionsUnsure && found.count > 0 && (
            <p className="montage-muted">{t('reinsertCaptionsUnsure')}</p>
          )}
        </section>
        <section className="montage-section">
          <Folders recipe={recipe} reading={reading} onAdd={() => onPick('folder')} />
          <Sights sights={sights} root={scroll} />
        </section>
        <section className="montage-section">
          <Settings
            recipe={recipe}
            onPick={onPick}
            replacing={replacing}
            assisted={assisted}
            mostVariations={withheld ? laid : INSERTS_MAX_VARIATIONS}
          />
        </section>
      </div>
      <div ref={dock} className="montage-dock">
        {!withheld && (
          <div className="montage-wishes">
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
          </div>
        )}
        <RecipeFoot {...foot} search={search} onInserts={onInserts} onLay={onLay} around={dock} />
      </div>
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
  found,
  onPick
}: {
  library: MediaLibrary;
  id: string | null;
  name: string | null;
  /** How many old inserts the search found in it; null when none, or while it has not looked. */
  found: number | null;
  onPick(): void;
}) {
  const { t, language } = useI18n();
  const picture = useTile(library, id);
  const facts = useFacts(library, id);
  const known = [
    facts ? formatTimelineMs(Math.floor(facts.durationMs / 1000) * 1000) : null,
    found === null ? null : t(reinsertFoundKey(language, found), { count: found })
  ].filter(part => part !== null);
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
        {known.length > 0 && <span className="montage-muted">{known.join(' · ')}</span>}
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

/** Whether the settings that are set once stand open: the person's choice, kept on this device. */
const MORE_KEY = 'soty.studio.inserts.more';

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
  const withheld = useAiWithheld();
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
  const variations = Math.min(mostVariations, setup.variations);

  // The rhythm and the motion are changed with every montage, and they stand open. The rest is
  // set once: one row holds it and says what is on, or, with nothing on, what is in there.
  const rest = [
    ...(replacing
      ? []
      : [
          { name: t('insertsHook'), on: fromFolder ? t('insertsHook') : null },
          { name: t('insertsLaneMusic'), on: setup.music ? t('insertsLaneMusic') : null }
        ]),
    ...(mostVariations > 1
      ? [
          {
            name: t('insertsVariations'),
            on: variations > 1 ? t('montageVariationsCount', { count: variations }) : null
          }
        ]
      : []),
    ...(assisted
      ? [{ name: t('insertsFresh'), on: setup.rememberAcrossJobs ? t('insertsFresh') : null }]
      : [])
  ];
  // Folding is for room: two rows behind one more would save none, and with no wish at the foot
  // there is room for them all.
  const folds = !withheld && rest.length > 2;
  const [open, setOpen] = usePersistedState(MORE_KEY, false, value =>
    typeof value === 'boolean' ? value : null
  );
  const shown = !folds || open;
  const on = rest.flatMap(part => part.on ?? []);
  const summary = on.length > 0 ? on.join(' · ') : rest.map(part => part.name).join(', ');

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
      {folds && (
        <li className="montage-row montage-more">
          <span className="montage-row-label">{t('montageMore')}</span>
          <Button
            size="sm"
            variant="ghost"
            className="montage-row-value"
            aria-label={`${t('montageMore')}: ${summary}`}
            aria-expanded={open}
            trailing={
              <ChevronRight
                size={16}
                strokeWidth={ICON_STROKE}
                aria-hidden="true"
                className={open ? 'montage-chevron is-open' : 'montage-chevron'}
              />
            }
            onClick={() => setOpen(current => !current)}
          >
            <span className={on.length > 0 ? 'montage-more-on' : 'montage-more-on is-names'}>
              {summary}
            </span>
          </Button>
        </li>
      )}
      {shown && !replacing && (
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
      {shown && !replacing && (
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
      {shown && mostVariations > 1 && (
        <SettingRow label={t('insertsVariations')}>
          <InputNumber
            size="sm"
            steppers
            aria-label={t('insertsVariations')}
            value={variations}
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
      {shown && assisted && (
        <SettingRow label={t('insertsRepeats')}>
          <MenuValue
            label={t('insertsRepeats')}
            value={t(setup.rememberAcrossJobs ? 'insertsRepeatsAvoid' : 'insertsRepeatsAllow')}
            items={[
              {
                id: 'avoid',
                label: t('insertsMemory'),
                checked: setup.rememberAcrossJobs,
                onSelect: () => recipe.change({ rememberAcrossJobs: true })
              },
              {
                id: 'allow',
                label: t('insertsMemoryOff'),
                checked: !setup.rememberAcrossJobs,
                onSelect: () => recipe.change({ rememberAcrossJobs: false })
              }
            ]}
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
