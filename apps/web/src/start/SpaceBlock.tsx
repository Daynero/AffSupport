import { Film, Folder, Pen, Rocket, Table } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useI18n } from '../i18n';
import { internalLink } from '../lib/navigation';
import { loginUrl } from '../lib/redirects';
import { livePart } from './Arrive';
import { homeWords } from './home-words';
import type { SpaceSceneId } from './SpaceScenes';
import { SwapTabs } from './SwapTabs';

const SpaceScenes = livePart<{ id: SpaceSceneId }>(() => import('./SpaceScenes'));
const SPACES = loginUrl('/team');

/** What a space gives: five live scenes, fetched only once the block is on screen. */
export function SpaceBlock() {
  const words = homeWords[useI18n().language];
  const block = useRef<HTMLElement>(null);
  const [scene, setScene] = useState<SpaceSceneId>('studio');
  const [near, setNear] = useState(false);

  useEffect(() => {
    if (!block.current || typeof IntersectionObserver === 'undefined') return setNear(true);
    const watcher = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting)) return;
      setNear(true);
      watcher.disconnect();
    });
    watcher.observe(block.current);
    return () => watcher.disconnect();
  }, []);

  return (
    <section
      ref={block}
      className="home-space"
      id="space"
      tabIndex={-1}
      aria-labelledby="public-space-title"
      style={{ background: '#21183b' }}
    >
      <div className="home-space-head">
        <div>
          <h2 id="public-space-title">{words.spaceTitle}</h2>
          <p>{words.spaceText}</p>
        </div>
        <a className="home-more" href={SPACES} onClick={event => internalLink(event, SPACES)}>
          {words.spaceMore}
        </a>
      </div>
      <div className="home-space-stage">
        <SwapTabs<SpaceSceneId>
          label={words.spaceTabs}
          value={scene}
          onPick={setScene}
          tabs={[
            { id: 'studio', label: words.studio, Icon: Film },
            { id: 'landing', label: words.landings, Icon: Pen },
            { id: 'launches', label: words.launches, Icon: Rocket },
            { id: 'catalogs', label: words.catalogs, Icon: Table },
            { id: 'files', label: words.files, Icon: Folder }
          ]}
        >
          {near && <SpaceScenes id={scene} />}
        </SwapTabs>
      </div>
    </section>
  );
}
