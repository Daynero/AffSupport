import { useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { ArrowDown, Eye, EyeOff } from 'lucide-react';
import {
  blockLanguage,
  countEntities,
  countOwn,
  findMatches,
  hiddenWithOldWords,
  replaceEverywhere,
  type LandingEntityKey,
  type LandingHighlight,
  type LandingReplace
} from '@video-compressor/shared';
import { ICON_SIZE, ICON_STROKE } from '../components/icons';
import { Button, Card, IconButton, Input } from '../components/ui/index';
import { isAnalyzed, useWords } from './language';
import { hasDrawnWords } from './pictures';
import { analyzePrice, namePrice, type LandingAi, type NameKey } from './useLandingAi';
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

/** One line: what to put in, and the button that puts it everywhere. */
function ReplaceRow({
  label,
  busy,
  disabled,
  note,
  cost,
  onChange,
  onReplace
}: {
  label: string;
  busy?: boolean;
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
    if (typed && !busy && !disabled) onReplace(typed, () => put(''));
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
      <Button
        type="submit"
        variant="outline"
        color="neutral"
        loading={busy}
        disabled={!typed || disabled}
      >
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
  onReplaceAll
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
  /** Shows every place of the change first, when there are several. */
  onReplaceAll: (change: LandingReplace, apply: (leaveOut: ReadonlySet<string>) => void) => void;
}) {
  const { t, price } = useWords();
  const { state, change, view } = project;
  const { blocks } = view;
  const [names, setNames] = useState<Record<NameKey, string>>({ person: '', product: '' });
  const counts = useMemo(() => countEntities(state, blocks, language), [state, blocks, language]);
  const found = useMemo(
    () => (query.trim() ? countOwn(state, blocks, language, query) : null),
    [state, blocks, language, query]
  );
  /** A name whose cases could not be made: it still goes in as it is typed. */
  const [refused, setRefused] = useState<{
    key: NameKey;
    value: string;
    clear: () => void;
  } | null>(null);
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
    onReplaceAll(wanted, leaveOut => {
      change(before => replaceEverywhere(before, view, wanted, leaveOut));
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

  const nameCard = (key: NameKey, title: string, label: string) => {
    const cost = ai.offered && names[key] ? namePrice(state, key, names[key]) : null;
    const short = ai.missing(cost);
    const put = (value: string, plain: boolean, clear: () => void) =>
      onReplaceAll({ kind: 'entity', language, key, value }, leaveOut =>
        ai.rename(key, value, plain, clear, leaveOut, () => setRefused({ key, value, clear }))
      );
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
            busy={run?.action === 'forms' && run.subject === key}
            disabled={run !== null}
            cost={cost !== null && !short ? price(cost) : undefined}
            note={
              short
                ? `${t('landingEditorNoCases')} · ${t('studioShort', { count: short })}`
                : undefined
            }
            onChange={value => setNames(all => ({ ...all, [key]: value }))}
            onReplace={(value, clear) => put(value, short > 0, clear)}
          />
        )}
        {refused?.key === key && refused.value === names[key] && (
          <Button
            size="sm"
            variant="ghost"
            color="neutral"
            disabled={run !== null}
            onClick={() => put(refused.value, true, refused.clear)}
          >
            {t('landingEditorReplacePlain')}
          </Button>
        )}
      </PanelCard>
    );
  };

  const analysis = !ai.offered || isAnalyzed(state) ? null : analyzePrice(blocks);
  const analysisShort = ai.missing(analysis);
  const drawn = useMemo(
    () => view.media.filter(item => hasDrawnWords(state, item.id)),
    [view.media, state]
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
  const look = ai.offered ? ai.picturesPrice : null;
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
          </PanelCard>
        </>
      ) : (
        analysis !== null && (
          <Card role="panel" className="landing-editor-card">
            <Button
              block
              loading={run?.action === 'analyze'}
              disabled={run !== null || analysisShort > 0}
              onClick={ai.analyze}
            >
              {`${t('landingEditorAnalyze')} · ${price(analysis)}`}
            </Button>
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
      {(look !== null || looking || drawn.length > 0) && (
        <Card
          as="section"
          role="panel"
          className="landing-editor-card"
          {...(drawn.length
            ? {
                title: t('landingEditorDrawnWordsTitle'),
                aside: (
                  <>
                    <span className="landing-editor-count">{drawn.length}</span>
                    <IconButton
                      size="sm"
                      label={t('landingEditorNextPicture')}
                      onClick={() => step('pictures', drawn)}
                    >
                      <ArrowDown {...EYE} />
                    </IconButton>
                  </>
                )
              }
            : {})}
        >
          {(look !== null || looking) && (
            <Button
              block
              variant="outline"
              color="neutral"
              loading={looking}
              disabled={run !== null || lookShort > 0}
              onClick={ai.lookAtPictures}
            >
              {`${t('landingEditorFindDrawnWords')} · ${
                looking ? `${run.done}/${run.total}` : price(look ?? 0)
              }`}
            </Button>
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
            onReplaceAll(wanted, leaveOut => {
              change(before => replaceEverywhere(before, view, wanted, leaveOut));
              clear();
              onQuery('');
            });
          }}
        />
      </PanelCard>
    </aside>
  );
}
