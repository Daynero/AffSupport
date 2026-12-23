import { useId, useState } from 'react';
import { ListChecks, Plus } from 'lucide-react';
import {
  Button,
  Chip,
  Drawer,
  FormField,
  Input,
  SegmentedControl,
  Select
} from '../../../../components/ui';
import { ICON_SIZE, ICON_STROKE } from '../../../../components/icons';
import { ME } from '../../model';
import type { ProtoNav } from '../../model';
import { PageBar, PersonAvatar } from '../../shared/index';
import { fileSub } from '../files';
import { closeOver, NEW } from '../nav';
import { Facts, FormModal, Nothing, PlaceLink } from '../parts';
import { changeSpace, memberPerson, newId, record, useSpaceData } from '../store';
import type { SpaceData, TaskColumn, TaskItem } from '../store';
import { say } from '../toast';

const COLUMNS: ReadonlyArray<{ id: TaskColumn; label: string }> = [
  { id: 'todo', label: 'До роботи' },
  { id: 'doing', label: 'У роботі' },
  { id: 'done', label: 'Готово' }
];

function peopleOf(data: SpaceData) {
  return data.members.filter(member => !member.email).map(memberPerson);
}

function patchTask(spaceId: string, id: string, patch: Partial<TaskItem>): void {
  changeSpace(spaceId, data => ({
    ...data,
    tasks: data.tasks.map(task => (task.id === id ? { ...task, ...patch } : task))
  }));
}

function NewTask({ nav, data, fileId }: { nav: ProtoNav; data: SpaceData; fileId?: string }) {
  const id = useId();
  const file = data.files.find(item => item.id === fileId);
  const [title, setTitle] = useState('');
  const [assignee, setAssignee] = useState(ME.id);
  return (
    <FormModal
      title="Нове завдання"
      submit="Створити"
      disabled={!title.trim()}
      onClose={() => closeOver(nav)}
      onSubmit={() => {
        const task: TaskItem = {
          id: newId('t'),
          title: title.trim(),
          assignee,
          tag: data.tags.tasks?.[0] ?? 'Завдання',
          column: 'todo',
          file: file?.id
        };
        changeSpace(nav.spaceId, now => ({
          ...now,
          tasks: [task, ...now.tasks],
          ...record(now, `Нове завдання «${task.title}»`)
        }));
        closeOver(nav);
      }}
    >
      <FormField label="Що зробити" htmlFor={id}>
        <Input
          id={id}
          value={title}
          maxLength={80}
          onChange={event => setTitle(event.target.value)}
        />
      </FormField>
      <FormField label="Виконавець">
        <Select
          aria-label="Виконавець"
          value={assignee}
          onChange={setAssignee}
          options={peopleOf(data).map(person => ({ value: person.id, label: person.name }))}
        />
      </FormField>
      {file && <Facts items={[['Файл', file.name]]} />}
    </FormModal>
  );
}

function TaskDrawer({ nav, data, task }: { nav: ProtoNav; data: SpaceData; task: TaskItem }) {
  const { spaceId } = nav;
  const file = data.files.find(item => item.id === task.file);
  return (
    <Drawer
      open
      side="right"
      size="sm"
      title={task.title}
      onClose={() => closeOver(nav)}
      footer={
        <Button
          variant="ghost"
          onClick={() => {
            closeOver(nav);
            changeSpace(spaceId, now => ({
              ...now,
              tasks: now.tasks.filter(item => item.id !== task.id)
            }));
            say('Завдання видалено', () =>
              changeSpace(spaceId, now => ({ ...now, tasks: [task, ...now.tasks] }))
            );
          }}
        >
          Видалити
        </Button>
      }
    >
      <div className="np-fields">
        <FormField label="Стан">
          <SegmentedControl<TaskColumn>
            label="Стан"
            size="sm"
            value={task.column}
            onChange={column => patchTask(spaceId, task.id, { column })}
            options={COLUMNS.map(column => ({ value: column.id, label: column.label }))}
          />
        </FormField>
        <FormField label="Виконавець">
          <Select
            aria-label="Виконавець"
            value={task.assignee}
            onChange={assignee => patchTask(spaceId, task.id, { assignee })}
            options={peopleOf(data).map(person => ({ value: person.id, label: person.name }))}
          />
        </FormField>
        <Facts
          items={[
            ['Тег', task.tag],
            ...(file
              ? [
                  [
                    'Файл',
                    <PlaceLink
                      key="file"
                      nav={nav}
                      place="explorer"
                      sub={fileSub(file)}
                      className="np-c-link"
                    >
                      {file.name}
                    </PlaceLink>
                  ] as const
                ]
              : [])
          ]}
        />
      </div>
    </Drawer>
  );
}

export function Tasks({ nav }: { nav: ProtoNav }) {
  const data = useSpaceData(nav.spaceId);
  const open = data.tasks.find(task => task.id === nav.sub);
  const making = nav.sub === NEW || nav.sub?.startsWith(`${NEW}:`);
  const create = (
    <Button
      size="sm"
      color="primary"
      leading={<Plus size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />}
      onClick={() => nav.go('tasks', NEW)}
    >
      Нове завдання
    </Button>
  );
  return (
    <div className="np-place">
      <PageBar title="Завдання">{create}</PageBar>
      <div className="np-page-body">
        {data.tasks.length === 0 ? (
          <Nothing icon={ListChecks} title="Завдань ще немає" action={create} />
        ) : (
          <div className="np-board">
            {COLUMNS.map(column => {
              const tasks = data.tasks.filter(task => task.column === column.id);
              return (
                <section key={column.id} aria-labelledby={`np-c-col-${column.id}`}>
                  <h2 className="np-board-title" id={`np-c-col-${column.id}`}>
                    {column.label}
                    <span className="np-row-hint">{tasks.length}</span>
                  </h2>
                  <ul className="np-board-list">
                    {tasks.map(task => {
                      const member = data.members.find(item => item.id === task.assignee);
                      return (
                        <li key={task.id}>
                          <PlaceLink nav={nav} place="tasks" sub={task.id} className="np-c-task">
                            <span className="np-task-title">{task.title}</span>
                            <span className="np-task-foot">
                              <Chip size="xs">{task.tag}</Chip>
                              {member && <PersonAvatar person={memberPerson(member)} size="sm" />}
                            </span>
                          </PlaceLink>
                        </li>
                      );
                    })}
                  </ul>
                </section>
              );
            })}
          </div>
        )}
      </div>
      {making && <NewTask nav={nav} data={data} fileId={nav.sub?.split(':')[1]} />}
      {open && <TaskDrawer nav={nav} data={data} task={open} />}
    </div>
  );
}
