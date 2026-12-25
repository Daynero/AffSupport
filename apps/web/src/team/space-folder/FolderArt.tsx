import { AudioLines, Image, MousePointer2, Play } from 'lucide-react';
import { useState, type CSSProperties, type ReactNode } from 'react';
import { SotyMark } from '../../components/SotyLogo';
import { useFolderWords } from './words';

/** What the folder is doing: resting, taking the files in, or sending one up. */
export type FolderMood = 'rest' | 'filling' | 'sending';

/**
 * A card that moves finishes its round before it rests: every round starts and ends in its own
 * place, so neither the start nor the end of the work makes it jump.
 */
function Card({
  name,
  motion,
  children
}: {
  name: 'sound' | 'picture' | 'video';
  motion: Exclude<FolderMood, 'rest'> | null;
  children: ReactNode;
}) {
  const [round, setRound] = useState(motion);
  if (motion && round !== motion) setRound(motion);
  return (
    <span
      className="sf-folder-card"
      data-card={name}
      data-motion={round ?? undefined}
      onAnimationIteration={() => setRound(motion)}
    >
      {children}
    </span>
  );
}

/** The space as a folder: three files looking out of a pocket with the Soty mark. */
export function FolderArt({ mood }: { mood: FolderMood }) {
  const filling = mood === 'filling' ? 'filling' : null;
  return (
    <span className="sf-folder" aria-hidden="true">
      <span className="sf-folder-tab" />
      <span className="sf-folder-back" />
      <Card name="sound" motion={filling}>
        <AudioLines />
      </Card>
      <Card name="picture" motion={filling}>
        <Image />
      </Card>
      <Card name="video" motion={mood === 'rest' ? null : mood}>
        <Play />
      </Card>
      <span className="sf-folder-front">
        <SotyMark size={38} />
      </span>
    </span>
  );
}

const ROWS = [62, 78, 54, 70, 46];

/**
 * Where macOS asks for its one click: a small Finder window with the button lit. Once it is
 * pressed the same window fills with files.
 */
export function EnableArt({ folder, on }: { folder: string; on: boolean }) {
  const { t } = useFolderWords();
  return (
    <div className="sf-enable" data-on={on} aria-hidden="true">
      <div className="sf-enable-side">
        <span className="sf-lights">
          <i />
          <i />
          <i />
        </span>
        <b />
        <b />
        <b className="is-soty">
          <SotyMark size={12} />
          <i />
        </b>
      </div>
      <div className="sf-enable-main">
        <div className="sf-enable-bar">
          <span>{t('teamSpaceFolderNotEnabled', { folder })}</span>
          <span className="sf-enable-button">{t('teamSpaceFolderStepEnable')}</span>
          <MousePointer2 className="sf-enable-pointer" />
        </div>
        <div className="sf-enable-rows">
          {ROWS.map((width, at) => (
            <span key={width} style={{ '--sf-at': at, '--sf-width': `${width}%` } as CSSProperties}>
              <i />
              <b />
            </span>
          ))}
        </div>
      </div>
    </div>
  );
}
