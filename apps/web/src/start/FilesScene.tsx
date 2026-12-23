import { Check, Film, Folder, Paperclip, Upload } from 'lucide-react';
import type { Scene, SceneProps } from './LiveScene';
import { SceneButton, cx, useSceneWords } from './scene-kit';

const STATES = [
  ['teamTaskStatusTodo', 'todo'],
  ['teamTaskStatusInProgress', 'work'],
  ['teamTaskStatusDone', 'done']
] as const;

function FileLine({ name, about, on }: { name: string; about: string; on?: boolean }) {
  return (
    <div className={cx('sc-row fl-file', on && 'is-on')}>
      <i>
        <Film />
      </i>
      <div className="sc-col sc-grow">
        <span className="sc-cut">{name}</span>
        <span className="sc-dim sc-sm sc-cut">{about}</span>
      </div>
    </div>
  );
}

function View({ t, phone, act }: SceneProps) {
  const w = useSceneWords();
  const state = t >= 6.4 ? 2 : t >= 3 ? 1 : 0;
  const attached = t >= 1.2;
  const press = (at: number) => t > at - 0.25 && t < at;
  const fresh = t >= 1.2 && t < 2.7 ? 'brief.mp4' : t >= 4.6 && t < 5.9 ? 'result.mp4' : '';
  return (
    <>
      <div className="sc-row fl-body">
        {!phone && (
          <div className="sc-card sc-col fl-side">
            <b>{w('shortcutScopeExplorer')}</b>
            <span className="sc-row sc-dim sc-sm">
              <Folder />
              {w('launchesCreatives')}
            </span>
            <FileLine name="brief.mp4" about={w('filesMb')} on={t > 0.5 && !attached} />
            <FileLine name="logo.png" about={w('filesKb180')} />
            <FileLine name="text.txt" about={w('filesKb2')} />
          </div>
        )}
        <div className="sc-card sc-col sc-grow fl-task">
          <div className="sc-row">
            <b className="sc-grow sc-cut">{w('filesTask')}</b>
            <span className="sc-row sc-sm sc-dim fl-who">
              <i>{w('filesWhoMark')}</i>
              {!phone && w('teamTaskAssignee')}
            </span>
          </div>
          <div className="fl-states">
            {STATES.map(([label, mark], index) => (
              <button
                key={mark}
                type="button"
                className={cx(
                  `fl-state fl-state-${mark}`,
                  state === index && 'is-on',
                  ((index === 1 && press(3)) || (index === 2 && press(6.4))) && 'is-down'
                )}
                aria-pressed={state === index}
                onClick={() => act(mark)}
              >
                <i />
                {w(label)}
              </button>
            ))}
          </div>
          <span className="sc-dim sc-sm">{w('teamTaskAttachments')}</span>
          <div className="sc-col fl-drop">
            <div className={cx('sc-in', !attached && 'is-off')}>
              <FileLine name="brief.mp4" about={w('filesMaterial')} />
            </div>
            <div className={cx('sc-in', t < 4.6 && 'is-off')}>
              <FileLine name="result.mp4" about={w('filesFrom')} />
            </div>
          </div>
          <div className="sc-row fl-acts">
            <SceneButton down={press(1.2)} onClick={() => act('attach')}>
              <Paperclip />
              {w('teamTaskAttachMedia')}
            </SceneButton>
            <SceneButton down={press(4.6)} onClick={() => act('result')}>
              <Upload />
              {w(phone ? 'launchesProgressResult' : 'filesResult')}
            </SceneButton>
          </div>
        </div>
      </div>
      <div className={cx('sc-toast', !fresh && 'is-off')}>
        <Check />
        {w('teamTaskAttachmentUploaded', { name: fresh || 'brief.mp4' })}
      </div>
    </>
  );
}

/** A file from the space goes into a task, the result comes back, the task is done. */
export const filesScene: Scene = {
  length: 9,
  marks: { todo: 0, attach: 1.2, work: 3, result: 4.6, done: 6.4 },
  View
};
