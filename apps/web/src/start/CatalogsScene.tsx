import { Check, Copy, File, Film, Play, Plus } from 'lucide-react';
import type { Scene, SceneProps } from './LiveScene';
import { SceneButton, between, cx, useSceneWords } from './scene-kit';

/** «23.12»: today, or so many days from it. */
function day(from: number): string {
  const date = new Date();
  date.setDate(date.getDate() + from);
  return [date.getDate(), date.getMonth() + 1].map(n => String(n).padStart(2, '0')).join('.');
}

/** How often → when the next update comes, if it is six in the evening now. */
const EVERY = [
  ['catalogUpdaterEveryHour', `${day(0)}, 19:00`],
  ['catalogUpdaterEvery3Hours', `${day(0)}, 21:00`],
  ['catalogUpdaterEvery6Hours', `${day(1)}, 00:00`],
  ['catalogUpdaterEveryDay', `${day(1)}, 09:00`],
  ['catalogUpdaterEveryWeek', `${day((8 - new Date().getDay()) % 7 || 7)}, 09:00`]
] as const;
const JUST_NOW = `${day(0)}, 18:00`;
const BEFORE = `${day(-1)}, 09:00`;
const NAMES = ['TR_01', 'TR_02', 'PH_01', 'PH_02'];

function View({ t, phone, pick, said, act, say }: SceneProps) {
  const w = useSceneWords();
  const chosen = EVERY.find(([key]) => key === pick) ?? (t >= 6 ? EVERY[3] : undefined);
  const [every, next] = chosen ?? EVERY[3];
  const saved = t >= 7;
  const open = t >= 5.4 && t < 7;
  const selected = t >= 0.8 && t < 7;
  const auto = t >= 8.3;
  const press = (at: number) => t > at - 0.25 && t < at;

  /** The first run is by hand, the second comes by the schedule. */
  const rows = NAMES.map((name, index) => {
    const [queued, starts, ends] = auto
      ? [8.3 + index * 0.1, 8.5 + index * 0.3, 9.3 + index * 0.3]
      : [1.6 + index * 0.1, 1.9 + index * 0.55, 2.9 + index * 0.55];
    const state = t >= starts && t < ends ? 'work' : t >= queued && t < starts ? 'queue' : 'ok';
    const when = t >= ends ? (auto ? next : JUST_NOW) : auto ? JUST_NOW : BEFORE;
    return { name, state, when, done: state === 'work' ? between(t, starts, ends) : 0 };
  });
  const busy = rows.filter(row => row.state !== 'ok').length;
  const toast = said || (t >= 7.05 && t < 8.3 ? w('catalogTextScheduleSaved') : '');

  return (
    <>
      <div className="sc-row ct-top">
        <b>{w('teamSettingsTabProductCatalog')}</b>
        <span className="sc-grow" />
        {busy > 0 && !(phone && auto) && (
          <span className="sc-badge is-work">{w('catalogsNow', { n: busy })}</span>
        )}
        {auto && (
          <span className="sc-badge is-accent">
            {phone ? next : w('catalogsAuto', { when: next })}
          </span>
        )}
      </div>
      <div className="sc-col ct-list">
        {rows.map(({ name, state, when, done }) => (
          <div key={name} className={cx('sc-card ct-row', selected && 'is-on')}>
            <button
              type="button"
              className={cx('sc-box', selected && 'is-on')}
              aria-label={w('catalogImagesSelectImage', { name })}
              onClick={() => act('select')}
            >
              <Check />
            </button>
            <div className="sc-col ct-name">
              <b className="sc-cut">{name}</b>
              {!phone && (
                <span className="sc-dim sc-sm">{w('catalogsCreated', { day: day(-11) })}</span>
              )}
            </div>
            <div className="sc-col ct-state">
              <span
                className={cx(
                  'sc-badge',
                  state === 'work' ? 'is-work' : state === 'queue' ? 'is-info' : 'is-ok'
                )}
              >
                {w(
                  state === 'work'
                    ? 'catalogReinsertBlockedUpdating'
                    : state === 'queue'
                      ? 'launchesBulkQueued'
                      : 'catalogWordUpdated'
                )}
              </span>
              <span className="sc-dim sc-sm">{state === 'ok' ? when : '\u00a0'}</span>
              <i
                className={cx('ct-run', state !== 'work' && 'is-none')}
                style={{ transform: `scaleX(${done.toFixed(3)})` }}
              />
            </div>
            {!phone && (
              <div className="sc-row ct-what" aria-hidden="true">
                <i className="is-on">
                  <Film />
                </i>
                <i>ID</i>
                <i className="is-on">
                  <File />
                </i>
                <i className="is-on">
                  <Plus />
                </i>
              </div>
            )}
            <SceneButton
              className={cx('ct-plan', saved && 'is-set')}
              onClick={() => act('schedule')}
            >
              {saved ? (
                <>
                  <span>{w(every)}</span>
                  <small>{next}</small>
                </>
              ) : (
                w('landingMediaOff')
              )}
            </SceneButton>
            {!phone && (
              <div className="sc-row ct-acts">
                <SceneButton
                  className="is-icon"
                  label={w('productCatalogCopyLink')}
                  onClick={() => say(w('productCatalogLinkCopied'))}
                >
                  <Copy />
                </SceneButton>
                <SceneButton
                  className="is-icon"
                  label={w('catalogUpdaterNowFor', { name })}
                  onClick={() => act('update')}
                >
                  <Play />
                </SceneButton>
              </div>
            )}
          </div>
        ))}
      </div>
      <div className="sc-card sc-row ct-foot">
        <span className="sc-grow sc-sm sc-cut">
          {selected
            ? w(phone ? 'catalogsPickedShort' : 'catalogsPicked')
            : saved
              ? w('catalogsNext', { when: next })
              : w('catalogUpdaterSelectAll')}
        </span>
        {selected ? (
          <>
            <SceneButton className="is-main" down={press(1.6)} onClick={() => act('update')}>
              <Play />
              {w('catalogUpdaterNow')}
            </SceneButton>
            <SceneButton down={press(5.4)} onClick={() => act('schedule')}>
              {w('quickCatalogUpdateSchedule')}
            </SceneButton>
          </>
        ) : (
          <SceneButton onClick={() => act('select')}>{w('catalogsAll')}</SceneButton>
        )}
      </div>
      <div className={cx('sc-card sc-col ct-panel sc-in', !open && 'is-off')} inert={!open}>
        <b>{w('catalogUpdaterWhen')}</b>
        <div className="ct-options">
          {EVERY.map(([key]) => (
            <SceneButton
              key={key}
              className={chosen?.[0] === key ? 'is-picked' : ''}
              onClick={() => act('pick', key)}
            >
              {w(key)}
            </SceneButton>
          ))}
        </div>
        <span className="sc-sm sc-dim">
          {chosen && (every === 'catalogUpdaterEveryDay' || every === 'catalogUpdaterEveryWeek')
            ? `${every === 'catalogUpdaterEveryWeek' ? w('catalogsMonday') : ''}${w('catalogsAt')}`
            : '\u00a0'}
        </span>
        <div className="sc-row">
          <span className="sc-grow sc-sm">{chosen && w('catalogsNext', { when: next })}</span>
          <SceneButton className="is-main" down={press(7)} onClick={() => act('save')}>
            {w('catalogsSave')}
          </SceneButton>
        </div>
      </div>
      <div className={cx('sc-toast', !toast && 'is-off')}>
        <Check />
        {toast || w('catalogTextScheduleSaved')}
      </div>
    </>
  );
}

/** Update four catalogs, set a schedule once, and watch the next update come by itself. */
export const catalogsScene: Scene = {
  length: 10.8,
  marks: { select: 0.8, update: 1.6, schedule: 5.4, pick: 6, save: 7 },
  View
};
