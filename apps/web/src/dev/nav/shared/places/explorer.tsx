import { useRef, useState } from 'react';
import {
  Clapperboard,
  Film,
  Folder,
  FolderOpen,
  Ellipsis,
  Rocket,
  ListChecks,
  Trash2
} from 'lucide-react';
import { followInApp, useProtoNav } from '../../model';
import type { ProtoNav } from '../../model';
import {
  Button,
  DropdownMenu,
  IconButton,
  Progress,
  SearchField,
  Tree
} from '../../../../components/ui';
import type { TreeNode } from '../../../../components/ui';
import { ICON_SIZE, ICON_STROKE } from '../../../../components/icons';
import { PageBar } from '../menu';
import { ALL_FILES, FOLDERS, VIDEOS, formatGb } from '../mock-content';
import { PageBody } from './parts';

const PREVIEW_TONES = ['secondary', 'primary', 'info', 'success', 'warning'] as const;

function VideoCard({
  index,
  video,
  nav
}: {
  index: number;
  video: (typeof VIDEOS)[number];
  nav: ProtoNav;
}) {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const tone = PREVIEW_TONES[index % PREVIEW_TONES.length] ?? 'secondary';
  return (
    <article className="np-video">
      <div className={`np-video-preview np-tone-${tone}`}>
        <Film size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
      </div>
      <div className="np-video-meta">
        <div className="np-video-copy">
          <div className="np-video-name">{video.name}</div>
          <div className="np-video-sub">
            {video.size} · {video.runs}{' '}
            {video.runs === 1 ? 'запуск' : video.runs < 5 ? 'запуски' : 'запусків'}
          </div>
        </div>
        <IconButton
          ref={anchor}
          label={`Дії для ${video.name}`}
          variant="ghost"
          size="sm"
          onClick={() => setOpen(value => !value)}
        >
          <Ellipsis size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
        </IconButton>
        <DropdownMenu
          open={open}
          onClose={() => setOpen(false)}
          anchor={anchor}
          label={`Дії для ${video.name}`}
          items={[
            {
              id: 'studio',
              label: 'Монтаж у Студії',
              icon: <Clapperboard size={ICON_SIZE} strokeWidth={ICON_STROKE} />,
              onSelect: () => nav.go('studio')
            },
            {
              id: 'launches',
              label: 'Запустити',
              icon: <Rocket size={ICON_SIZE} strokeWidth={ICON_STROKE} />,
              onSelect: () => nav.go('launches')
            },
            {
              id: 'tasks',
              label: 'У завдання',
              icon: <ListChecks size={ICON_SIZE} strokeWidth={ICON_STROKE} />,
              onSelect: () => nav.go('tasks')
            }
          ]}
        />
      </div>
    </article>
  );
}

export function ExplorerPlace({ sub, folders = true }: { sub: string | null; folders?: boolean }) {
  const nav = useProtoNav();
  const [search, setSearch] = useState('');
  const folder = FOLDERS.find(item => item.name === sub)?.name ?? null;
  const title = folder ?? ALL_FILES;
  const nodes: TreeNode[] = [
    {
      id: ALL_FILES,
      label: ALL_FILES,
      icon: <FolderOpen size={ICON_SIZE} strokeWidth={ICON_STROKE} />
    },
    ...FOLDERS.map(item => ({
      id: item.name,
      label: item.name,
      icon: <Folder size={ICON_SIZE} strokeWidth={ICON_STROKE} />,
      meta: item.count
    }))
  ];
  const videos = VIDEOS.filter(video =>
    video.name.toLowerCase().includes(search.trim().toLowerCase())
  );
  const share = Math.round((nav.space.usedGb / nav.space.limitGb) * 100);

  return (
    <div className="np-place np-explorer">
      {folders && (
        <aside className="np-explorer-side" aria-label="Теки">
          <div className="np-explorer-tree">
            <Tree
              label="Теки"
              nodes={nodes}
              expandedIds={new Set<string>()}
              selectedId={title}
              onToggle={() => {}}
              onSelect={id => (id === ALL_FILES ? nav.go('explorer') : nav.go('explorer', id))}
            />
          </div>
          <a
            className="np-row np-explorer-trash"
            href={nav.href('trash')}
            onClick={event => followInApp(event, () => nav.go('trash'))}
          >
            <span className="np-row-lead">
              <Trash2 size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
            </span>
            <span className="np-row-label">Кошик</span>
          </a>
          <a
            className="np-explorer-storage"
            href={nav.href('storage')}
            onClick={event => followInApp(event, () => nav.go('storage'))}
          >
            <Progress value={share} size="xs" label="Сховище" />
            <span className="np-explorer-storage-text">
              {formatGb(nav.space.usedGb)} з {nav.space.limitGb} ГБ
            </span>
          </a>
        </aside>
      )}
      <section className="np-explorer-main" aria-label={title}>
        <PageBar title={title}>
          <SearchField
            value={search}
            onChange={setSearch}
            placeholder="Пошук"
            aria-label="Пошук файлів"
            clearLabel="Очистити"
          />
          <Button variant="secondary">Нова папка</Button>
          <Button variant="primary">Завантажити</Button>
        </PageBar>
        <PageBody>
          {!folder && (
            <ul className="np-folder-grid">
              {FOLDERS.map(item => (
                <li key={item.name}>
                  <a
                    className="np-folder"
                    href={nav.href('explorer', item.name)}
                    onClick={event => followInApp(event, () => nav.go('explorer', item.name))}
                  >
                    <Folder size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
                    <span className="np-folder-name">{item.name}</span>
                    <span className="np-row-hint">{item.count}</span>
                  </a>
                </li>
              ))}
            </ul>
          )}
          <div className="np-video-grid">
            {videos.map((video, index) => (
              <VideoCard key={video.id} index={index} video={video} nav={nav} />
            ))}
          </div>
        </PageBody>
      </section>
    </div>
  );
}
