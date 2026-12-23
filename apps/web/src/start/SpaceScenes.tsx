import '../styles/start-scenes.lazy.css';
import { catalogsScene } from './CatalogsScene';
import { filesScene } from './FilesScene';
import { landingScene } from './LandingScene';
import { launchesScene } from './LaunchesScene';
import { LiveScene, type Scene } from './LiveScene';
import { useSceneWords } from './scene-kit';
import type { SceneWord } from './scene-words';
import { studioScene } from './StudioScene';

export type SpaceSceneId = 'studio' | 'landing' | 'launches' | 'catalogs' | 'files';

const SCENES: Record<SpaceSceneId, { scene: Scene; label: SceneWord }> = {
  studio: { scene: studioScene, label: 'studioLabel' },
  landing: { scene: landingScene, label: 'landingLabel' },
  launches: { scene: launchesScene, label: 'launchesLabel' },
  catalogs: { scene: catalogsScene, label: 'catalogsLabel' },
  files: { scene: filesScene, label: 'filesLabel' }
};

/** One live scene of the space; its code and styles load once the block comes near. */
export default function SpaceScenes({ id }: { id: SpaceSceneId }) {
  const word = useSceneWords();
  const { scene, label } = SCENES[id];
  return <LiveScene key={id} scene={scene} label={word(label)} />;
}
