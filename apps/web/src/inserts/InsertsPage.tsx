/**
 * Auto inserts, a tool of the Studio (studio/tools.ts): one video with a voice, clips from the
 * space's folders laid over it, a few differently cut variations, made into finished videos by
 * the Soty app. This is its door: it opens the project and hands it to the editor.
 */

import { useEffect, useMemo, useRef } from 'react';
import { ArrowLeft } from 'lucide-react';
import { ICON_SIZE, ICON_STROKE } from '../components/icons';
import { Button, EmptyState } from '../components/ui/index';
import { useI18n } from '../i18n';
import { MontageFrame } from '../studio/montage/MontageFrame';
import { useProject } from '../studio/project/useProject';
import type { StudioToolProps } from '../studio/tools';
import { privateCacheActor } from '../team/private-cache-scope';
import { InsertsEditor } from './InsertsEditor';
import { insertsBlueprint, REINSERT_TOOL, type InsertsMode } from './project';

/** `mode`: the same project and editor for the two tools; `reinsert` replaces a video's inserts. */
export default function InsertsPage({
  teamId,
  projectId,
  shown,
  store,
  media,
  open,
  close,
  gone,
  mode = 'inserts'
}: StudioToolProps & { mode?: InsertsMode }) {
  const { t } = useI18n();
  const scope = JSON.stringify([privateCacheActor(), teamId]);
  const blueprint = useMemo(() => insertsBlueprint(scope, mode), [scope, mode]);
  const model = useProject(store, projectId, blueprint);
  const place = useRef(0);
  const missing = model.state === 'missing';
  // Once: the studio takes the person to the home and says the montage is not there.
  const left = useRef(false);
  useEffect(() => {
    if (!missing || left.current) return;
    left.current = true;
    gone();
  }, [missing, gone]);

  if (model.state === 'ready' && model.project)
    return (
      <InsertsEditor
        // Read again from the store (it was changed in another tab or on another computer):
        // another editor, from what the project is now.
        key={`${projectId}/${model.epoch}`}
        teamId={teamId}
        scope={scope}
        project={model.project}
        model={model}
        store={store}
        media={media}
        shown={shown}
        place={place}
        mode={mode}
        open={open}
        close={close}
      />
    );

  // The moment a project takes to open is the editor without its contents, not another screen.
  return (
    <MontageFrame
      label={t(mode === REINSERT_TOOL ? 'reinsertPageTitle' : 'insertsPageTitle')}
      shown={shown}
      bar={
        <header className="montage-bar">
          <div className="montage-bar-side">
            <Button
              size="sm"
              variant="ghost"
              color="neutral"
              className="montage-bar-back"
              aria-label={t('montageBack')}
              leading={<ArrowLeft size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />}
              onClick={close}
            >
              {t('studioShelfProjects')}
            </Button>
          </div>
        </header>
      }
      panel={null}
      stage={
        (model.state === 'unreadable' || model.state === 'unreachable') && (
          <div className="montage-canvas">
            {model.state === 'unreadable' ? (
              <EmptyState
                title={t('studioUnreadable')}
                action={
                  <Button color="primary" onClick={() => window.location.reload()}>
                    {t('reloadPage')}
                  </Button>
                }
              />
            ) : (
              <EmptyState
                title={t('studioUnreachable')}
                action={
                  <Button color="primary" onClick={model.retry}>
                    {t('retry')}
                  </Button>
                }
              />
            )}
          </div>
        )
      }
      inspector={null}
      timeline={<section className="montage-timeline" />}
    />
  );
}
