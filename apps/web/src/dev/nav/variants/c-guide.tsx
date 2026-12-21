import { useCallback, useMemo, useRef, useState } from 'react';
import { Play } from 'lucide-react';
import { Button, Popover } from '../../../components/ui';
import { ICON_SIZE, ICON_STROKE } from '../../../components/icons';
import { GuideMark } from '../../../knowledge/GuideMark';
import type { PlaceId } from '../model';
import { useHints } from '../shared/hints';

/**
 * The knowledge guide's pin in variant C (094): the product's own mark, read from
 * `knowledge/`, so the prototype wears whichever mark the guide ships.
 *
 * The rail has no tab row for a section's pin to close, so the pin stands in the
 * top bar right after the name of the place — the last crumb. It is the circle
 * only that is pressed; the caption opens over the empty part of the bar. One
 * switch in «Довідка» turns every pin off.
 */
const HINTS: Partial<Record<PlaceId, { title: string; length: string }>> = {
  hub: { title: 'Огляд простору за хвилину', length: '1:05' },
  explorer: { title: 'Файли, теки й вибір кількох', length: '0:45' },
  launches: { title: 'Запуск від файлу до оголошення', length: '1:20' },
  tasks: { title: 'Завдання з матеріалами', length: '0:50' },
  studio: { title: 'Монтаж із вставками', length: '1:40' },
  catalogs: { title: 'Каталог і його оновлення', length: '1:10' },
  accounts: { title: 'Акаунти й теги', length: '0:40' },
  settings: { title: 'Що налаштовує власник простору', length: '0:55' }
};

export function GuidePin({
  place,
  placeLabel,
  onAtlas
}: {
  place: PlaceId;
  placeLabel: string;
  onAtlas: () => void;
}) {
  const { on, isSeen, markSeen } = useHints();
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLSpanElement>(null);
  const within = useMemo(() => [wrap], []);
  const close = useCallback(() => setOpen(false), []);
  const hint = HINTS[place];
  if (!on || !hint) return null;

  return (
    <span className="np-c-guide" ref={wrap}>
      <GuideMark
        placeLabel={placeLabel}
        state={isSeen(place) ? 'seen' : 'new'}
        length={hint.length}
        side="row"
        expanded={open}
        onPress={() => {
          markSeen(place);
          setOpen(current => !current);
        }}
      />
      <Popover
        open={open}
        onClose={close}
        anchor={wrap}
        within={within}
        placement="bottom-start"
        label={`Відеопідказка: ${placeLabel}`}
        className="np-c-guide-card"
      >
        <div className="np-c-guide-video">
          <span className="np-c-guide-play">
            <Play size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
          </span>
          <span className="np-c-guide-length">{hint.length}</span>
        </div>
        <div className="np-c-guide-title">{hint.title}</div>
        <div className="np-c-guide-actions">
          <Button size="sm" color="primary" onClick={close}>
            Дивитись
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              close();
              onAtlas();
            }}
          >
            Відкрити в Атласі
          </Button>
        </div>
      </Popover>
    </span>
  );
}
