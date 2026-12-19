/**
 * Auto inserts, a tool of the Studio (studio/tools.ts): one video with a voice, clips from the
 * space's folders laid over it, a few differently cut variations, made into finished videos by
 * the Soty app. This is its door: it opens the project and hands it to the editor.
 */

import { useMemo, useRef } from 'react';
import { ArrowLeft } from 'lucide-react';
import { ICON_SIZE, ICON_STROKE } from '../components/icons';
import { Button, EmptyState, IconButton } from '../components/ui/index';
import { useI18n } from '../i18n';
import { MontageFrame } from '../studio/montage/MontageFrame';
import { useProject } from '../studio/project/useProject';
import type { StudioToolProps } from '../studio/tools';
import { privateCacheActor } from '../team/private-cache-scope';
import { InsertsEditor } from './InsertsEditor';
import { insertsBlueprint } from './project';

export default function InsertsPage({
  teamId,
  projectId,
  shown,
  store,
  media,
  open,
  close
}: StudioToolProps) {
  const { t } = useI18n();
  const scope = JSON.stringify([privateCacheActor(), teamId]);
  const blueprint = useMemo(() => insertsBlueprint(scope), [scope]);
  const model = useProject(store, projectId, blueprint);
  const place = useRef(0);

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
        open={open}
        close={close}
      />
    );

  // The moment a project takes to open is the editor without its contents, not another screen.
  return (
    <MontageFrame
      label={t('insertsPageTitle')}
      shown={shown}
      bar={
        <header className="montage-bar">
          <div className="montage-bar-side">
            <IconButton label={t('montageBack')} onClick={close}>
              <ArrowLeft size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
            </IconButton>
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
