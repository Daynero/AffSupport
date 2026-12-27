import { ChevronDown } from 'lucide-react';
import { useRef, useState, type CSSProperties } from 'react';
import { ICON_STROKE } from '../../components/icons';
import { Alert, Button, Collapse, DropdownMenu, Switch } from '../../components/ui/index';
import { Swap } from './Swap';
import { gb } from './words';

export type FolderLimit = 'auto' | '10' | '50' | '100' | '200';

export interface FolderStorage {
  /** Gigabytes taken on this computer, and how many of them are kept for good. */
  used: number;
  kept: number;
  free: number;
  /** The whole space, all its files. */
  space: number;
  limit: FolderLimit;
  /** The whole space is kept on this computer. */
  whole: boolean;
  /** The whole space did not fit: said before anything was downloaded. */
  refused: boolean;
}

export interface FolderStorageActs {
  onLimit: (limit: FolderLimit) => void;
  onKeepWhole: (on: boolean) => void;
  onFreeUp: () => void;
}

const LIMITS: ReadonlyArray<{ value: FolderLimit; label: string }> = [
  { value: 'auto', label: 'Автоматично' },
  { value: '10', label: '10 ГБ' },
  { value: '50', label: '50 ГБ' },
  { value: '100', label: '100 ГБ' },
  { value: '200', label: '200 ГБ' }
];

/** «Межа · Автоматично»: one row; the other answers are behind the press. */
function LimitRow({
  limit,
  onLimit
}: {
  limit: FolderLimit;
  onLimit: (limit: FolderLimit) => void;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const now = LIMITS.find(item => item.value === limit)?.label;
  return (
    <div className="sf-storage-row">
      <span>Межа</span>
      <Button
        ref={trigger}
        size="sm"
        variant="outline"
        color="neutral"
        className="sf-limit"
        aria-label={`Межа: ${now}`}
        aria-haspopup="menu"
        aria-expanded={open}
        trailing={<ChevronDown size={14} strokeWidth={ICON_STROKE} aria-hidden="true" />}
        onClick={() => setOpen(!open)}
      >
        <Swap value={limit}>{now}</Swap>
      </Button>
      <DropdownMenu
        open={open}
        onClose={() => setOpen(false)}
        anchor={trigger}
        label="Межа місця на цьому комп’ютері"
        placement="bottom-end"
        selection="single"
        items={LIMITS.map(({ value, label }) => ({
          id: value,
          label,
          checked: value === limit,
          onSelect: () => onLimit(value)
        }))}
      />
    </div>
  );
}

/** Room on this computer: what is taken, the limit, and the whole space kept at hand. */
export function SpaceFolderStorage({
  storage,
  onLimit,
  onKeepWhole,
  onFreeUp
}: { storage: FolderStorage } & FolderStorageActs) {
  const { used, kept, free, space, limit } = storage;
  // Out of what: the whole space while it comes down, the limit, or what the disk could give.
  const most = storage.whole ? space : limit === 'auto' ? used + free : Number(limit);
  const bounded = storage.whole || limit !== 'auto';
  const share = (value: number) => Math.min(1, value / Math.max(most, 0.1));
  const freeable = !storage.whole && used - kept > 0.05;
  return (
    <section className="sf-storage" aria-label="Місце на цьому комп’ютері">
      <div className="sf-storage-head">
        <span>
          Займає <b>{gb(used)}</b> {bounded ? `з ${gb(most)} ГБ` : 'ГБ'}
        </span>
        <span className="sf-storage-act" data-on={freeable} inert={!freeable}>
          <Button size="sm" variant="outline" color="neutral" onClick={onFreeUp}>
            Звільнити місце
          </Button>
        </span>
      </div>
      <div
        className="sf-meter"
        role="img"
        aria-label={`Займає ${gb(used)} ГБ, з них зберігається ${gb(kept)} ГБ`}
        style={{ '--sf-used': share(used), '--sf-kept': share(kept) } as CSSProperties}
      >
        <span className="sf-meter-used" />
        <span className="sf-meter-kept" />
      </div>
      <div className="sf-storage-legend">
        <span data-mark="kept">Зберігається {gb(kept)} ГБ</span>
        <span>Вільно {gb(free)} ГБ</span>
      </div>
      <Collapse open={!storage.whole}>
        <LimitRow limit={limit} onLimit={onLimit} />
      </Collapse>
      <div className="sf-storage-row sf-storage-whole">
        <Switch
          label={
            <span className="sf-storage-switch">
              Зберігати весь простір <span>{gb(space)} ГБ</span>
            </span>
          }
          checked={storage.whole}
          onChange={onKeepWhole}
        />
      </div>
      <Collapse open={storage.refused}>
        <div className="sf-storage-refused">
          <Alert color="warning">{`Потрібно ${gb(space - used)}\u00a0ГБ, вільно ${gb(free)}\u00a0ГБ`}</Alert>
        </div>
      </Collapse>
    </section>
  );
}
