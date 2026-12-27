import { useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { ArrowDown, Eye, EyeOff } from 'lucide-react';
import {
  blockLanguage,
  countEntities,
  countOwn,
  findMatches,
  hiddenWithOldWords,
  landingPicturesToReplace,
  landingReworked,
  replaceEverywhere,
  type LandingEntityKey,
  type LandingHighlight,
  type LandingMedia,
  type LandingReplace
} from '@video-compressor/shared';
import { ICON_SIZE, ICON_STROKE } from '../components/icons';
import { Button, Card, IconButton, Input, Spinner } from '../components/ui/index';
import { isAnalyzed, useWords } from './language';
import { PictureList } from './PictureList';
import {
  analyzePrice,
  formsPrice,
  namePrice,
  type AiRun,
  type LandingAi,
  type NameKey
} from './useLandingAi';
import type { ProjectHandle } from './useProject';

const EYE = { size: ICON_SIZE, strokeWidth: ICON_STROKE, 'aria-hidden': true } as const;

function PanelCard({
  tone,
  title,
  count,
  shown,
  onShow,
  onNext,
  children
}: {
  tone: LandingHighlight;
  title: string;
  count: number | null;
  shown: boolean;
  onShow: () => void;
  /** Brings the next of them into view, on whichever page it is. */
  onNext: () => void;
  children: ReactNode;
}) {
  const { t } = useWords();
  return (
    <Card
      as="section"
      role="panel"
      className="landing-editor-card"
      data-tone={tone}
      icon={<span className="landing-editor-dot" />}
      title={title}
      aside={
        <>
          {count !== null && <span className="landing-editor-count">{count}</span>}
          {Boolean(count) && (
            <IconButton
              size="sm"
              label={`${t('landingEditorNextMatch')}: ${title}`}
              title={t('landingEditorNextMatch')}
              onClick={onNext}
            >
              <ArrowDown {...EYE} />
            </IconButton>
          )}
          <IconButton
            size="sm"
            label={`${t('landingEditorHighlight')}: ${title}`}
            title={t('landingEditorHighlight')}
            pressed={shown}
            onClick={onShow}
          >
            {shown ? <Eye {...EYE} /> : <EyeOff {...EYE} />}
          </IconButton>
        </>
      }
    >
      {children}
    </Card>
  );
}

/** Work under way: what is being done, and the way to end it. */
function Working({ text, onStop }: { text: string; onStop: () => void }) {
  const { t } = useWords();
  return (
    <div className="landing-editor-working">
      <Spinner size="sm" />
      <span role="status">{text}</span>
      <Button size="sm" variant="ghost" color="neutral" onClick={onStop}>
        {t('landingEditorStop')}
      </Button>
    </div>
  );
}

const Failed = ({ text }: { text: string }) => (
  <small className="landing-editor-failed" role="alert">
    {text}
  </small>
);

/** One line: what to put in, and the button that puts it everywhere. */
function ReplaceRow({
  label,
  disabled,
  note,
  cost,
  onChange,
  onReplace
}: {
  label: string;
  disabled?: boolean;
  note?: string | undefined;
  cost?: string | undefined;
  onChange?: (value: string) => void;
  onReplace: (value: string, clear: () => void) => void;
}) {
  const { t } = useWords();
  const [value, setValue] = useState('');
  const typed = value.trim();
  const put = (next: string) => {
    setValue(next);
    onChange?.(next.trim());
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (typed && !disabled) onReplace(typed, () => put(''));
  };
  return (
    <form className="landing-editor-row" onSubmit={submit}>
      <Input
        value={value}
        placeholder={label}
        aria-label={label}
        maxLength={200}
        onChange={event => put(event.target.value)}
      />
      <Button type="submit" variant="outline" color="neutral" disabled={!typed || disabled}>
        {cost && typed ? `${t('landingEditorReplace')} · ${cost}` : t('landingEditorReplace')}
      </Button>
      {note && typed && <small className="landing-editor-note">{note}</small>}
    </form>
  );
}

export function SidePanel({
  project,
  ai,
  language,
  shown,
  onShow,
  query,
  onQuery,
  onPlace,
  onReplaceAll,
  busyMedia,
  onDownload,
  onReplacePicture
}: {
  project: ProjectHandle;
  ai: LandingAi;
  language: string;
  shown: ReadonlySet<LandingHighlight>;
  onShow: (key: LandingHighlight) => void;
  /** What is looked for by hand. */
  query: string;
  onQuery: (query: string) => void;
  /** A block or a picture to bring into view. */
  onPlace: (id: string, page: string) => void;
  /** Shows every place of the change first, when there are several; `count` of them were changed. */
  onReplaceAll: (
    change: LandingReplace,
    apply: (leaveOut: ReadonlySet<string>, count: number) => void,
    options?: { cost?: string | undefined }
  ) => void;
  /** Pictures whose new file is on its way. */
  busyMedia: ReadonlySet<string>;
  onDownload: (media: LandingMedia) => void;
  onReplacePicture: (media: LandingMedia, file: File) => void;
}) {
  const { t, price, replacedPlaces } = useWords();
  const { state, change, view } = project;
  const { blocks } = view;
  const [names, setNames] = useState<Record<NameKey, string>>({ person: '', product: '' });
  const counts = useMemo(() => countEntities(state, blocks, language), [state, blocks, language]);
  const found = useMemo(
    () => (query.trim() ? countOwn(state, blocks, language, query) : null),
    [state, blocks, language, query]
  );
  /** The last change made here, until the next one. */
  const [replaced, setReplaced] = useState<{
    key: LandingEntityKey | 'own';
    value: string;
    count: number;
  } | null>(null);
  const showReplaced = (key: LandingEntityKey | 'own', value: string, count: number) =>
    setReplaced(count ? { key, value, count } : null);
  /** Undone, or something else is looked for: it is no longer so. */
  const stillReplaced = (key: LandingEntityKey | 'own') =>
    replaced?.key === key &&
    (key === 'own'
      ? Boolean(found) && query === replaced.value
      : state.entities[key].value === replaced.value);
  const last = useRef(new Map<string, string>());
  /** The place after the one shown last, round and round. */
  const step = (of: string, places: readonly { id: string; page: string }[]) => {
    const at = places.findIndex(({ id }) => id === last.current.get(of));
    const place = places[(at + 1) % places.length];
    if (!place) return;
    last.current.set(of, place.id);
    onPlace(place.id, place.page);
  };
  const nextMatch = (of: LandingHighlight, changes: readonly LandingReplace[]) => {
    const here = new Set(
      changes.flatMap(one =>
        findMatches(state, view, one).map(match => `${match.place} ${match.language}`)
      )
    );
    // Words of an attribute stand nowhere on the page, nor does its title.
    step(
      of,
      blocks.filter(
        block =>
          !block.attribute &&
          !titles.has(block.id) &&
          here.has(`${block.id} ${blockLanguage(state, block, language)}`)
      )
    );
  };
  const titles = useMemo(
    () =>
      new Set(
        view.pages.flatMap(({ path, title }) => {
          const first = blocks.find(block => block.page === path && !block.attribute);
          return first && title && first.source.trim().startsWith(title.trim()) ? [first.id] : [];
        })
      ),
    [view.pages, blocks]
  );
  const asItIs = (key: LandingEntityKey): LandingReplace[] => {
    const { value } = state.entities[key];
    return value ? [{ kind: 'entity', language, key, value }] : [];
  };
  const replacePrice = (key: 'price' | 'oldPrice', value: string, clear: () => void) => {
    const wanted: LandingReplace = { kind: 'entity', language, key, value };
    onReplaceAll(wanted, (leaveOut, count) => {
      change(before => replaceEverywhere(before, view, wanted, leaveOut));
      showReplaced(key, value, count);
      clear();
    });
  };
  const { run } = ai;
  const isFound = (key: LandingEntityKey) => Boolean(state.entities[key].value);
  const current = (key: LandingEntityKey) => {
    const entity = state.entities[key];
    return (
      <p className="landing-editor-current">
        {entity.value ? (entity.forms[language]?.n ?? entity.value) : t('landingEditorAbsent')}
      </p>
    );
  };

  /** What the last change here did, and the way to the places it went to. */
  const outcome = (
    key: LandingEntityKey | 'own',
    places: () => readonly LandingReplace[],
    card: LandingHighlight = key
  ) =>
    replaced &&
    stillReplaced(key) && (
      <div className="landing-editor-row landing-editor-outcome">
        <small role="status">{replacedPlaces(replaced.count)}</small>
        <Button
          size="sm"
          variant="ghost"
          color="neutral"
          onClick={() => {
            if (!shown.has(card)) onShow(card);
            nextMatch(card, places());
          }}
        >
          {t('landingEditorShowPlaces')}
        </Button>
      </div>
    );
  const failure = (action: AiRun['action'], subject: string | null = null) =>
    ai.failed?.action === action && ai.failed.subject === subject ? ai.failed.text : null;

  const nameCard = (key: NameKey, title: string, label: string) => {
    const typed = names[key];
    const cost =
      ai.offered && typed && !run ? namePrice(state, blocks, key, typed, language) : null;
    const short = ai.missing(cost);
    const shownCost = cost !== null && !short ? price(cost) : undefined;
    const making = run?.action === 'forms' && run.subject === key;
    const lacking = ai.offered && !run ? formsPrice(state, blocks, key) : null;
    const lackingShort = ai.missing(lacking);
    const failed = lacking === null ? null : failure('forms', key);
    return (
      <PanelCard
        tone={key}
        title={title}
        count={counts[key]}
        shown={shown.has(key)}
        onShow={() => onShow(key)}
        onNext={() => nextMatch(key, asItIs(key))}
      >
        {current(key)}
        {isFound(key) && (
          <ReplaceRow
            label={label}
            cost={shownCost}
            note={
              short
                ? `${t('landingEditorNoCases')} · ${t('studioShort', { count: short })}`
                : undefined
            }
            onChange={value => setNames(all => ({ ...all, [key]: value }))}
            onReplace={(value, clear) =>
              onReplaceAll(
                { kind: 'entity', language, key, value },
                (leaveOut, count) => {
                  // Without a price on the button nothing is paid for.
                  const plain = shownCost === undefined;
                  ai.rename(key, value, { typedIn: language, plain, leaveOut });
                  showReplaced(key, value, count);
                  clear();
                },
                { cost: shownCost }
              )
            }
          />
        )}
        {outcome(key, () => asItIs(key))}
        {making && <Working text={t('landingEditorMakingForms')} onStop={ai.halt} />}
        {failed && <Failed text={failed} />}
        {lacking !== null && (
          <Button
            size="sm"
            variant="soft"
            className="landing-editor-step"
            disabled={lackingShort > 0}
            title={lackingShort ? t('studioShort', { count: lackingShort }) : undefined}
            onClick={() => ai.addForms(key)}
          >
            {`${t(failed ? 'landingEditorAgain' : 'landingEditorAddForms')} · ${price(lacking)}`}
          </Button>
        )}
      </PanelCard>
    );
  };

  const analysis = !ai.offered || isAnalyzed(state) ? null : analyzePrice(blocks);
  const analysisShort = ai.missing(analysis);
  const old = useMemo(
    () => landingPicturesToReplace(state, view.media, language),
    [state, view.media, language]
  );
  const pages = view.pages.length;
  const allPages = pages > 1 && (
    <small className="landing-editor-note">{t('landingEditorAllPages', { count: pages })}</small>
  );
  // Fields a form sends as they are: never rewritten, so said, not left to be found out.
  const kept = hiddenWithOldWords(state.entities, view.hidden ?? []);
  const fields = kept
    .slice(0, 5)
    .map(({ name, value, page }) => `${name || '?'}=${value} (${page})`)
    .join(', ');
  const looking = run?.action === 'pictures';
  // Before anything was replaced or translated, no picture can have fallen behind.
  const reworked = landingReworked(state, language);
  const look = ai.offered && reworked ? ai.picturesPrice : null;
  const allFit = reworked && !old.length && Object.keys(state.pictures).length > 0;
  const lookShort = ai.missing(look);

  return (
    <aside className="landing-editor-side" aria-label={t('landingEditorReplacements')}>
      {isAnalyzed(state) ? (
        <>
          {nameCard('person', t('landingEditorPerson'), t('landingEditorNewPerson'))}
          {nameCard('product', t('landingEditorProduct'), t('landingEditorNewProduct'))}
          <PanelCard
            tone="price"
            title={t('landingEditorPrice')}
            count={counts.price + counts.oldPrice}
            shown={shown.has('price')}
            onShow={() => onShow('price')}
            onNext={() => nextMatch('price', [...asItIs('price'), ...asItIs('oldPrice')])}
          >
            {current('price')}
            {isFound('price') && (
              <ReplaceRow
                label={t('landingEditorNewPrice')}
                onReplace={(value, clear) => replacePrice('price', value, clear)}
              />
            )}
            {isFound('oldPrice') && (
              <>
                <p className="landing-editor-current">
                  <s>{state.entities.oldPrice.value}</s>
                </p>
                <ReplaceRow
                  label={t('landingEditorOldPrice')}
                  onReplace={(value, clear) => replacePrice('oldPrice', value, clear)}
                />
              </>
            )}
            {outcome('price', () => asItIs('price'))}
            {outcome('oldPrice', () => asItIs('oldPrice'), 'price')}
          </PanelCard>
        </>
      ) : (
        analysis !== null && (
          <Card role="panel" className="landing-editor-card">
            {run?.action === 'analyze' ? (
              <Working text={t('landingEditorAnalyzing')} onStop={ai.halt} />
            ) : (
              <>
                {failure('analyze') && <Failed text={failure('analyze')!} />}
                <Button block disabled={run !== null || analysisShort > 0} onClick={ai.analyze}>
                  {`${t(failure('analyze') ? 'landingEditorAgain' : 'landingEditorAnalyze')} · ${price(analysis)}`}
                </Button>
              </>
            )}
            {allPages}
            {analysisShort > 0 && (
              <small className="landing-editor-note">
                {t('studioShort', { count: analysisShort })}
              </small>
            )}
          </Card>
        )
      )}
      {kept.length > 0 && (
        <small className="landing-editor-note" role="status">
          {t('landingEditorHiddenFields', {
            fields: kept.length > 5 ? `${fields} (+${kept.length - 5})` : fields
          })}
        </small>
      )}
      {(look !== null || looking || allFit || old.length > 0) && (
        <Card
          as="section"
          role="panel"
          className="landing-editor-card"
          title={t('landingEditorOldPictures')}
          {...(old.length
            ? { aside: <span className="landing-editor-count">{old.length}</span> }
            : {})}
        >
          {old.length > 0 && (
            <PictureList
              project={view.id}
              list={old}
              busy={busyMedia}
              onPlace={onPlace}
              onDownload={onDownload}
              onReplace={onReplacePicture}
            />
          )}
          {allFit && look === null && !looking && (
            <small className="landing-editor-note" role="status">
              {t('landingEditorPicturesFit')}
            </small>
          )}
          {looking && (
            <Working
              text={t('landingEditorLooking', { done: run.done, total: run.total })}
              onStop={ai.halt}
            />
          )}
          {look !== null && !looking && (
            <>
              {failure('pictures') && <Failed text={failure('pictures')!} />}
              <Button
                block
                variant="outline"
                color="neutral"
                disabled={run !== null || lookShort > 0}
                onClick={ai.lookAtPictures}
              >
                {`${t(failure('pictures') ? 'landingEditorAgain' : 'landingEditorCheckPictures')} · ${price(look)}`}
              </Button>
            </>
          )}
          {(look !== null || looking) && allPages}
          {lookShort > 0 && (
            <small className="landing-editor-note">{t('studioShort', { count: lookShort })}</small>
          )}
        </Card>
      )}
      <PanelCard
        tone="own"
        title={t('landingEditorOwn')}
        count={found}
        shown={shown.has('own')}
        onShow={() => onShow('own')}
        onNext={() => nextMatch('own', [{ kind: 'own', language, query, by: query }])}
      >
        <Input
          type="search"
          value={query}
          placeholder={t('landingEditorFind')}
          aria-label={t('landingEditorFind')}
          maxLength={200}
          onChange={event => onQuery(event.target.value)}
        />
        <ReplaceRow
          label={t('landingEditorReplaceWith')}
          disabled={!found}
          onReplace={(value, clear) => {
            const wanted: LandingReplace = { kind: 'own', language, query, by: value };
            onReplaceAll(wanted, (leaveOut, count) => {
              change(before => replaceEverywhere(before, view, wanted, leaveOut));
              showReplaced('own', value, count);
              clear();
              // What was put in is what is looked at now.
              onQuery(value);
            });
          }}
        />
        {outcome('own', () => [{ kind: 'own', language, query, by: query }])}
      </PanelCard>
    </aside>
  );
}
