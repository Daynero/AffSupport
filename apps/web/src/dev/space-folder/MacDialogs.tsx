import { ChevronDown, X } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { ICON_STROKE } from '../../components/icons';
import { SotyMark } from '../../components/SotyLogo';
import { Button, DropdownMenu, IconButton, useDialogBehaviour } from '../../components/ui/index';
import { EntryName } from './EntryName';
import type { Answer, Ask } from './finder-model';
import type { Notice, World } from './model';
import { useLeaving, useLingering } from './motion';

/** macOS asks before a file leaves: one line, the safe answer in blue. */
function AskBox({
  ask,
  leaving,
  onAnswer
}: {
  ask: Ask;
  leaving: boolean;
  onAnswer: (answer: Answer) => void;
}) {
  const surface = useRef<HTMLDivElement>(null);
  const said = useId();
  const added = useId();
  useDialogBehaviour({
    surface,
    active: !leaving,
    onClose: () => onAnswer('cancel'),
    initialFocus: '[data-safe="true"]'
  });
  return (
    <div className="sf-ask-veil" data-leaving={leaving} inert={leaving}>
      <div
        className="sf-ask"
        ref={surface}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={said}
        aria-describedby={ask.more && added}
      >
        <SotyMark size={48} />
        <p id={said}>{ask.text}</p>
        {ask.more && (
          <div className="sf-ask-more" id={added}>
            {ask.more.map(line => (
              <p key={line}>{line}</p>
            ))}
          </div>
        )}
        <div className="sf-ask-answers">
          {ask.answers.map(answer => (
            <Button
              key={answer.id}
              className={`sf-mac-button${answer.quiet ? '' : ' is-safe'}`}
              variant="soft"
              color="neutral"
              data-safe={!answer.quiet}
              onClick={() => onAnswer(answer.id)}
            >
              {answer.label}
            </Button>
          ))}
        </div>
      </div>
    </div>
  );
}

export function MacAsk({ ask, onAnswer }: { ask: Ask | null; onAnswer: (answer: Answer) => void }) {
  const { shown, leaving } = useLingering(ask);
  return shown && <AskBox key={shown.text} ask={shown} leaving={leaving} onAnswer={onAnswer} />;
}

const NOTICE_MS = 14_000;

function NoticeCard({
  notice,
  leaving,
  still,
  onAct,
  onClose
}: {
  notice: Notice;
  leaving: boolean;
  still: boolean;
  onAct: () => void;
  onClose: () => void;
}) {
  const close = useRef(onClose);
  useEffect(() => {
    close.current = onClose;
  });
  useEffect(() => {
    if (still) return;
    const timer = window.setTimeout(() => close.current(), NOTICE_MS);
    return () => window.clearTimeout(timer);
  }, [still]);
  return (
    <li className="sf-notice" data-leaving={leaving} inert={leaving}>
      <SotyMark size={34} />
      <span className="sf-notice-said">
        <strong>{notice.text}</strong>
        {notice.detail && (
          <span>
            <EntryName name={notice.detail} />
          </span>
        )}
      </span>
      <Button size="sm" className="sf-mac-button" variant="soft" color="neutral" onClick={onAct}>
        {notice.action.label}
      </Button>
      <IconButton label="Закрити" title="" size="xs" onClick={onClose}>
        <X size={14} strokeWidth={ICON_STROKE} aria-hidden="true" />
      </IconButton>
    </li>
  );
}

/** macOS asks once whether Soty may send notifications: its own card, waiting for an answer. */
function PermissionCard({
  leaving,
  onAnswer
}: {
  leaving: boolean;
  onAnswer: (allowed: boolean) => void;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  return (
    <li className="sf-notice" data-leaving={leaving} inert={leaving}>
      <SotyMark size={34} />
      <span className="sf-notice-said">
        <strong>Сповіщення програми „Soty“</strong>
        <span>Сповіщення можуть містити банери, звуки та позначки на іконці</span>
      </span>
      <Button
        ref={trigger}
        size="sm"
        className="sf-mac-button"
        variant="soft"
        color="neutral"
        aria-haspopup="menu"
        aria-expanded={open}
        trailing={<ChevronDown size={14} strokeWidth={ICON_STROKE} aria-hidden="true" />}
        onClick={() => setOpen(!open)}
      >
        Опції
      </Button>
      <DropdownMenu
        open={open && !leaving}
        onClose={() => setOpen(false)}
        anchor={trigger}
        label="Сповіщення програми „Soty“"
        placement="bottom-end"
        className="sf-mac sf-mac-menu"
        items={[
          { id: 'allow', label: 'Дозволити', onSelect: () => onAnswer(true) },
          { id: 'deny', label: 'Не дозволяти', onSelect: () => onAnswer(false) }
        ]}
      />
    </li>
  );
}

/** Notifications of the Mac, in the corner where macOS puts them. */
export function MacNotices({
  permission,
  onPermission,
  notices,
  still,
  onAct,
  onClose
}: {
  permission: World['permission'];
  onPermission: (allowed: boolean) => void;
  notices: readonly Notice[];
  still: boolean;
  onAct: (notice: Notice) => void;
  onClose: (id: string) => void;
}) {
  // Without the permission nothing is drawn here: the same events wait in the folder's window.
  const drawn = permission === 'allowed' ? notices.filter(notice => !notice.quiet) : [];
  const { items, leaving } = useLeaving(drawn, '--motion-base');
  const asking = useLingering(permission === 'asking' ? true : null);
  return (
    <ul className="sf-notices sf-mac" aria-live="polite">
      {asking.shown && <PermissionCard leaving={asking.leaving} onAnswer={onPermission} />}
      {items.map(notice => (
        <NoticeCard
          key={notice.id}
          notice={notice}
          leaving={leaving.has(notice.id)}
          still={still}
          onAct={() => onAct(notice)}
          onClose={() => onClose(notice.id)}
        />
      ))}
    </ul>
  );
}
