import { useEffect, useRef, useState } from 'react';
import { ChevronRight, FileArchive, History } from 'lucide-react';
import type { LandingProjectView, LandingRecentProject } from '@video-compressor/shared';
import { DropZone, firstDroppedDirectory } from '../components/DropZone';
import { ICON_SIZE, ICON_STROKE } from '../components/icons';
import { Button, Card, ErrorState } from '../components/ui/index';
import { formatDate } from '../format';
import type { TranslationKey } from '../i18n';
import { usePageEntrance } from '../lib/navigation';
import { openArchive, openRecent, pickLanding, recentProjects } from './api';
import { editorAttempt } from './diagnostics';
import { useWords } from './language';
import { failureKey } from './messages';

/** A landing dropped or chosen, or one of the last ones opened again (097). */
export function StartScreen({
  flow,
  connected,
  onOpen
}: {
  flow: string;
  connected: boolean;
  onOpen: (view: LandingProjectView) => void;
}) {
  const { t, locale } = useWords();
  const entering = usePageEntrance();
  const [recent, setRecent] = useState<LandingRecentProject[]>([]);
  const [opening, setOpening] = useState(false);
  const [failure, setFailure] = useState<TranslationKey | null>(null);
  const live = useRef(true);
  const busy = useRef(false);

  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  useEffect(() => {
    if (!connected) return;
    recentProjects().then(
      found => live.current && setRecent(found),
      // The zone works without the list.
      () => {}
    );
  }, [connected]);

  const open = async (work: () => Promise<LandingProjectView | null>) => {
    if (busy.current) return;
    busy.current = true;
    setOpening(true);
    setFailure(null);
    const attempt = editorAttempt('open', flow);
    try {
      const view = await work();
      if (view) attempt.done(view.pages.length);
      else attempt.canceled();
      if (view && live.current) onOpen(view);
    } catch (error) {
      attempt.failed(error);
      if (live.current) setFailure(failureKey(error, 'landingEditorOpenFailed'));
    } finally {
      busy.current = false;
      if (live.current) setOpening(false);
    }
  };
  const chooseFolder = () => void open(() => pickLanding('folder'));
  const drop = (data: DataTransfer) => {
    // A browser gives no path of a dropped folder, and the project lives beside the landing.
    if (firstDroppedDirectory(data)) return chooseFolder();
    const file = Array.from(data.files).find(({ name }) => /\.zip$/iu.test(name));
    if (!file) return setFailure('landingEditorOnlyZip');
    void open(() => openArchive(file));
  };

  return (
    <div className={`workspace landing-editor-start${entering ? ' page-enter' : ''}`}>
      <section className="add-files-section" aria-label={t('landingEditorDropTitle')}>
        <DropZone
          tool="landingEditor"
          disabled={!connected || opening}
          importing={opening}
          spacious
          chooseFiles={() => void open(() => pickLanding('zip'))}
          addDroppedFiles={() => {}}
          onDropData={drop}
          title={t('landingEditorDropTitle')}
          formats={t('landingEditorDropFormats')}
          importingLabel={t('landingEditorOpening')}
          chooseLabel={t('landingEditorChooseZip')}
          secondaryAction={{
            label: t('landingEditorChooseFolder'),
            run: chooseFolder,
            disabled: !connected || opening
          }}
          t={t}
        />
      </section>
      {failure && <ErrorState message={t(failure)} />}
      {recent.length > 0 && (
        <Card
          as="section"
          titleId="landing-editor-recent"
          icon={<History size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />}
          title={t('landingEditorRecent')}
        >
          <ul className="landing-editor-recent">
            {recent.map(project => (
              <li key={project.id}>
                <Button
                  block
                  color="neutral"
                  variant="subtle"
                  size="lg"
                  disabled={!connected || opening}
                  leading={
                    <FileArchive size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
                  }
                  trailing={
                    <ChevronRight size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
                  }
                  onClick={() => void open(() => openRecent(project.id))}
                >
                  <span className="landing-editor-caption">
                    <strong>{project.name}</strong>
                    <small>{formatDate(project.openedAt, locale)}</small>
                  </span>
                </Button>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}
