import { useId, type ComponentProps, type ReactNode } from 'react';
import { X } from 'lucide-react';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons';
import type { KnowledgePlaceId } from '@video-compressor/shared';
import { Button, IconButton, Modal } from '../../components/ui/index';
import { useI18n } from '../../i18n';
import './catalog-windows.css';

/**
 * The one frame of the manager's nested windows (091, wave 2b): history, recent changes, the
 * catalog's card, the settings of a selection. The title is a noun («History») or an action and
 * its object, with the × at its right; Escape closes it as it closes any dialog; the foot —
 * the one primary at the end, a quiet destructive action at the start — stays where it is while the
 * body scrolls; and the window never outgrows the manager it stands over.
 */
export function CatalogWindow({
  title,
  onClose,
  size = 'md',
  footer,
  initialFocus,
  closeDisabled = false,
  knowledgePlace,
  children
}: {
  title: string;
  onClose: () => void;
  size?: 'sm' | 'md' | 'lg';
  footer?: ReactNode;
  initialFocus?: string;
  /** While something is being saved: the × and Escape wait, rather than do nothing unseen. */
  closeDisabled?: boolean;
  /** The place of the knowledge layer this window stands on. */
  knowledgePlace?: KnowledgePlaceId;
  children: ReactNode;
}) {
  const { t } = useI18n();
  return (
    <Modal
      nested
      title={title}
      size={size}
      className="catalog-window"
      knowledgePlace={knowledgePlace}
      onClose={onClose}
      closeOnEscape={!closeDisabled}
      initialFocus={initialFocus}
      footer={footer}
      headerAction={
        <IconButton
          variant="ghost"
          size="sm"
          label={t('catalogUpdaterClose')}
          disabled={closeDisabled}
          onClick={onClose}
        >
          <X size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
        </IconButton>
      }
    >
      {children}
    </Modal>
  );
}

/**
 * A button that says why it waits, in the way the row's word does: a tooltip for the mouse, the
 * same words for a reader (`aria-describedby`) — never a paragraph on the page.
 */
export function ReasonButton({
  reason,
  ...props
}: ComponentProps<typeof Button> & { reason?: string }) {
  const id = useId();
  return (
    <>
      <Button {...props} title={reason} aria-describedby={reason ? id : undefined} />
      {reason && (
        <span id={id} className="sr-only">
          {reason}
        </span>
      )}
    </>
  );
}
