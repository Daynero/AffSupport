import { useEffect, useMemo, useRef, useState } from 'react';
import type { TeamPreviewResult } from '@video-compressor/shared';
import { teamApi } from '../../api/team';
import { Button } from '../../components/ui/index';
import { useI18n } from '../../i18n';
import { startPreviewAttempt } from '../preview/previewAnalytics';
import { previewPoster } from '../preview/previewPoster';
import { useFreshAddress } from '../preview/useFreshAddress';
import { VideoStage } from '../preview/VideoStage';

type Media = Extract<TeamPreviewResult, { kind: 'media' }>;

/**
 * A video played in its card, in the place of its picture: the viewer's own frame and stream, with
 * the viewer's one quiet repeat when the stream refuses. What cannot be played here is the
 * viewer's to explain (`onRefused`).
 */
export function PaneVideo({
  teamId,
  materialId,
  onRefused
}: {
  teamId: string;
  materialId: string;
  onRefused?: () => void;
}) {
  const { t } = useI18n();
  const [media, setMedia] = useState<Media | null>(null);
  const [ready, setReady] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const repeated = useRef(false);
  const refused = useRef(onRefused);
  refused.current = onRefused;
  const poster = useMemo(() => previewPoster(materialId), [materialId]);

  useEffect(() => {
    let active = true;
    const opening = startPreviewAttempt('video');
    teamApi
      .previewMaterial(teamId, materialId, 'media', { fresh: attempt > 0 })
      .then(result => {
        if (!active) return;
        opening.finish(result.kind === 'media' ? 'success' : 'unsupported');
        if (result.kind === 'media') setMedia(result);
        else if (refused.current) refused.current();
        else setFailed(true);
      })
      .catch((error: unknown) => {
        if (!active) return;
        opening.finish('failure', error);
        setFailed(true);
      });
    return () => {
      active = false;
      opening.finish('cancelled');
    };
  }, [attempt, materialId, teamId]);

  const again = () => {
    setFailed(false);
    setMedia(null);
    setAttempt(value => value + 1);
  };
  const renew = useFreshAddress(
    media,
    () => teamApi.previewMaterial(teamId, materialId, 'media', { fresh: true }),
    setMedia
  );
  const streamFailed = () => {
    if (repeated.current) return setFailed(true);
    repeated.current = true;
    again();
  };

  if (failed) {
    return (
      <div className="team-explorer-pane-video-failed" role="alert">
        <p>{t('teamPreviewLoadFailed')}</p>
        <Button
          size="sm"
          variant="secondary"
          onClick={() => {
            repeated.current = false;
            again();
          }}
        >
          {t('retry')}
        </Button>
      </div>
    );
  }
  return (
    <VideoStage
      src={media?.rangeUrl ?? null}
      poster={poster}
      waiting={!media || ready !== media.rangeUrl}
      onReady={() => setReady(media?.rangeUrl ?? null)}
      onWaits={() => void renew()}
      onFailed={() => void renew().then(renewed => renewed || streamFailed())}
    />
  );
}
