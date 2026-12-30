/**
 * One shared picture or video of the team or the space, seen whole: the neighbours a key away, and
 * the one thing a person may do with it, which is to take it or not (102).
 */

import { useEffect } from 'react';
import { ChevronLeft, ChevronRight, X } from 'lucide-react';
import type { RestitchPoolFile } from '../../../api/team-restitch-pools';
import { ICON_STROKE } from '../../../components/icons';
import { FadeImage, IconButton, Modal, Switch } from '../../../components/ui/index';
import { useI18n } from '../../../i18n';
import { VideoStage } from '../../preview/VideoStage';

export function RestitchFileViewer({
  files,
  at,
  tile,
  url,
  onAt,
  onSwitch,
  onClose
}: {
  files: readonly RestitchPoolFile[];
  /** The id of the one on show. */
  at: string;
  tile: (file: RestitchPoolFile) => string | null;
  url: (file: RestitchPoolFile) => string | null;
  onAt: (id: string) => void;
  onSwitch: (file: RestitchPoolFile, off: boolean) => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const index = files.findIndex(file => file.id === at);
  const file = files[index];
  const before = files[index - 1];
  const after = files[index + 1];
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      // The arrows of a player are its own.
      if (event.target instanceof HTMLVideoElement) return;
      const next = event.key === 'ArrowLeft' ? before : event.key === 'ArrowRight' ? after : null;
      if (next) onAt(next.id);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [before, after, onAt]);
  if (!file) return null;
  const src = url(file);
  const small = tile(file);
  return (
    <Modal
      open
      nested
      size="lg"
      className="restitch-viewer"
      title={file.name}
      onClose={onClose}
      headerAction={
        <IconButton label={t('teamClose')} title="" size="sm" onClick={onClose}>
          <X strokeWidth={ICON_STROKE} aria-hidden="true" />
        </IconButton>
      }
      footer={
        <div className="restitch-viewer-foot">
          <IconButton
            variant="soft"
            title=""
            label={t('restitchFilePrevious')}
            disabled={!before}
            onClick={() => before && onAt(before.id)}
          >
            <ChevronLeft strokeWidth={ICON_STROKE} aria-hidden="true" />
          </IconButton>
          <Switch
            className="feature-switch"
            checked={!file.off}
            onChange={on => onSwitch(file, !on)}
            label={t('restitchFileTake')}
          />
          <IconButton
            variant="soft"
            title=""
            label={t('restitchFileNext')}
            disabled={!after}
            onClick={() => after && onAt(after.id)}
          >
            <ChevronRight strokeWidth={ICON_STROKE} aria-hidden="true" />
          </IconButton>
        </div>
      }
    >
      <div className="restitch-viewer-stage" data-off={file.off || undefined}>
        {file.kind === 'video' ? (
          <VideoStage
            key={file.id}
            src={src}
            poster={
              small
                ? {
                    src: small,
                    aspect: file.width && file.height ? file.width / file.height : 16 / 9
                  }
                : null
            }
            waiting={!src}
            onReady={() => undefined}
            onFailed={() => undefined}
          />
        ) : (
          (src ?? small) && (
            <FadeImage key={file.id} src={(src ?? small) as string} alt={file.name} />
          )
        )}
      </div>
    </Modal>
  );
}
