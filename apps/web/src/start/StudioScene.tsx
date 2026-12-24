import { Check, Film, Play, Upload } from 'lucide-react';
import type { Scene, SceneProps } from './LiveScene';
import { Bar, SceneButton, between, clamp, cx, ease, useSceneWords } from './scene-kit';
import { STUDIO_PICS } from './studio-pics';

type Pic = 'cup' | 'bag' | 'watch' | 'box' | 'sunset';
type Word = readonly [key: Parameters<ReturnType<typeof useSceneWords>>[0], pic: Pic | ''];
type Place = readonly [left: number, width: number];

const SPEECH: readonly Word[] = [
  ['studioW1', ''],
  ['studioCup', 'cup'],
  ['studioW2', ''],
  ['studioBag', 'bag'],
  ['studioW3', ''],
  ['studioWatch', 'watch'],
  ['studioW4', ''],
  ['studioBox', 'box'],
  ['studioW5', ''],
  ['studioSunset', 'sunset']
];
/** Where each word lies on the lane, in percent: a wide stage and a phone. */
// prettier-ignore
const WIDE: readonly Place[] = [[0, 8], [8.5, 11], [20, 5], [25.5, 12], [38, 4.5], [43, 14], [57.5, 6], [64, 14], [78.5, 3.5], [82.5, 17.5]];
// prettier-ignore
const SLIM: readonly Place[] = [[0, 2.5], [3, 16.5], [20, 2], [22.5, 16.5], [39.5, 2], [42, 19], [61.5, 2], [64, 18.5], [83, 1.5], [85, 15]];
const LIBRARY = ['box', 'lamp', 'cup', 'sunset', 'watch', 'bag'] as const;
const KEYS: readonly Pic[] = ['cup', 'bag', 'watch', 'box', 'sunset'];

/** The first clip leaves the library, the pause between clips, and one flight, in seconds. */
const FIRST = 3.1;
const STEP = 0.46;
const FLY = 0.46;
const MADE = FIRST + 4 * STEP + FLY;
const leaves = (clip: number) => FIRST + clip * STEP;
const lights = (clip: number) => 2.45 + clip * 0.09;

function Picture({ name }: { name: string }) {
  return (
    <svg
      className="st-pic"
      viewBox="0 0 100 100"
      preserveAspectRatio="xMidYMid slice"
      aria-hidden="true"
    >
      <use href={`#st-p-${name}`} />
    </svg>
  );
}

const pictures = (name: string, count: number) =>
  Array.from({ length: count }, (_, index) => <Picture key={index} name={name} />);

function View({ t, phone, act }: SceneProps) {
  const w = useSceneWords();
  const places = phone ? SLIM : WIDE;
  const scan = between(t, 1.1, 2.5);
  const head = 0.9 * between(t, 5.8, 8.35);
  const playing = t >= 5.8;
  const ready = t >= 9.4;
  const made = t >= MADE;
  let at = 0;
  places.forEach(([left], index) => {
    if (head * 100 >= left) at = index;
  });
  const [saidKey, shown] = playing ? SPEECH[at] : (['studioW1', ''] as Word);
  const stage =
    t >= 0.95 && t < 2.6
      ? w('montageListening')
      : t >= 2.6 && t < MADE
        ? w('montageComposing')
        : '';
  const talk = (playing && t < 8.35) || t < 0.9;
  return (
    <>
      <div className="sc-row st-top">
        <span className="sc-dim st-back">← {!phone && w('studioBack')}</span>
        {!(phone && ready) && <b>{w('studioName')}</b>}
        <span className={cx('sc-badge is-ok st-done sc-in', !ready && 'is-off')}>
          <Check />
          {w('montageExported')}
        </span>
        <span className="sc-grow" />
        <SceneButton
          className={cx('st-go', made && 'is-main')}
          down={t >= 8.25 && t < 8.45}
          onClick={() => act('export')}
        >
          <Upload />
          {w('insertsExport')}
          {t >= 8.45 && !ready && ` · ${Math.round(between(t, 8.45, 9.4) * 100)}%`}
        </SceneButton>
      </div>
      <div className="sc-row st-mid">
        <div className="sc-card sc-col st-panel">
          {!phone && (
            <div className="sc-row sc-sm">
              <span className="sc-dim">{w('creditsFeatureVideoInserts')}</span>
              <b>{w('montageClips')}</b>
            </div>
          )}
          <div className="st-lib">
            {LIBRARY.map(name => {
              const clip = KEYS.indexOf(name as Pic);
              return (
                <i
                  key={name}
                  className={cx('st-tile', clip >= 0 && t >= leaves(clip) && 'is-used')}
                  data-tile={name}
                >
                  <Picture name={name} />
                </i>
              );
            })}
          </div>
          <div className="st-foot">
            {stage ? (
              <div className="sc-col st-run">
                <span className="sc-sm">{stage}</span>
                <Bar value={between(t, 0.9, 5.4)} />
              </div>
            ) : (
              <SceneButton
                className={made ? '' : 'is-main'}
                down={t >= 0.75 && t < 0.95}
                onClick={() => act('compose')}
              >
                {w(made ? 'studioAgain' : 'studioCompose')}
              </SceneButton>
            )}
          </div>
        </div>
        <div className="sc-grow st-screen">
          <div className="st-frame">
            <div
              className={cx('st-shot', shown && 'is-off')}
              style={{
                transform: `scale(${(1.02 + (talk ? 0.012 * Math.sin(t * 8) : 0)).toFixed(4)})`
              }}
            >
              <Picture name="host" />
            </div>
            {KEYS.map(name => (
              <div key={name} className={cx('st-shot st-clip', shown !== name && 'is-off')}>
                <Picture name={name} />
              </div>
            ))}
            <p className={cx('st-cap', !playing && 'is-none', shown && 'is-key')}>{w(saidKey)}</p>
          </div>
        </div>
      </div>
      <div className="sc-card st-lines">
        <div className="st-line st-caps">
          <b className="st-mark sc-dim sc-sm">CC</b>
          <div className="st-lane">
            {SPEECH.map(([key, pic], index) => {
              const [left, width] = places[index];
              if (phone && !pic) return null;
              return (
                <i
                  key={key}
                  className={cx(
                    'st-word',
                    scan * 100 < left + width * 0.4 && 'is-none',
                    pic && t >= lights(KEYS.indexOf(pic)) && 'is-key',
                    playing && index === at && 'is-now'
                  )}
                  style={{ left: `${left}%`, width: `${width}%` }}
                >
                  {w(key)}
                </i>
              );
            })}
          </div>
        </div>
        <div className="st-line st-inserts">
          <span className="st-mark sc-dim">
            <Film />
          </span>
          <div className="st-lane">
            {KEYS.map((name, clip) => {
              const [left, width] = places[SPEECH.findIndex(word => word[1] === name)];
              const down = t - leaves(clip) - FLY;
              return (
                <i key={name} style={{ left: `${left}%`, width: `${width}%` }}>
                  <i className={cx('st-hole', (t < lights(clip) || down >= 0) && 'is-none')} />
                  <i
                    className={cx(
                      'st-fly',
                      t < leaves(clip) && 'is-none',
                      down > 0 && down < 0.34 && 'is-flash'
                    )}
                    data-fly={name}
                  >
                    {pictures(name, width < 15 ? 3 : 5)}
                  </i>
                </i>
              );
            })}
          </div>
        </div>
        <div className="st-line st-main">
          <span className="st-mark sc-dim">
            <Play />
          </span>
          <div className="st-lane">
            <div className="st-strip">{pictures('host', phone ? 12 : 26)}</div>
          </div>
        </div>
        <div className="st-heads">
          <i
            className={cx('st-scan', !(t >= 1.1 && t < 2.6) && 'is-none')}
            style={{ transform: `translateX(${(scan * 100).toFixed(2)}%)` }}
          >
            <u />
          </i>
          <i
            className={cx(!playing && 'is-none')}
            style={{ transform: `translateX(${(head * 100).toFixed(2)}%)` }}
          >
            <u />
          </i>
        </div>
      </div>
      <div className="st-defs" dangerouslySetInnerHTML={PICTURES} />
    </>
  );
}

/** One object for the life of the page: the drawings are parsed once, not on each frame. */
const PICTURES = { __html: STUDIO_PICS };

/** Where an element's centre lies in the pane. Read from the layout, not from the screen. */
function centre(element: HTMLElement, pane: HTMLElement): [number, number] {
  let x = element.offsetWidth / 2;
  let y = element.offsetHeight / 2;
  for (let node: HTMLElement | null = element; node && node !== pane;) {
    x += node.offsetLeft;
    y += node.offsetTop;
    node = node.offsetParent as HTMLElement | null;
  }
  return [x, y];
}

/** A clip flies from its library tile to its place under the word, and lands with a small pop. */
function after(pane: HTMLElement, t: number) {
  for (const clip of pane.querySelectorAll<HTMLElement>('[data-fly]')) {
    const index = KEYS.indexOf(clip.dataset.fly as Pic);
    const way = clamp((t - leaves(index)) / FLY);
    if (way >= 1) {
      const pop = clamp((t - leaves(index) - FLY) / 0.34);
      const swell = Math.sin(pop * Math.PI * 2) * (1 - pop) * 0.42;
      clip.style.transform = `scale(${(1 + swell).toFixed(3)}, ${(1 + swell * 0.8).toFixed(3)})`;
      continue;
    }
    if (way <= 0) continue;
    const tile = pane.querySelector<HTMLElement>(`[data-tile="${clip.dataset.fly}"]`);
    const slot = clip.parentElement;
    if (!tile || !slot?.offsetWidth) continue;
    const [fromX, fromY] = centre(tile, pane);
    const [toX, toY] = centre(slot, pane);
    const done = ease(way);
    const x = (fromX - toX) * (1 - done);
    const y = (fromY - toY) * (1 - done) - Math.sin(way * Math.PI) * 34;
    const wide = tile.offsetWidth / slot.offsetWidth;
    const high = tile.offsetHeight / slot.offsetHeight;
    clip.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) scale(${(wide + (1 - wide) * done).toFixed(3)}, ${(high + (1 - high) * done).toFixed(3)})`;
  }
}

/** Speech in, an edit out: the clips find their own words, nobody drags anything. */
export const studioScene: Scene = {
  length: 10.4,
  marks: { compose: 0.85, export: 8.4 },
  View,
  after
};
