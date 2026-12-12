/** «Теги» for everything checked at once (081): one act on the selection bar, one menu. */

import { useRef, useState } from 'react';
import { Tags } from 'lucide-react';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons';
import { Button } from '../../components/ui/index';
import { useI18n } from '../../i18n';
import { TagMenuPopover } from './MaterialTags';
import type { TagTarget } from './materialTagStore';

export function SelectionTags({
  teamId,
  targets
}: {
  teamId: string;
  targets: readonly TagTarget[];
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLSpanElement>(null);
  return (
    /* The bar's own arrow keys must not walk away from the menu's search and list. */
    <span
      ref={anchor}
      onKeyDown={event => {
        if (open && event.key !== 'Escape') event.stopPropagation();
      }}
    >
      <Button
        size="sm"
        variant="ghost"
        color="neutral"
        className="team-explorer-selection-act"
        aria-label={t('teamTaskTagsLabel')}
        aria-haspopup="dialog"
        aria-expanded={open}
        leading={<Tags size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />}
        onClick={() => setOpen(value => !value)}
      >
        <span className="team-explorer-selection-act-label ui-selection-act-label">
          {t('teamTaskTagsLabel')}
        </span>
      </Button>
      <TagMenuPopover
        open={open}
        onClose={() => setOpen(false)}
        anchor={anchor}
        label={t('teamTaskTagsLabel')}
        teamId={teamId}
        targets={targets}
      />
    </span>
  );
}
