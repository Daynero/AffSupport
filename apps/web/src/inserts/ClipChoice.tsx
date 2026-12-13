import { useId, useState } from 'react';
import { usableWindow, type InsertPlacement } from '@video-compressor/shared';
import { Modal } from '../components/Modal';
import { Button } from '../components/ui';
import { useI18n } from '../i18n';
import { ClipFrame } from './InsertsTimeline';
import { InsertsPreview, type InsertsPreviewProps } from './InsertsPreview';
import type { InsertsEditorSource } from './InsertsEditor';

type Props = {
  current: InsertPlacement;
  placements: readonly InsertPlacement[];
  source: InsertsEditorSource;
  preview: Omit<
    InsertsPreviewProps,
    'placements' | 'playheadMs' | 'playing' | 'onTime' | 'onEnded'
  >;
  onListen: () => void;
  close: (choice?: InsertPlacement) => void;
};

// A trial has its own clock and never writes to the edit history.
export function ClipChoice({ current, placements, source, preview, close, onListen }: Props) {
  const { t } = useI18n();
  const id = useId();
  const [key, setKey] = useState<string | null>(null);
  const [time, setTime] = useState(current.startMs);
  const [playing, setPlaying] = useState(false);
  const choices = source.clips.flatMap(clip => {
    const url = source.clipUrl(clip.key);
    if (!url || clip.key === current.clipKey || clip.hints?.avoid) return [];
    const window = usableWindow(clip);
    if (window.endMs <= window.startMs) return [];
    return [{ clip, url, window }];
  });
  const chosen = choices.find(c => c.clip.key === key) ?? choices[0];
  const next = chosen && {
    ...current,
    clipKey: chosen.clip.key,
    folder: chosen.clip.folder,
    clipOffsetMs: chosen.window.startMs,
    // A clip shorter than the slot ends the insert with the clip; it does not loop.
    endMs: Math.min(current.endMs, current.startMs + (chosen.window.endMs - chosen.window.startMs)),
    loop: false,
    reused: placements.some(item => item.clipKey === chosen.clip.key)
  };
  const stop = () => {
    setPlaying(false);
    setTime(current.startMs);
  };
  const name = (k: string) => source.clipName?.(k) ?? k;
  return (
    <Modal size="lg" labelledBy={id} onClose={() => close()} closeLabel={t('cancel')}>
      <h2 id={id}>{t('studioReplace')}</h2>
      {!next ? (
        <p>{t('studioNoClips')}</p>
      ) : (
        <>
          <div className="studio-choices">
            <div className="flex min-w-0 flex-col gap-2">
              <InsertsPreview
                {...preview}
                placements={[next]}
                playheadMs={time}
                playing={playing}
                onEnded={stop}
                onTime={value => (value >= current.endMs ? stop() : setTime(value))}
              />
              <Button
                variant="soft"
                onClick={() => {
                  if (playing) stop();
                  else {
                    onListen();
                    setPlaying(true);
                  }
                }}
              >
                {t(playing ? 'insertsPause' : 'studioListen')}
              </Button>
              <strong className="break-all">{name(next.clipKey)}</strong>
              <span>{next.folder}</span>
              {next.reused && <span>{t('insertsReused')}</span>}
            </div>
            <div className="studio-choice-list">
              {choices.map(({ clip, url, window }) => (
                <Button
                  key={clip.key}
                  block
                  variant={next.clipKey === clip.key ? 'soft' : 'ghost'}
                  aria-pressed={next.clipKey === clip.key}
                  onClick={() => {
                    stop();
                    setKey(clip.key);
                  }}
                  leading={<ClipFrame url={url} ms={window.startMs} />}
                >
                  <span className="truncate" title={name(clip.key)}>
                    {name(clip.key)}
                  </span>
                </Button>
              ))}
            </div>
          </div>
          <div className="team-dialog-actions">
            <Button variant="ghost" onClick={() => close()}>
              {t('cancel')}
            </Button>
            <Button color="primary" onClick={() => close(next)}>
              {t('studioApplyClip')}
            </Button>
          </div>
        </>
      )}
    </Modal>
  );
}
