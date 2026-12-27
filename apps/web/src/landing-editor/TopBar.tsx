import { useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  Download,
  ImagePlus,
  Languages,
  Monitor,
  MoreHorizontal,
  Plus,
  Redo2,
  RotateCcw,
  Smartphone,
  Square,
  SquareDashed,
  Tablet,
  Undo2
} from 'lucide-react';
import {
  isLandingLanguage,
  landingLanguagesFull,
  LANDING_MAX_LANGUAGES,
  sameTranslationLanguage,
  sourceLanguage,
  TRANSLATION_TARGET_LANGUAGES
} from '@video-compressor/shared';
import { ICON_SIZE, ICON_STROKE } from '../components/icons';
import {
  Button,
  DropdownMenu,
  IconButton,
  SegmentedControl,
  Spinner,
  type MenuEntry
} from '../components/ui/index';
import { isAnalyzed, landingLanguages, useWords } from './language';
import { fadeAway, type Device } from './Preview';
import { analyzePrice, translatePrice, type LandingAi } from './useLandingAi';
import { useNarrow } from './useNarrow';
import type { ProjectHandle } from './useProject';

const ICON = { size: ICON_SIZE, strokeWidth: ICON_STROKE, 'aria-hidden': true } as const;

export function TopBar({
  project,
  ai,
  language,
  onLanguage,
  device,
  onDevice,
  outline,
  onOutline,
  onAdd,
  canUndo,
  onUndo,
  onRedo,
  onResetAll,
  exporting,
  onExport,
  onLeave
}: {
  project: ProjectHandle;
  ai: LandingAi;
  language: string;
  onLanguage: (language: string) => void;
  device: Device;
  onDevice: (device: Device) => void;
  outline: boolean;
  onOutline: () => void;
  /** A new empty place for a picture or a video. */
  onAdd: () => void;
  /** There is a step to take back, or work to stop. */
  canUndo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  /** null when nothing was changed. */
  onResetAll: (() => void) | null;
  /** Per cent of the export under way; null when there is none. */
  exporting: number | null;
  onExport: () => void;
  onLeave: () => void;
}) {
  const { t, languageName, price } = useWords();
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLSpanElement>(null);
  const [more, setMore] = useState(false);
  const moreAnchor = useRef<HTMLSpanElement>(null);
  const narrow = useNarrow();
  const { state, view } = project;
  const { blocks } = view;
  const analyzed = isAnalyzed(state);
  const from = sourceLanguage(state);
  const languages = landingLanguages(state);
  const left = useMemo(
    () => (language === from ? null : translatePrice(state, blocks, language)),
    [state, blocks, language, from]
  );
  const { run } = ai;
  // Another tab owns the landing now: nothing done here would be written, and AI costs cells.
  const frozen = project.status === 'conflict';
  const offered = ai.offered && !frozen;
  const canRedo = project.canRedo && !frozen;
  const reset = frozen ? null : onResetAll;
  const rest = offered && !run ? left : null;
  const short = ai.missing(rest);
  const restNote = short > 0 ? t('studioShort', { count: short }) : undefined;
  const devices = [
    { value: 'desktop', name: t('landingEditorDesktop'), Icon: Monitor },
    { value: 'tablet', name: t('landingEditorTablet'), Icon: Tablet },
    { value: 'phone', name: t('landingEditorPhone'), Icon: Smartphone }
  ] as const;
  const stoppable = run?.action === 'translate';
  const stopLabel = t(run?.stopping ? 'studioStopping' : 'landingEditorStop');
  const exportLabel =
    exporting === null ? t('landingEditorExport') : `${t('landingEditorExport')} · ${exporting} %`;
  /** What a narrow bar has no room for. */
  const folded = (): MenuEntry[] => [
    ...(rest === null
      ? []
      : ([
          {
            id: 'rest',
            label: t('landingEditorTranslateRest'),
            trailing: price(rest),
            disabled: short > 0,
            ...(restNote ? { note: restNote } : {}),
            onSelect: () => ai.translate(language)
          },
          'separator'
        ] satisfies MenuEntry[])),
    { id: 'add', label: t('landingEditorAdd'), disabled: frozen, onSelect: onAdd },
    {
      id: 'outline',
      label: t('landingEditorOutline'),
      checked: outline,
      toggle: true,
      onSelect: onOutline
    },
    'separator',
    ...devices.map(({ value, name }) => ({
      id: value,
      label: name,
      checked: device === value,
      onSelect: () => onDevice(value)
    })),
    'separator',
    { id: 'redo', label: t('landingEditorRedo'), disabled: !canRedo, onSelect: onRedo },
    {
      id: 'reset',
      label: t('landingEditorResetAll'),
      disabled: !reset,
      onSelect: () => reset?.()
    }
  ];

  const items = (): MenuEntry[] => {
    const entry = (id: string, label: string, cost: number | null, select: () => void) => {
      const short = ai.missing(cost);
      return {
        id,
        label,
        trailing: cost === null ? undefined : price(cost),
        disabled: cost === null || short > 0,
        ...(short > 0 ? { note: t('studioShort', { count: short }) } : {}),
        onSelect: select
      };
    };
    const first: MenuEntry[] = analyzed
      ? []
      : [
          entry('analyze', t('landingEditorAnalyze'), analyzePrice(blocks), ai.analyze),
          'separator'
        ];
    // A language not begun yet costs the same whichever it is.
    let whole: number | null | undefined;
    const targets = TRANSLATION_TARGET_LANGUAGES.filter(
      to => isLandingLanguage(to) && !sameTranslationLanguage(from, to)
    )
      .map(to => ({ to, name: languageName(to) }))
      .sort((a, b) => a.name.localeCompare(b.name));
    const pages = view.pages.length;
    const notes = [
      ...(pages > 1 ? [t('landingEditorAllPages', { count: pages })] : []),
      ...(landingLanguagesFull(state)
        ? [t('landingEditorMostLanguages', { count: LANDING_MAX_LANGUAGES })]
        : [])
    ];
    return [
      ...(notes.length ? [{ heading: notes.join(' · ') }] : []),
      ...first,
      ...targets.flatMap(({ to, name }): MenuEntry[] => {
        if (!analyzed) return [{ id: to, label: name, disabled: true, onSelect: () => {} }];
        const cost = languages.includes(to)
          ? translatePrice(state, blocks, to)
          : (whole ??= translatePrice(state, blocks, to));
        return cost === null && languages.includes(to)
          ? []
          : [entry(to, name, cost, () => ai.translate(to))];
      })
    ];
  };

  return (
    <header className="landing-editor-bar">
      <IconButton label={t('landingEditorLeave')} onClick={onLeave}>
        <ArrowLeft {...ICON} />
      </IconButton>
      <strong className="landing-editor-name" title={view.name}>
        {view.name}
      </strong>
      <SegmentedControl
        size="sm"
        className="landing-editor-languages"
        label={t('landingEditorLanguage')}
        value={language}
        options={languages.map(code => ({ value: code, label: languageName(code) }))}
        onChange={onLanguage}
      />
      {offered && (
        <>
          <span ref={anchor}>
            {narrow ? (
              <IconButton
                label={t('landingEditorTranslate')}
                aria-haspopup="menu"
                aria-expanded={open}
                disabled={run !== null}
                onClick={() => setOpen(before => !before)}
              >
                {run?.action === 'translate' ? <Spinner size="sm" /> : <Languages {...ICON} />}
              </IconButton>
            ) : (
              <Button
                size="sm"
                variant="outline"
                color="neutral"
                aria-haspopup="menu"
                aria-expanded={open}
                disabled={run !== null}
                leading={run?.action === 'translate' ? <Spinner size="sm" /> : <Plus {...ICON} />}
                onClick={() => setOpen(before => !before)}
              >
                {run?.action === 'translate' && run.subject
                  ? t('landingEditorTranslating', {
                      language: languageName(run.subject),
                      done: run.done,
                      total: run.total
                    })
                  : t('landingEditorTranslate')}
              </Button>
            )}
          </span>
          <DropdownMenu
            open={open}
            onClose={() => setOpen(false)}
            anchor={anchor}
            label={t('landingEditorTranslate')}
            minWidth={260}
            maxHeight={420}
            items={open ? items() : []}
          />
          {/* The parts already asked are paid for and still come; no further one is asked. */}
          {stoppable && (
            <span className="landing-editor-rest" ref={fadeAway}>
              {narrow ? (
                <IconButton label={stopLabel} disabled={run?.stopping} onClick={ai.halt}>
                  <Square {...ICON} />
                </IconButton>
              ) : (
                <Button
                  size="sm"
                  variant="ghost"
                  color="neutral"
                  leading={<Square {...ICON} />}
                  disabled={run?.stopping}
                  onClick={ai.halt}
                >
                  {stopLabel}
                </Button>
              )}
            </span>
          )}
        </>
      )}
      {/* After the menu, so its coming and going moves nothing. */}
      {rest !== null && !narrow && (
        <span className="landing-editor-rest" ref={fadeAway}>
          <Button
            size="sm"
            variant="soft"
            leading={<Languages {...ICON} />}
            disabled={short > 0}
            title={restNote}
            onClick={() => ai.translate(language)}
          >
            {`${t('landingEditorTranslateRest')} · ${price(rest)}`}
          </Button>
        </span>
      )}
      <span className="landing-editor-spacer" />
      {!narrow && (
        <>
          <Button
            size="sm"
            variant="outline"
            color="neutral"
            leading={<ImagePlus {...ICON} />}
            disabled={frozen}
            onClick={onAdd}
          >
            {t('landingEditorAdd')}
          </Button>
          <Button
            size="sm"
            variant={outline ? 'soft' : 'outline'}
            color="neutral"
            aria-pressed={outline}
            leading={<SquareDashed {...ICON} />}
            onClick={onOutline}
          >
            {t('landingEditorOutline')}
          </Button>
          <SegmentedControl
            size="sm"
            label={t('landingEditorDevice')}
            value={device}
            onChange={onDevice}
            options={devices.map(({ value, name, Icon }) => ({
              value,
              title: name,
              label: <Icon {...ICON} aria-label={name} aria-hidden={false} />
            }))}
          />
        </>
      )}
      <IconButton label={t('landingEditorUndo')} disabled={!canUndo || frozen} onClick={onUndo}>
        <Undo2 {...ICON} />
      </IconButton>
      {narrow ? (
        <>
          <span ref={moreAnchor}>
            <IconButton
              label={t('landingEditorMore')}
              aria-haspopup="menu"
              aria-expanded={more}
              onClick={() => setMore(before => !before)}
            >
              <MoreHorizontal {...ICON} />
            </IconButton>
          </span>
          <DropdownMenu
            open={more}
            onClose={() => setMore(false)}
            anchor={moreAnchor}
            label={t('landingEditorMore')}
            minWidth={220}
            items={more ? folded() : []}
          />
          <IconButton label={exportLabel} onClick={onExport}>
            <Download {...ICON} />
          </IconButton>
        </>
      ) : (
        <>
          <IconButton label={t('landingEditorRedo')} disabled={!canRedo} onClick={onRedo}>
            <Redo2 {...ICON} />
          </IconButton>
          <IconButton
            label={t('landingEditorResetAll')}
            disabled={!reset}
            onClick={() => reset?.()}
          >
            <RotateCcw {...ICON} />
          </IconButton>
          <Button size="sm" leading={<Download {...ICON} />} onClick={onExport}>
            {exportLabel}
          </Button>
        </>
      )}
    </header>
  );
}
