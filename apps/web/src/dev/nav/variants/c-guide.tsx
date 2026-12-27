import { useCallback, useMemo, useRef, useState } from 'react';
import { Play, X } from 'lucide-react';
import { knowledgePlace, type KnowledgePlaceId } from '@video-compressor/shared';
import { Button, Checkbox, IconButton, Popover } from '../../../components/ui';
import { ICON_SIZE, ICON_STROKE } from '../../../components/icons';
import { GuideMark } from '../../../knowledge/GuideMark';
import { placeNameKey, useWords } from '../../../knowledge/knowledge-names';
import { knowledgeWords, type KnowledgeWord } from '../../../knowledge/knowledge-words';
import { KnowledgeGlyph } from '../../../knowledge/KnowledgeGlyph';
import '../../../knowledge/knowledge-surface.css';
import type { PlaceId } from '../model';
import { useHints } from '../shared/hints';

/**
 * The knowledge guide's pin in variant C (094): the product's own mark and the product's own
 * words, read from `knowledge/` and the atlas' places, so the prototype wears whatever the
 * guide ships.
 *
 * The rail has no tab row for a section's pin to close, so the pin stands in the top bar
 * right after the name of the place — the last crumb. It is the circle only that is pressed;
 * hovering names the hint, a press opens the guide's popover as the product draws it: the
 * place, its length, what it is in two sentences, the video, «Більше не показувати» for this
 * pin alone, and «Відкрити в Атласі». The video is a still here: the file plays nothing from
 * the network. One switch in «Довідка» turns every pin off, and on again brings them all back.
 */
interface Hint {
  place: KnowledgePlaceId;
  length: string;
  /** Only where the product's words describe the shell this prototype replaces. */
  own?: { title: string; summary: string };
}

const HINTS: Partial<Record<PlaceId, Hint>> = {
  hub: {
    place: 'space',
    length: '1:05',
    own: {
      title: 'Огляд простору',
      summary:
        'Огляд — дім простору: стан, проблеми, недавнє й усі інструменти. Шестерня біля назви простору відкриває його налаштування.'
    }
  },
  explorer: { place: 'explorer', length: '0:45' },
  launches: { place: 'launches', length: '1:20' },
  tasks: { place: 'tasks', length: '0:50' },
  studio: { place: 'studio', length: '1:40' },
  catalogs: { place: 'catalogs', length: '1:10' },
  accounts: { place: 'accounts', length: '0:40' },
  settings: { place: 'settings', length: '0:55' }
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
  const { t } = useWords(knowledgeWords);
  const { on, isSeen, markSeen, isDismissed, setDismissed } = useHints();
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLSpanElement>(null);
  const within = useMemo(() => [wrap], []);
  const close = useCallback(() => setOpen(false), []);
  const hint = HINTS[place];
  // A pin set aside stays for as long as its popover is open: the tick can be taken back.
  if (!on || !hint || (isDismissed(place) && !open)) return null;

  const labelKey = knowledgePlace(hint.place).labelKey;
  const title = hint.own?.title ?? t(placeNameKey(labelKey));
  const summary = hint.own?.summary ?? t(`${labelKey}Summary` as KnowledgeWord);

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
        label={t('knowledgeMarkLabel', { place: title })}
        className="kg-popover"
      >
        <div className="kg-popover-head">
          <KnowledgeGlyph size={16} state="seen" />
          <strong className="kg-popover-title">{title}</strong>
          <span className="kg-popover-length">{hint.length}</span>
          <IconButton size="sm" variant="ghost" title="" label={t('teamClose')} onClick={close}>
            <X size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
          </IconButton>
        </div>
        <p className="kg-popover-summary">{summary}</p>
        <div className="np-c-guide-video" role="img" aria-label={t('knowledgePlay', { title })}>
          <span className="np-c-guide-play">
            <Play size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
          </span>
        </div>
        <div className="kg-popover-foot">
          <Checkbox
            size="sm"
            label={t('knowledgeDontShow')}
            checked={isDismissed(place)}
            onChange={checked => setDismissed(place, checked)}
          />
          <Button
            size="sm"
            variant="link"
            onClick={() => {
              close();
              onAtlas();
            }}
          >
            {t('knowledgeOpenInAtlas')}
          </Button>
        </div>
      </Popover>
    </span>
  );
}
