import { useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import type { TeamPoolView } from '@video-compressor/shared';
import { Tween } from '../../billing/Tween';
import { shareTone } from '../../components/ui/ShareSlider';
import { poolBar } from './poolMath';
import { usePoolWords } from './usePoolWords';

/** Between a name and what stands after it, in pixels. */
const NAME_GAP = 4;
const COMMON_GAP = 14;

interface Sizes {
  bar: number;
  /** Null when it stands on a line of its own. */
  common: number | null;
  names: Record<string, number>;
}

const percent = (part: number) => `${part * 100}%`;
const between = (from: number, to: number) =>
  ({ '--from': percent(from), '--to': percent(to) }) as CSSProperties;

/**
 * The whole pool in one line. Everybody stands in the order of their places, so neither the
 * neighbours nor the colours ever change; a name too long for its part steps aside.
 */
export function PoolBar({
  view,
  unpaidGb,
  hot,
  dragging
}: {
  view: TeamPoolView;
  unpaidGb: number;
  /** Whose part stands out while the others step back. */
  hot: string | null;
  dragging: boolean;
}) {
  const { t, gb, called } = usePoolWords();
  const bar = poolBar(view, unpaidGb);
  const labels = useRef<HTMLDivElement>(null);
  const [sizes, setSizes] = useState<Sizes | null>(null);
  const names = view.people.map(person => called(person.name)).join('\n');

  useLayoutEffect(() => {
    const line = labels.current;
    if (!line) return;
    const measure = () => {
      const common = line.querySelector<HTMLElement>('.pool-common');
      const first = line.querySelector<HTMLElement>('[data-name]');
      const own = common && first && common.offsetTop >= first.offsetHeight;
      setSizes({
        bar: line.clientWidth,
        common: common && !own ? common.offsetWidth : null,
        names: Object.fromEntries(
          [...line.querySelectorAll<HTMLElement>('[data-name]')].map(name => [
            name.dataset.name!,
            name.offsetWidth
          ])
        )
      });
    };
    measure();
    if (typeof ResizeObserver !== 'function') return;
    const watch = new ResizeObserver(measure);
    watch.observe(line);
    return () => watch.disconnect();
  }, [names, view.commonGb]);

  const fits = (index: number) => {
    if (!sizes || sizes.bar === 0) return true;
    const { id, from } = bar.people[index]!;
    const end = sizes.common === null ? sizes.bar : sizes.bar - sizes.common - COMMON_GAP;
    const next = bar.people[index + 1]?.from ?? 1;
    const start = from * sizes.bar;
    return start + (sizes.names[id] ?? 0) + NAME_GAP <= Math.min(next * sizes.bar, end);
  };

  return (
    <div className="pool-bar-block" data-drag={dragging || undefined}>
      <div
        className="pool-bar"
        role="img"
        aria-label={`${t('poolBar')}: ${[
          ...view.people.map(person => `${called(person.name)} ${gb(person.gb)}`),
          `${t('poolCommon')} ${gb(view.commonGb)}`,
          `${t('poolLeft')} ${gb(view.freeGb)}`
        ].join(', ')}`}
        data-hot={hot ? true : undefined}
      >
        {bar.people.map(({ id, place, from, taken, to }) => (
          <span
            key={id}
            className="pool-bar-person"
            data-pool-tone={shareTone(place)}
            data-hot={hot === id || undefined}
          >
            <i className="is-share" style={between(from, to)} />
            <i
              className="is-taken"
              data-full={taken === to || undefined}
              style={between(from, taken)}
            />
          </span>
        ))}
        <i className="is-unpaid" style={between(bar.unpaid.from, bar.unpaid.to)} />
        <i className="is-common" style={between(bar.common.from, bar.common.to)} />
      </div>
      <div className="pool-names" ref={labels}>
        {view.people.map((person, index) => (
          <div
            key={person.id}
            className="pool-name"
            aria-hidden="true"
            data-hot={hot === person.id || undefined}
            data-fits={fits(index)}
            style={{ transform: `translateX(${percent(bar.people[index]!.from)})` }}
          >
            <span data-name={person.id}>
              <span className="pool-name-full">{called(person.name)}</span>
              <span className="pool-name-short">{called(person.name).slice(0, 1)}</span>
            </span>
          </div>
        ))}
        {view.commonGb > 0 && (
          <span className="pool-common">
            <i className="pool-dot" aria-hidden="true" />
            {t('poolCommon')} <Tween value={view.commonGb} format={gb} />
          </span>
        )}
      </div>
    </div>
  );
}
