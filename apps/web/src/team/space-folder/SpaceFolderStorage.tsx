import { ChevronDown } from 'lucide-react';
import { useRef, useState, type CSSProperties } from 'react';
import {
  SPACE_FOLDER_LIMITS,
  type SpaceFolderLimit,
  type SpaceFolderStorage as Storage
} from '@video-compressor/shared';
import { ICON_STROKE } from '../../components/icons';
import { Alert, Button, Collapse, DropdownMenu, Switch } from '../../components/ui/index';
import { meter } from './model';
import { Swap } from './Swap';
import { useFolderWords } from './words';

export interface FolderStorageActs {
  onLimit: (limit: SpaceFolderLimit) => void;
  onKeepWhole: (on: boolean) => void;
  onFreeUp: () => void;
}

/** «Межа · Автоматично»: one row; the other answers are behind the press. */
function LimitRow({
  limit,
  onLimit
}: {
  limit: SpaceFolderLimit;
  onLimit: (limit: SpaceFolderLimit) => void;
}) {
  const { t } = useFolderWords();
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const label = (value: SpaceFolderLimit) =>
    value === 'auto'
      ? t('teamSpaceFolderLimitAuto')
      : t('teamSpaceFolderGigabytes', { size: value });
  return (
    <div className="sf-storage-row">
      <span>{t('teamSpaceFolderLimit')}</span>
      <Button
        ref={trigger}
        size="sm"
        variant="outline"
        color="neutral"
        className="sf-limit"
        aria-label={t('teamSpaceFolderLimitIs', { limit: label(limit) })}
        aria-haspopup="menu"
        aria-expanded={open}
        trailing={<ChevronDown size={14} strokeWidth={ICON_STROKE} aria-hidden="true" />}
        onClick={() => setOpen(!open)}
      >
        <Swap value={limit}>{label(limit)}</Swap>
      </Button>
      <DropdownMenu
        open={open}
        onClose={() => setOpen(false)}
        anchor={trigger}
        label={t('teamSpaceFolderLimitMenu')}
        placement="bottom-end"
        selection="single"
        items={SPACE_FOLDER_LIMITS.map(value => ({
          id: value,
          label: label(value),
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
}: { storage: Storage } & FolderStorageActs) {
  const { t, gb } = useFolderWords();
  const { used, kept, free, space, limit, whole } = storage;
  const { most, bounded, freeable, ...share } = meter(storage);
  const taken = gb(used);
  const said = bounded
    ? t('teamSpaceFolderUsedOf', { used: taken, most: gb(most) })
    : t('teamSpaceFolderUsed', { used: taken });
  const at = said.indexOf(taken);
  // Kept while the line closes over it.
  const refused = useRef(storage.refused);
  if (storage.refused) refused.current = storage.refused;
  return (
    <section className="sf-storage" aria-label={t('teamSpaceFolderRoom')}>
      <div className="sf-storage-head">
        <span>
          {said.slice(0, at)}
          <b>{taken}</b>
          {said.slice(at + taken.length)}
        </span>
        <span className="sf-storage-act" data-on={freeable} inert={!freeable}>
          <Button size="sm" variant="outline" color="neutral" onClick={onFreeUp}>
            {t('teamSpaceFolderFreeUp')}
          </Button>
        </span>
      </div>
      <div
        className="sf-meter"
        role="img"
        aria-label={t('teamSpaceFolderUsedKept', { used: taken, kept: gb(kept) })}
        style={{ '--sf-used': share.used, '--sf-kept': share.kept } as CSSProperties}
      >
        <span className="sf-meter-used" />
        <span className="sf-meter-kept" />
      </div>
      <div className="sf-storage-legend">
        <span data-mark="kept">{t('teamSpaceFolderKeptHere', { size: gb(kept) })}</span>
        <span>{t('teamSpaceFolderFreeHere', { size: gb(free) })}</span>
      </div>
      <Collapse open={!whole}>
        <LimitRow limit={limit} onLimit={onLimit} />
      </Collapse>
      <div className="sf-storage-row sf-storage-whole">
        <Switch
          label={
            <span className="sf-storage-switch">
              {t('teamSpaceFolderKeepWhole')}{' '}
              <span>{t('teamSpaceFolderGigabytes', { size: gb(space) })}</span>
            </span>
          }
          checked={whole}
          onChange={onKeepWhole}
        />
      </div>
      <Collapse open={storage.refused !== null}>
        <div className="sf-storage-refused">
          {refused.current && (
            <Alert color="warning">
              {t('teamSpaceFolderNoFit', {
                need: gb(refused.current.need),
                free: gb(refused.current.free)
              })}
            </Alert>
          )}
        </div>
      </Collapse>
    </section>
  );
}
