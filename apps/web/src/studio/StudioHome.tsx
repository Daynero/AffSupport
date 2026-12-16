import { Copy, Film, MoreHorizontal, Plus, Trash2 } from 'lucide-react';
import { useRef, useState } from 'react';
import { ICON_SIZE, ICON_STROKE } from '../components/icons';
import {
  Button,
  ConfirmDialog,
  DropdownMenu,
  EmptyState,
  IconButton,
  Link,
  Skeleton
} from '../components/ui/index';
import { formatMoment } from '../format';
import { useI18n } from '../i18n';
import { formatTimelineMs } from '../inserts/timeline';
import { internalLink } from '../lib/navigation';
import { useTile } from './media/hooks';
import type { MediaLibrary } from './montage/types';
import type { StudioProjectSummary } from './project/types';
import type { StudioTool } from './tools';

/**
 * The Studio's home: the person's projects as a quiet grid of frames, newest first, the way a
 * folder of work is drawn in Drive. A card is one link to its project; the menu on it carries
 * the two things done to a project from outside (copy, delete).
 */

interface HomeProps {
  tools: readonly StudioTool[];
  /** Null while the list is being read. */
  projects: readonly StudioProjectSummary[] | null;
  media: MediaLibrary;
  /** What each working project is doing, by id; shown in place of the date. */
  work: ReadonlyMap<string, string>;
  routeFor: (tool: string, project: string) => string;
  onCreate: (tool: StudioTool) => void;
  onDuplicate: (project: StudioProjectSummary) => void;
  onRemove: (project: StudioProjectSummary) => void;
}

export function StudioHome({
  tools,
  projects,
  media,
  work,
  routeFor,
  onCreate,
  onDuplicate,
  onRemove
}: HomeProps) {
  const { t } = useI18n();
  const [removing, setRemoving] = useState<StudioProjectSummary | null>(null);
  const [toolsOpen, setToolsOpen] = useState(false);
  const toolsAnchor = useRef<HTMLDivElement>(null);
  const single = tools.length === 1 ? tools[0] : null;

  const newButton = single ? (
    <Button
      variant="primary"
      leading={<Plus size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />}
      onClick={() => onCreate(single)}
    >
      {t('studioNew')}
    </Button>
  ) : (
    <div ref={toolsAnchor} className="studio-home-new">
      <Button
        variant="primary"
        leading={<Plus size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />}
        aria-haspopup="menu"
        aria-expanded={toolsOpen}
        onClick={() => setToolsOpen(open => !open)}
      >
        {t('studioNew')}
      </Button>
      <DropdownMenu
        open={toolsOpen}
        onClose={() => setToolsOpen(false)}
        anchor={toolsAnchor}
        label={t('studioNew')}
        items={tools.map(tool => ({
          id: tool.id,
          label: t(tool.title),
          icon: <tool.icon size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />,
          onSelect: () => onCreate(tool)
        }))}
      />
    </div>
  );

  if (projects && projects.length === 0)
    return (
      <EmptyState
        icon={<Film size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />}
        title={t('studioHomeEmpty')}
        action={newButton}
      />
    );

  return (
    <div className="studio-home">
      <div className="team-panel-heading studio-home-heading">
        <h2>{t('studioTitle')}</h2>
        {projects && newButton}
      </div>
      {projects ? (
        <ul className="studio-projects">
          {projects.map(project => (
            <ProjectCard
              key={project.id}
              project={project}
              tool={tools.find(tool => tool.id === project.tool) ?? tools[0]}
              media={media}
              working={work.get(project.id) ?? ''}
              href={routeFor(project.tool, project.id)}
              onDuplicate={() => onDuplicate(project)}
              onRemove={() => setRemoving(project)}
            />
          ))}
        </ul>
      ) : (
        <Skeleton
          className="studio-projects studio-projects-loading"
          shape="tile"
          count={6}
          label={t('loading')}
        />
      )}
      <ConfirmDialog
        open={removing !== null}
        title={t('studioDeleteTitle', { name: removing?.name ?? '' })}
        body={t('studioDeleteBody')}
        confirmLabel={t('remove')}
        cancelLabel={t('cancel')}
        onCancel={() => setRemoving(null)}
        onConfirm={() => {
          if (removing) onRemove(removing);
          setRemoving(null);
        }}
      />
    </div>
  );
}

function ProjectCard({
  project,
  tool,
  media,
  working,
  href,
  onDuplicate,
  onRemove
}: {
  project: StudioProjectSummary;
  tool: StudioTool | undefined;
  media: MediaLibrary;
  working: string;
  href: string;
  onDuplicate: () => void;
  onRemove: () => void;
}) {
  const { t, language } = useI18n();
  const picture = useTile(media, project.cover);
  const [menuOpen, setMenuOpen] = useState(false);
  const anchor = useRef<HTMLDivElement>(null);
  const Icon = tool?.icon ?? Film;
  const label = t('studioProjectMenu', { name: project.name });

  return (
    <li className="studio-project">
      <div className="studio-project-frame">
        {picture ? (
          <img src={picture} alt="" draggable={false} />
        ) : (
          <Icon size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
        )}
        {project.durationMs !== null && (
          <span className="montage-tile-length">{formatTimelineMs(project.durationMs)}</span>
        )}
      </div>
      <div className="studio-project-caption">
        <Link
          className="studio-project-link"
          href={href}
          onClick={event => internalLink(event, href)}
        >
          {project.name}
        </Link>
        <span className="studio-project-meta">
          {working || formatMoment(project.updatedAt, language)}
        </span>
      </div>
      <div ref={anchor} className="studio-project-actions">
        <IconButton
          size="sm"
          variant="ghost"
          label={label}
          title=""
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          onClick={() => setMenuOpen(open => !open)}
        >
          <MoreHorizontal size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
        </IconButton>
        <DropdownMenu
          open={menuOpen}
          onClose={() => setMenuOpen(false)}
          anchor={anchor}
          label={label}
          items={[
            {
              id: 'duplicate',
              label: t('quickCatalogDuplicate'),
              icon: <Copy size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />,
              onSelect: onDuplicate
            },
            {
              id: 'remove',
              label: t('remove'),
              icon: <Trash2 size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />,
              onSelect: onRemove
            }
          ]}
        />
      </div>
    </li>
  );
}
