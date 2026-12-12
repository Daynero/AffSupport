/**
 * A file's or folder's tags where it is shown (081): chips on one line, and — for whoever may
 * edit — the same chips (or, with none yet, a quiet tag button) opening the tag menu there.
 */

import { Suspense, lazy, useRef, useState, type RefObject, type SyntheticEvent } from 'react';
import { Tags } from 'lucide-react';
import { ICON_STROKE } from '../../components/icons';
import { Button, IconButton, Popover } from '../../components/ui/index';
import { useI18n } from '../../i18n';
import { MaterialTagList, SHOWN_TAGS, useCarriedTags } from './MaterialTagChips';
import type { TagTarget } from './materialTagStore';

/* The menu is asked for at the first press: most screens only ever read the chips. */
const MaterialTagMenu = lazy(() =>
  import('./MaterialTagMenu').then(module => ({ default: module.MaterialTagMenu }))
);

/** The tag menu in its popover, shared by the row's tags and the selection bar's act. */
export function TagMenuPopover({
  open,
  onClose,
  anchor,
  label,
  frequent,
  teamId,
  targets
}: {
  open: boolean;
  onClose: () => void;
  anchor: RefObject<HTMLElement | null>;
  label: string;
  frequent?: boolean;
  teamId: string;
  targets: readonly TagTarget[];
}) {
  return (
    <Popover
      open={open}
      onClose={onClose}
      anchor={anchor}
      placement="bottom-start"
      {...(frequent ? { frequent } : {})}
      label={label}
      className="team-task-label-menu-popover"
    >
      <Suspense fallback={null}>
        <MaterialTagMenu teamId={teamId} targets={targets} />
      </Suspense>
    </Popover>
  );
}

/* The row or tile underneath selects, opens, drags and takes the keyboard: none of that is
   meant by a press on its tags or in the menu they open. Escape still reaches the menu. */
const hold = (event: SyntheticEvent) => event.stopPropagation();

/* A press that starts in the menu (portalled, yet a child to React) must not start the row's
   gestures; one on the trigger travels on, or other open menus would never hear of it. */
const holdPortalled = (event: SyntheticEvent<HTMLElement>) => {
  if (!event.currentTarget.contains(event.target as Node)) event.stopPropagation();
};

export function MaterialTags({
  teamId,
  material,
  labels,
  canEdit = false,
  limit = SHOWN_TAGS,
  className
}: {
  teamId: string;
  material: { id: string; name: string };
  labels?: readonly string[] | undefined;
  canEdit?: boolean;
  limit?: number;
  className?: string;
}) {
  const { t } = useI18n();
  const carried = useCarriedTags(teamId, material.id, labels);
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLSpanElement>(null);
  const chips = <MaterialTagList labels={carried} limit={limit} />;
  if (!canEdit) {
    return carried.length === 0 ? null : (
      <span className={`team-material-tags-slot${className ? ` ${className}` : ''}`}>{chips}</span>
    );
  }
  const name = t('materialTagsOf', { name: material.name });
  return (
    <span
      ref={root}
      className={`team-material-tags-slot${className ? ` ${className}` : ''}`}
      onClick={hold}
      onDoubleClick={hold}
      onMouseDown={holdPortalled}
      onPointerDown={holdPortalled}
      onKeyDown={event => {
        if (event.key !== 'Escape') event.stopPropagation();
      }}
    >
      {carried.length > 0 ? (
        <Button
          variant="ghost"
          size="xs"
          className="team-material-tags-trigger"
          aria-label={`${name} — ${carried.map(label => label.name).join(', ')}`}
          aria-haspopup="dialog"
          aria-expanded={open}
          onClick={() => setOpen(value => !value)}
        >
          {chips}
        </Button>
      ) : (
        <IconButton
          size="xs"
          variant="ghost"
          className="team-material-tags-add"
          label={name}
          title={t('teamTaskTagsLabel')}
          aria-haspopup="dialog"
          aria-expanded={open}
          onClick={() => setOpen(value => !value)}
        >
          <Tags size={14} strokeWidth={ICON_STROKE} aria-hidden="true" />
        </IconButton>
      )}
      <TagMenuPopover
        open={open}
        onClose={() => setOpen(false)}
        anchor={root}
        label={name}
        frequent
        teamId={teamId}
        targets={[{ id: material.id, labels }]}
      />
    </span>
  );
}
