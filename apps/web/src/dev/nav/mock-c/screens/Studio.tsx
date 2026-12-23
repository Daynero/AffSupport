import { Clapperboard, Plus } from 'lucide-react';
import { useId, useState } from 'react';
import { Button, FormField, Input, Progress, Select } from '../../../../components/ui';
import { ICON_SIZE, ICON_STROKE } from '../../../../components/icons';
import type { ProtoNav } from '../../model';
import { PageBar } from '../../shared/index';
import { closeOver, NEW } from '../nav';
import { count, FormModal, Nothing, PlaceLink, toneOf } from '../parts';
import { changeSpace, newId, record, useSpaceData } from '../store';
import type { MontageItem } from '../store';

const videosWord = (value: number) => count(value, 'відео', 'відео', 'відео');

function NewMontage({ nav }: { nav: ProtoNav }) {
  const id = useId();
  const [name, setName] = useState('');
  const [videos, setVideos] = useState('6');
  return (
    <FormModal
      title="Новий монтаж"
      submit="Створити"
      disabled={!name.trim()}
      onClose={() => closeOver(nav)}
      onSubmit={() => {
        const item: MontageItem = { id: newId('m'), name: name.trim(), videos: Number(videos) };
        changeSpace(nav.spaceId, now => ({
          ...now,
          montages: [item, ...now.montages],
          ...record(now, `Новий монтаж «${item.name}»`)
        }));
        nav.to({ place: 'studio', sub: item.id }, true);
      }}
    >
      <FormField label="Назва" htmlFor={id}>
        <Input
          id={id}
          value={name}
          maxLength={60}
          onChange={event => setName(event.target.value)}
        />
      </FormField>
      <FormField label="Відео">
        <Select
          aria-label="Відео"
          value={videos}
          onChange={setVideos}
          options={['3', '6', '10', '15'].map(value => ({ value, label: value }))}
        />
      </FormField>
    </FormModal>
  );
}

const TRACK = ['Хук', 'Продукт', 'Відгук', 'Заклик'];

function MontagePage({ nav, item }: { nav: ProtoNav; item: MontageItem }) {
  const [clip, setClip] = useState(0);
  const running = item.progress !== undefined;
  return (
    <div className="np-place">
      <PageBar title={item.name}>
        <Button
          size="sm"
          color="primary"
          disabled={running}
          onClick={() =>
            changeSpace(nav.spaceId, now => ({
              ...now,
              montages: now.montages.map(other =>
                other.id === item.id ? { ...other, progress: 0 } : other
              )
            }))
          }
        >
          {running ? 'Збираємо…' : `Зібрати ${videosWord(item.videos)}`}
        </Button>
      </PageBar>
      <div className="np-page-body">
        <div className="np-c-montage">
          <div className="np-c-screen" data-tone={clip}>
            <Clapperboard size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
            <span>{TRACK[clip]}</span>
          </div>
          <Progress
            value={running ? Math.round(item.progress ?? 0) : 100}
            size="xs"
            label="Монтаж"
            color={running ? 'info' : 'success'}
          />
          <div className="np-c-track" role="group" aria-label="Кадри">
            {TRACK.map((name, index) => (
              <Button
                key={name}
                size="sm"
                variant={index === clip ? 'soft' : 'outline'}
                color={index === clip ? 'secondary' : 'neutral'}
                aria-pressed={index === clip}
                onClick={() => setClip(index)}
              >
                {name}
              </Button>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

export function Studio({ nav }: { nav: ProtoNav }) {
  const data = useSpaceData(nav.spaceId);
  const open = data.montages.find(item => item.id === nav.sub);
  if (open) return <MontagePage nav={nav} item={open} />;
  const create = (
    <Button
      size="sm"
      color="primary"
      leading={<Plus size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />}
      onClick={() => nav.go('studio', NEW)}
    >
      Новий монтаж
    </Button>
  );
  return (
    <div className="np-place">
      <PageBar title="Студія">{create}</PageBar>
      <div className="np-page-body">
        {data.montages.length === 0 ? (
          <Nothing icon={Clapperboard} title="Монтажів ще немає" action={create} />
        ) : (
          <ul className="np-c-files">
            {data.montages.map(item => (
              <li key={item.id} className="np-c-file">
                <PlaceLink nav={nav} place="studio" sub={item.id} className="np-c-file-link">
                  <span className="np-c-file-preview" data-tone={toneOf(item.id)}>
                    <Clapperboard size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
                  </span>
                  <span className="np-c-file-name">{item.name}</span>
                  <span className="np-c-file-sub">
                    {item.progress === undefined ? (
                      videosWord(item.videos)
                    ) : (
                      <Progress value={Math.round(item.progress)} size="xs" label="Монтаж" />
                    )}
                  </span>
                </PlaceLink>
              </li>
            ))}
          </ul>
        )}
      </div>
      {nav.sub === NEW && <NewMontage nav={nav} />}
    </div>
  );
}
