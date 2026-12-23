import { ArrowLeft, ArrowRight, X } from 'lucide-react';
import type { ReactNode } from 'react';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons';
import { SotyMark } from '../../components/SotyLogo';
import { Button, FileName, IconButton, Modal } from '../../components/ui/index';
import { shownName, type Entry } from './finder-model';
import { KindIcon } from './FinderWindow';
import type { World } from './model';
import { fileSize } from './words';

/* Places of Soty this story leads to. They exist in the product already, so here they are only
   named (dev only). */

const glyph = { size: ICON_SIZE, strokeWidth: ICON_STROKE, 'aria-hidden': true } as const;

function said({ view, opened }: World): { mark: ReactNode; title: string; back: string } {
  const back = 'Назад до файлів';
  if (view === 'signed-out')
    return { mark: <SotyMark size={56} />, title: 'Ви вийшли із Soty', back: 'Увійти' };
  if (view === 'storage') return { mark: <SotyMark size={56} />, title: 'Пам’ять простору', back };
  const name = opened ? shownName(opened) : '';
  return {
    mark: <KindIcon kind={opened?.kind ?? 'video'} size={56} />,
    title: view === 'catalog' ? `Каталог „${name}“` : name,
    back
  };
}

export function StubPage({ world, onBack }: { world: World; onBack: () => void }) {
  const { mark, title, back } = said(world);
  const out = world.view === 'signed-out';
  return (
    <section className="sf-stub" key={title}>
      {mark}
      <h2>{title}</h2>
      <Button
        variant={out ? 'solid' : 'outline'}
        color={out ? 'primary' : 'neutral'}
        leading={out ? undefined : <ArrowLeft {...glyph} />}
        onClick={onBack}
      >
        {back}
      </Button>
    </section>
  );
}

function Version({ label, entry }: { label: string; entry: Entry }) {
  return (
    <div className="sf-version">
      <span>{label}</span>
      <KindIcon kind={entry.kind} size={32} />
      <FileName name={entry.name} />
      <span>{fileSize(entry.size)}</span>
    </div>
  );
}

/** Stands for the window the product has: the catalogue's video beside the one to replace it. */
export function VideoSwapStub({
  pair,
  nested,
  onClose,
  onSwap
}: {
  pair: { next: Entry; was: Entry } | null;
  /** Raised over the folder's window. */
  nested: boolean;
  onClose: () => void;
  onSwap: () => void;
}) {
  return (
    <Modal
      open={pair !== null}
      onClose={onClose}
      title="Підмінити відео"
      size="md"
      nested={nested}
      className="sf-swap-window"
      headerAction={
        <IconButton label="Закрити" title="" size="sm" onClick={onClose}>
          <X {...glyph} />
        </IconButton>
      }
      footer={
        <>
          <Button variant="ghost" color="neutral" onClick={onClose}>
            Відмовитись
          </Button>
          <Button onClick={onSwap}>Замінити</Button>
        </>
      }
    >
      {pair && (
        <>
          <span className="sf-swap-catalog">
            <SotyMark size={16} />
            {pair.was.heldBy}
          </span>
          <div className="sf-versions">
            <Version label="Було" entry={pair.was} />
            <ArrowRight {...glyph} />
            <Version label="Стало" entry={pair.next} />
          </div>
        </>
      )}
    </Modal>
  );
}
