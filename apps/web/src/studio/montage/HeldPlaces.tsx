import type { CSSProperties } from 'react';
import { RotateCcw, TriangleAlert, X } from 'lucide-react';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons';
import { IconButton } from '../../components/ui/index';
import { useI18n } from '../../i18n';
import type { MontageContext } from './document';
import type { MontageDoc } from './types';
import { heldSpan, type HeldPlace } from './useTakenFiles';

const glyph = { size: ICON_SIZE, strokeWidth: ICON_STROKE, 'aria-hidden': true } as const;

/**
 * On the inserts' lane: where videos from the computer will stand while they are asked about and
 * cut, and what to do with one that could not be.
 */
export function HeldPlaces({
  held,
  doc,
  context,
  onRetry,
  onRemove
}: {
  held: readonly HeldPlace[];
  doc: MontageDoc;
  context: Pick<MontageContext, 'facts' | 'totalMs'>;
  onRetry(place: HeldPlace): void;
  onRemove(id: number): void;
}) {
  const { t } = useI18n();
  return held.map(place => {
    const { startMs, endMs } = heldSpan(place, doc, context);
    const style = {
      '--montage-start': startMs,
      '--montage-length': endMs - startMs
    } as CSSProperties;
    if (place.error === null)
      return <div key={place.id} className="montage-held" style={style} aria-hidden="true" />;
    return (
      <div
        key={place.id}
        className="montage-held is-failed"
        style={style}
        role="group"
        aria-label={place.error}
        title={place.error}
        // The lane under it moves the playhead and starts a selection.
        onPointerDown={event => event.stopPropagation()}
      >
        <TriangleAlert {...glyph} />
        <IconButton size="sm" variant="ghost" label={t('retry')} onClick={() => onRetry(place)}>
          <RotateCcw {...glyph} />
        </IconButton>
        <IconButton
          size="sm"
          variant="ghost"
          label={t('insertsRemove')}
          onClick={() => onRemove(place.id)}
        >
          <X {...glyph} />
        </IconButton>
      </div>
    );
  });
}
