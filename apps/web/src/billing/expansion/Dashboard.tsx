import { useEffect, useRef, useState } from 'react';
import { ChevronDown, Folder } from 'lucide-react';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons';
import { Button, Card, Collapse } from '../../components/ui/index';
import { ShareBar } from '../../components/ui/ShareBar';
import { useI18n } from '../../i18n';
import { prefersReducedMotion } from '../../lib/navigation';
import { counted, storageText } from '../format';
import { PEOPLE_ANCHOR } from '../route';
import { Kept } from './Kept';
import type { ExpansionGroup, ExpansionPeople, TeamExpansion } from './replies';
import { sizeText, useExpansionWords } from './words';

const GB = 1e9;
/** Everybody at once is a wall: those who take the most come first, the rest at a press. */
const SHOWN = 12;
const NARROW_PX = 768;
/** Twice an even part is what the owner should see first. */
const HOT = 2;
/** The largest limit there is, in gigabytes. */
const TOP_GB = 2_000_000;
/** Room beside the longest bar for what stands at its end. */
const beside = () => (window.innerWidth <= NARROW_PX ? 1.42 : 1.22);

/** Who takes how much of the storage, and where each of them stops. */
export function Dashboard({
  view,
  people,
  buyers,
  busy,
  onLimit
}: {
  view: TeamExpansion;
  people: ExpansionPeople;
  /** The seats the storage is shared between. */
  buyers: number;
  busy: boolean;
  /** Null: no limit; zero: nothing more comes in. */
  onLimit: (buyer: string, gb: number | null) => Promise<boolean>;
}) {
  const { language } = useI18n();
  const w = useExpansionWords();
  const [open, setOpen] = useState<string | null>(null);
  /** `held`: what the scale has room beyond; it follows the limit once that is let go of. */
  const [setting, setSetting] = useState<{ id: string; gb: number; held: number } | null>(null);
  const [all, setAll] = useState(false);
  // The bars run in from nothing.
  const [drawn, setDrawn] = useState(false);
  useEffect(() => {
    const frame = requestAnimationFrame(() => setDrawn(true));
    return () => cancelAnimationFrame(frame);
  }, []);
  // Asked for from the space's storage: the list comes in late, after the browser looked for it.
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (window.location.hash === `#${PEOPLE_ANCHOR}`)
      title.current?.scrollIntoView?.({
        block: 'start',
        behavior: prefersReducedMotion() ? 'auto' : 'smooth'
      });
  }, []);

  const groups = [...people.groups].sort((a, b) => b.bytes - a.bytes);
  const waits = (group: ExpansionGroup) =>
    group.limitGb ? (view.lifts.find(lift => lift.id === group.id)?.bytes ?? 0) : 0;
  const share = Math.max(0, (view.space.capacityBytes - people.sharedBytes) / Math.max(1, buyers));
  const longest = Math.max(
    share,
    people.sharedBytes,
    GB,
    ...groups.map(group => group.bytes + waits(group))
  );
  // A limit has its mark on the bar; one far past everything there is does not make the bars specks.
  const limits = Math.max(0, ...groups.map(group => (group.limitGb ?? 0) * GB));
  const widest = Math.max(
    longest * beside(),
    Math.min(limits, 2 * longest),
    // There is always room to raise the limit being picked.
    (setting?.held ?? 0) * GB * beside()
  );
  const scale = Math.ceil(widest / (10 * GB)) * 10 * GB;
  const size = (bytes: number) => sizeText(language, bytes);
  const seen = (bytes: number) => (drawn ? bytes : 0);
  const shown = all ? groups : groups.slice(0, SHOWN);

  return (
    <Card as="section" className="expansion-dash">
      <h2 ref={title} className="billing-subtitle">
        {w('people')}
      </h2>
      {share > 0 && (
        <div className="expansion-axis">
          <div>
            <span>{w('even', { size: size(share) })}</span>
            <span className="expansion-axis-rule" aria-hidden="true">
              <i style={{ transform: `translateX(${(seen(share) / scale - 1) * 100}%)` }} />
            </span>
          </div>
        </div>
      )}
      {shown.map(group => (
        <Person
          key={group.id}
          group={group}
          share={share}
          scale={scale}
          drawn={drawn}
          waiting={waits(group)}
          open={open === group.id}
          setting={setting?.id === group.id ? setting.gb : null}
          busy={busy}
          onOpen={() => setOpen(open === group.id ? null : group.id)}
          onSetting={(gb, moving) =>
            setSetting(was => {
              if (gb === null) return null;
              const next = Math.min(TOP_GB, gb);
              return { id: group.id, gb: next, held: moving && was ? was.held : next };
            })
          }
          onLimit={async gb => {
            if (await onLimit(group.id, gb)) setSetting(null);
          }}
        />
      ))}
      {groups.length > shown.length && (
        <Button
          className="expansion-all"
          variant="ghost"
          color="neutral"
          onClick={() => setAll(true)}
        >
          {w('showAll')}
        </Button>
      )}
      {people.sharedBytes > 0 && (
        <div className="expansion-person">
          <div className="expansion-row">
            <span className="expansion-name">
              <span className="expansion-face" aria-hidden="true">
                <Folder size={ICON_SIZE} strokeWidth={ICON_STROKE} />
              </span>
              <span>{w('shared')}</span>
            </span>
            <ShareBar scale={scale} used={seen(people.sharedBytes)} tone="quiet" />
            <span className="expansion-size">{size(people.sharedBytes)}</span>
          </div>
        </div>
      )}
    </Card>
  );
}

function Person({
  group,
  share,
  scale,
  drawn,
  waiting,
  open,
  setting,
  busy,
  onOpen,
  onSetting,
  onLimit
}: {
  group: ExpansionGroup;
  share: number;
  scale: number;
  drawn: boolean;
  waiting: number;
  open: boolean;
  /** The limit being picked, in gigabytes. */
  setting: number | null;
  busy: boolean;
  onOpen: () => void;
  /** `moving`: under the finger still. */
  onSetting: (gb: number | null, moving?: boolean) => void;
  onLimit: (gb: number | null) => Promise<void>;
}) {
  const { language } = useI18n();
  const w = useExpansionWords();
  const name = group.name ?? w('noName');
  const { bytes: used, limitGb, helpers } = group;
  const size = (bytes: number) => sizeText(language, bytes);
  const editing = setting !== null;
  const held = limitGb !== null;
  const stopped = limitGb === 0;
  const hot = share > 0 && used >= HOT * share && !held;
  const beyond = Math.max(0, used - share);
  const limitable = group.buyer && group.member;
  /** Stands out from the rest, and has more air around it. */
  const raised = hot || held;
  const opens = helpers.length > 0 || limitable;
  const acts = limitable && (hot || held || editing || open);
  // What was being picked stays in the closing fold.
  const picked = useRef(0);
  if (setting !== null) picked.current = setting;
  const left = picked.current * GB - used;

  const picking = (
    <div className="expansion-acts">
      <Button
        color="primary"
        size="md"
        disabled={busy}
        loading={busy}
        onClick={() => void onLimit(picked.current)}
      >
        {w(limitGb && picked.current > limitGb ? 'liftTo' : 'limitTo', {
          size: storageText(language, picked.current)
        })}
      </Button>
      <Button
        variant="ghost"
        color="neutral"
        size="md"
        disabled={busy}
        onClick={() => onSetting(null)}
      >
        {w('cancel')}
      </Button>
      <span className="billing-quiet">
        {left > 0
          ? w('leftThen', { size: size(left) }) +
            (waiting > 0
              ? ` · ${w(left >= waiting ? 'fits' : 'notFits', { size: size(waiting) })}`
              : '')
          : left === 0
            ? w('noneNew')
            : w('noneUntil', { size: size(-left) })}
      </span>
    </div>
  );
  const start = () => onSetting(limitGb || Math.max(10, Math.ceil(used / GB / 10) * 10));

  return (
    <div
      className={[
        'expansion-person',
        hot ? 'is-hot' : '',
        held ? 'is-held' : '',
        waiting > 0 ? 'is-capped' : '',
        open ? 'is-open' : ''
      ]
        .filter(Boolean)
        .join(' ')}
    >
      <Collapse open={raised}>
        <div className="expansion-air" />
      </Collapse>
      <Collapse open={editing} className="expansion-grip-room">
        <div />
      </Collapse>
      <div className="expansion-row">
        {opens && (
          <button
            type="button"
            className="expansion-open"
            aria-expanded={open}
            aria-label={name}
            data-crossfade="off"
            onClick={onOpen}
          />
        )}
        <span className="expansion-name">
          <span className="expansion-face" aria-hidden="true">
            {name.trim().charAt(0).toLocaleUpperCase()}
          </span>
          <span>
            {name}
            {helpers.length > 0 && <small>{counted(language, 'helper', helpers.length)}</small>}
          </span>
        </span>
        <div className="expansion-bar-room">
          <Collapse open={raised || editing}>
            <div />
          </Collapse>
          <Collapse open={editing} className="expansion-grip-room">
            <div />
          </Collapse>
        </div>
        <ShareBar
          scale={scale / GB}
          used={drawn ? used / GB : 0}
          share={drawn ? share / GB : 0}
          waiting={drawn ? waiting / GB : 0}
          limit={limitGb || null}
          tone={waiting > 0 || stopped ? 'stopped' : hot ? 'over' : 'plain'}
          size={hot || editing || waiting > 0 ? 'lg' : 'md'}
          note={
            waiting > 0
              ? `+${size(waiting)}`
              : beyond > 0
                ? `+${size(beyond >= GB ? Math.round(beyond / GB) * GB : beyond)}`
                : null
          }
          editing={
            editing
              ? {
                  value: setting,
                  text: storageText(language, setting),
                  onChange: onSetting,
                  'aria-label': w('limitOf', { name })
                }
              : null
          }
        />
        <span className="expansion-size">{size(used)}</span>
        {opens && (
          <span className="expansion-chevron" aria-hidden="true">
            <ChevronDown size={ICON_SIZE} strokeWidth={ICON_STROKE} />
          </span>
        )}
      </div>
      {helpers.length > 0 && (
        <Collapse open={open}>
          <div className="expansion-helpers">
            {[{ id: group.id, name: w('own'), bytes: group.ownBytes }, ...helpers].map(person => (
              <div key={person.id} className="expansion-row">
                <span className="expansion-name">{person.name ?? w('noName')}</span>
                <ShareBar scale={scale} used={open ? person.bytes : 0} size="sm" />
                <span className="expansion-size">{size(person.bytes)}</span>
              </div>
            ))}
          </div>
        </Collapse>
      )}
      <Collapse open={editing}>{picking}</Collapse>
      <Collapse open={acts && !editing && stopped}>
        <div className="expansion-acts">
          <span className="expansion-chip">{w(helpers.length > 0 ? 'stoppedAll' : 'stopped')}</span>
          <Button
            variant="outline"
            color="neutral"
            size="md"
            disabled={busy}
            onClick={() => void onLimit(null)}
          >
            {w('allow')}
          </Button>
        </div>
      </Collapse>
      <Kept value={acts && !editing && limitGb ? { atMost: limitGb, waiting } : null}>
        {({ atMost, waiting }) => (
          <div className="expansion-acts">
            <span className="expansion-chip">
              {w('atMost', { size: storageText(language, atMost) })}
            </span>
            <Button variant="outline" color="neutral" size="md" disabled={busy} onClick={start}>
              {w('change')}
            </Button>
            <Button
              variant="ghost"
              color="neutral"
              size="md"
              disabled={busy}
              onClick={() => void onLimit(null)}
            >
              {w('unlimit')}
            </Button>
            {(waiting > 0 || used > atMost * GB) && (
              <span className="billing-quiet">
                {waiting > 0
                  ? w('notFits', { size: size(waiting) })
                  : w('noneUntil', { size: size(used - atMost * GB) })}
              </span>
            )}
          </div>
        )}
      </Kept>
      <Collapse open={acts && !editing && !held}>
        <div className="expansion-acts">
          <Button variant="outline" color="neutral" size="md" disabled={busy} onClick={start}>
            {w('limit')}
          </Button>
          <Button
            variant="ghost"
            color="neutral"
            size="md"
            disabled={busy}
            onClick={() => void onLimit(0)}
          >
            {w('stop')}
          </Button>
        </div>
      </Collapse>
      <Collapse open={raised}>
        <div className="expansion-air is-under" />
      </Collapse>
    </div>
  );
}
