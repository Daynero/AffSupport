import { useState } from 'react';
import {
  FileAudio,
  FilePlay,
  Folder,
  FolderPlus,
  HardDrive,
  ListChecks,
  Trash2,
  Upload
} from 'lucide-react';
import { Button, IconButton, Modal, Progress, Tree } from '../../../../components/ui';
import { ICON_SIZE, ICON_STROKE } from '../../../../components/icons';
import type { ProtoNav } from '../../model';
import { ALL_FILES } from '../../shared/mock-content';
import { PageBar } from '../../shared/index';
import { addFiles, fileSub, pickFiles, readFileSub, sizeOf, trashFile } from '../files';
import { closeOver, NEW } from '../nav';
import { Facts, NameModal, Nothing, PlaceLink, toneOf } from '../parts';
import { ScreenTransition } from '../ScreenTransition';
import type { Move } from '../ScreenTransition';
import { changeSpace, planOf, usedGb, usedShare, useSpaceData } from '../store';
import type { FileItem } from '../store';
import { gb } from '../text';

const ROOT = 'root';
const NONE_OPEN: ReadonlySet<string> = new Set();

function FileIcon({ name }: { name: string }) {
  const Icon = /\.(mp3|wav|m4a)$/i.test(name) ? FileAudio : FilePlay;
  return <Icon size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />;
}

function FileCard({ nav, file }: { nav: ProtoNav; file: FileItem }) {
  return (
    <li className="np-c-file">
      <PlaceLink nav={nav} place="explorer" sub={fileSub(file)} className="np-c-file-link">
        <span className="np-c-file-preview" data-tone={toneOf(file.id)}>
          <FileIcon name={file.name} />
        </span>
        <span className="np-c-file-name">{file.name}</span>
        <span className="np-c-file-sub">
          {file.uploading === undefined ? (
            <>
              {sizeOf(file.mb)} · {file.when}
            </>
          ) : (
            <Progress value={Math.round(file.uploading)} size="xs" label="Завантаження" />
          )}
        </span>
      </PlaceLink>
      <span className="np-c-file-tool">
        <IconButton label={`У кошик: ${file.name}`} size="sm" onClick={() => trashFile(nav, file)}>
          <Trash2 size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
        </IconButton>
      </span>
    </li>
  );
}

function FileModal({ nav, file }: { nav: ProtoNav; file: FileItem }) {
  const close = () => closeOver(nav, file.folder);
  return (
    <Modal
      open
      size="md"
      title={file.name}
      onClose={close}
      footer={
        <>
          <Button
            variant="ghost"
            leading={<Trash2 size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />}
            onClick={() => {
              close();
              trashFile(nav, file);
            }}
          >
            У кошик
          </Button>
          <Button
            color="primary"
            leading={<ListChecks size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />}
            onClick={() => nav.go('tasks', `${NEW}:${file.id}`)}
          >
            Створити завдання
          </Button>
        </>
      }
    >
      <div className="np-c-viewer" data-tone={toneOf(file.id)}>
        <FileIcon name={file.name} />
      </div>
      <Facts
        items={[
          ['Папка', file.folder ?? ALL_FILES],
          ['Розмір', sizeOf(file.mb)],
          ['Змінено', file.when],
          ['У запусках', String(file.runs)]
        ]}
      />
    </Modal>
  );
}

function FolderScreen({
  nav,
  folder,
  onNewFolder
}: {
  nav: ProtoNav;
  folder: string | null;
  onNewFolder: () => void;
}) {
  const data = useSpaceData(nav.spaceId);
  const files = data.files.filter(file => file.folder === folder);
  const folders = folder === null ? data.folders : [];
  const [over, setOver] = useState(false);
  const upload = (
    <Button
      size="sm"
      color="primary"
      leading={<Upload size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />}
      onClick={() => pickFiles(nav.spaceId, folder)}
    >
      Завантажити
    </Button>
  );
  return (
    <div
      className="np-place"
      data-drop={over ? 'true' : undefined}
      onDragOver={event => {
        if (!event.dataTransfer.types.includes('Files')) return;
        event.preventDefault();
        setOver(true);
      }}
      onDragLeave={event => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(false);
      }}
      onDrop={event => {
        if (!event.dataTransfer.types.includes('Files')) return;
        event.preventDefault();
        setOver(false);
        addFiles(nav.spaceId, folder, event.dataTransfer.files);
      }}
    >
      <PageBar title={folder ?? ALL_FILES}>
        {folder === null && (
          <Button
            size="sm"
            variant="outline"
            leading={<FolderPlus size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />}
            onClick={onNewFolder}
          >
            Нова папка
          </Button>
        )}
        {upload}
      </PageBar>
      <div className="np-page-body">
        {folders.length > 0 && (
          <ul className="np-folder-grid">
            {folders.map(name => (
              <li key={name}>
                <PlaceLink nav={nav} place="explorer" sub={name} className="np-folder">
                  <Folder size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
                  <span className="np-folder-name">{name}</span>
                  <span className="np-row-hint">
                    {data.files.filter(file => file.folder === name).length}
                  </span>
                </PlaceLink>
              </li>
            ))}
          </ul>
        )}
        {files.length > 0 && (
          <ul className="np-c-files">
            {files.map(file => (
              <FileCard key={file.id} nav={nav} file={file} />
            ))}
          </ul>
        )}
        {files.length + folders.length === 0 && (
          <Nothing
            icon={folder === null ? Upload : Folder}
            title={folder === null ? 'Файлів ще немає' : 'Папка порожня'}
            action={upload}
          />
        )}
      </div>
    </div>
  );
}

export function Explorer({ nav, move }: { nav: ProtoNav; move: Move }) {
  const data = useSpaceData(nav.spaceId);
  const read = readFileSub(nav.sub);
  const folder = read.folder && data.folders.includes(read.folder) ? read.folder : null;
  const file = data.files.find(item => item.id === read.fileId);
  const [naming, setNaming] = useState(false);
  const share = usedShare(data);
  return (
    <div className="np-place np-explorer">
      <aside className="np-explorer-side">
        <div className="np-explorer-tree">
          <Tree
            label="Папки"
            expandedIds={NONE_OPEN}
            onToggle={() => undefined}
            selectedId={folder ?? ROOT}
            onSelect={id => nav.go('explorer', id === ROOT ? null : id)}
            nodes={[
              {
                id: ROOT,
                label: ALL_FILES,
                icon: <HardDrive size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
              },
              ...data.folders.map(name => ({
                id: name,
                label: name,
                icon: <Folder size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
              }))
            ]}
          />
        </div>
        <PlaceLink nav={nav} place="trash" className="np-row np-explorer-trash">
          <span className="np-row-lead">
            <Trash2 size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
          </span>
          <span className="np-row-label">Кошик</span>
          <span className="np-row-hint">{data.trash.length}</span>
        </PlaceLink>
        <PlaceLink nav={nav} place="storage" className="np-explorer-storage">
          <Progress
            value={share}
            size="xs"
            label="Сховище"
            color={share >= 85 ? 'warning' : undefined}
          />
          <span className="np-explorer-storage-text">
            {gb(usedGb(data))} з {planOf(data).gb} ГБ
          </span>
        </PlaceLink>
      </aside>
      <ScreenTransition
        screenKey={folder ?? ROOT}
        scope={`${nav.spaceId}|explorer`}
        move={move}
        className="np-explorer-main"
      >
        <FolderScreen nav={nav} folder={folder} onNewFolder={() => setNaming(true)} />
      </ScreenTransition>
      {file && <FileModal nav={nav} file={file} />}
      {naming && (
        <NameModal
          title="Нова папка"
          submit="Створити"
          taken={data.folders}
          onClose={() => setNaming(false)}
          onSubmit={name => {
            // A colon parts a folder from its file in the address.
            const clean = name.replaceAll(':', ' ').trim();
            setNaming(false);
            if (!clean) return;
            if (!data.folders.includes(clean)) {
              changeSpace(nav.spaceId, now => ({ ...now, folders: [...now.folders, clean] }));
            }
            nav.go('explorer', clean);
          }}
        />
      )}
    </div>
  );
}
