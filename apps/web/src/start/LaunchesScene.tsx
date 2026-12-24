import { Check, Copy, Rocket } from 'lucide-react';
import type { CSSProperties } from 'react';
import type { Scene, SceneProps } from './LiveScene';
import { Bar, SceneButton, between, cx, useSceneWords } from './scene-kit';

const CREATIVES: ReadonlyArray<readonly [length: string, from: string, to: string]> = [
  ['0:42', '#3a2f63', '#6a4fc0'],
  ['1:01', '#1f4a52', '#2f8c86'],
  ['0:28', '#5a3320', '#b56a2c'],
  ['0:50', '#4a2440', '#a2467e']
];
const STEPS = [
  'launchesStagePreparing',
  'launchesStageRestitchProcessing',
  'launchesStageCatalogCreating',
  'launchesStageResultCommitting'
] as const;

function View({ t, phone, act }: SceneProps) {
  const w = useSceneWords();
  const picked = [0.7, 1.2, 1.7].filter(at => t >= at).length;
  const going = t >= 2.6;
  const ready = t >= 5.6;
  const copied = t >= 6.6;
  const done = between(t, 2.7, 5.6);
  return (
    <>
      <div className="sc-row ln-top">
        <b className="sc-grow sc-cut">
          {!phone && w('launchesPath')}
          {w('launchesCreatives')}
        </b>
        <span className="sc-dim sc-sm">{picked > 0 && w('launchesPicked', { n: picked })}</span>
        <SceneButton
          className={cx('is-main', !picked && 'is-faint')}
          down={t > 2.35 && t < 2.6}
          onClick={() => act('launch')}
        >
          <Rocket />
          {w('taskLaunchChip')} ▾
        </SceneButton>
      </div>
      <div className="ln-files">
        {CREATIVES.map(([length, from, to], index) => {
          const on = index < picked;
          return (
            <button
              key={length}
              type="button"
              className={cx('sc-card ln-file', on && 'is-on')}
              onClick={() => act('pick')}
            >
              <span className="ln-thumb" style={{ '--ln-a': from, '--ln-b': to } as CSSProperties}>
                <span className={cx('sc-box', on && 'is-on')}>
                  <Check />
                </span>
                <em>{length}</em>
              </span>
              <span className="sc-cut sc-sm">creo-0{index + 1}.mp4</span>
            </button>
          );
        })}
      </div>
      <div className={cx('sc-card ln-sheet sc-in', !going && 'is-off')} inert={!going}>
        <div className="sc-row">
          <b className="sc-grow sc-cut">
            {w(ready ? 'launchesStageResultCommitted' : 'launchesProgressTitle')}
          </b>
          <span className={cx('sc-badge', ready ? 'is-ok' : 'is-info')}>
            {w(ready ? 'launchesReady' : 'launchesBusy')}
          </span>
        </div>
        <div className={cx('sc-col ln-run sc-in', ready && 'is-off')}>
          <span className="sc-sm sc-dim">{w(STEPS[Math.min(3, Math.floor(done * 4))])}</span>
          <Bar value={done} />
        </div>
        <div className={cx('sc-col ln-result sc-in', !ready && 'is-off')} inert={!ready}>
          <div className="sc-row ln-line">
            <span className="sc-dim sc-sm">{w('launchNameCatalog')}</span>
            <span className="sc-grow sc-cut">{w('launchesNameValue')}</span>
          </div>
          <div className="sc-row ln-line">
            <span className="sc-dim sc-sm">{w('launchesCatalogUrl')}</span>
            <span className="sc-grow sc-cut ln-link">
              {phone ? '…' : 'https://catalog-videos.soty.pp.ua'}/feeds/3f9c2a7b….csv
            </span>
            <SceneButton
              className={phone ? 'is-icon' : ''}
              down={t > 6.35 && t < 6.6}
              label={w(copied ? 'uploadsCopied' : 'uploadsCopy')}
              onClick={() => act('copy')}
            >
              {copied ? <Check /> : <Copy />}
              {!phone && w(copied ? 'uploadsCopied' : 'uploadsCopy')}
            </SceneButton>
          </div>
        </div>
      </div>
    </>
  );
}

/** Creatives picked, one press, a link to paste into the ad account. */
export const launchesScene: Scene = {
  length: 8.5,
  marks: { pick: 0.6, launch: 2.6, copy: 6.6 },
  View
};
