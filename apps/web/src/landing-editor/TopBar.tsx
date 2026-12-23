import { useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  Download,
  Languages,
  Monitor,
  Plus,
  Redo2,
  Smartphone,
  SquareDashed,
  Tablet,
  Undo2
} from 'lucide-react';
import {
  isLandingLanguage,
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
  Select,
  Spinner,
  type MenuEntry
} from '../components/ui/index';
import { isAnalyzed, landingLanguages, useWords } from './language';
import type { Device } from './Preview';
import { analyzePrice, translatePrice, type LandingAi } from './useLandingAi';
import type { ProjectHandle } from './useProject';

const ICON = { size: ICON_SIZE, strokeWidth: ICON_STROKE, 'aria-hidden': true } as const;

export function TopBar({
  project,
  ai,
  language,
  onLanguage,
  page,
  onPage,
  device,
  onDevice,
  outline,
  onOutline,
  exporting,
  onExport,
  onLeave
}: {
  project: ProjectHandle;
  ai: LandingAi;
  language: string;
  onLanguage: (language: string) => void;
  page: string;
  onPage: (page: string) => void;
  device: Device;
  onDevice: (device: Device) => void;
  outline: boolean;
  onOutline: () => void;
  /** Per cent of the export under way; null when there is none. */
  exporting: number | null;
  onExport: () => void;
  onLeave: () => void;
}) {
  const { t, languageName, price } = useWords();
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLSpanElement>(null);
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
    return [
      ...first,
      ...targets.flatMap(({ to, name }): MenuEntry[] => {
        if (!analyzed) return [{ id: to, label: name, disabled: true, onSelect: () => {} }];
        const cost = state.translations[to]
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
      {view.pages.length > 1 && (
        <Select
          size="sm"
          className="landing-editor-pages"
          aria-label={t('landingEditorPage')}
          value={page}
          options={view.pages.map(path => ({ value: path, label: path }))}
          onChange={onPage}
        />
      )}
      <SegmentedControl
        size="sm"
        className="landing-editor-languages"
        label={t('landingEditorLanguage')}
        value={language}
        options={languages.map(code => ({ value: code, label: languageName(code) }))}
        onChange={onLanguage}
      />
      {left !== null && !run && (
        <Button
          size="sm"
          variant="soft"
          leading={<Languages {...ICON} />}
          disabled={ai.missing(left) > 0}
          title={ai.missing(left) > 0 ? t('studioShort', { count: ai.missing(left) }) : undefined}
          onClick={() => ai.translate(language)}
        >
          {`${t('landingEditorTranslateRest')} · ${price(left)}`}
        </Button>
      )}
      <span ref={anchor}>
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
            ? `${languageName(run.subject)} · ${run.done}/${run.total}`
            : t('landingEditorTranslate')}
        </Button>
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
      <span className="landing-editor-spacer" />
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
        options={[
          {
            value: 'desktop',
            title: t('landingEditorDesktop'),
            label: <Monitor {...ICON} aria-label={t('landingEditorDesktop')} aria-hidden={false} />
          },
          {
            value: 'tablet',
            title: t('landingEditorTablet'),
            label: <Tablet {...ICON} aria-label={t('landingEditorTablet')} aria-hidden={false} />
          },
          {
            value: 'phone',
            title: t('landingEditorPhone'),
            label: <Smartphone {...ICON} aria-label={t('landingEditorPhone')} aria-hidden={false} />
          }
        ]}
      />
      <IconButton label={t('landingEditorUndo')} disabled={!project.canUndo} onClick={project.undo}>
        <Undo2 {...ICON} />
      </IconButton>
      <IconButton label={t('landingEditorRedo')} disabled={!project.canRedo} onClick={project.redo}>
        <Redo2 {...ICON} />
      </IconButton>
      <Button size="sm" leading={<Download {...ICON} />} onClick={onExport}>
        {exporting === null
          ? t('landingEditorExport')
          : `${t('landingEditorExport')} · ${exporting} %`}
      </Button>
    </header>
  );
}
