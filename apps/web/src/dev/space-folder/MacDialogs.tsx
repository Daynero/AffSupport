import { X } from 'lucide-react';
import { useEffect, useId, useRef } from 'react';
import { ICON_STROKE } from '../../components/icons';
import { SotyMark } from '../../components/SotyLogo';
import { Button, IconButton, useDialogBehaviour } from '../../components/ui/index';
import type { Answer, Ask } from './finder-model';
import type { Notice } from './model';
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
      >
        <SotyMark size={48} />
        <p id={said}>{ask.text}</p>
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
        {notice.detail && <span>{notice.detail}</span>}
      </span>
      {notice.action && (
        <Button size="sm" className="sf-mac-button" variant="soft" color="neutral" onClick={onAct}>
          {notice.action.label}
        </Button>
      )}
      <IconButton label="Закрити" title="" size="xs" onClick={onClose}>
        <X size={14} strokeWidth={ICON_STROKE} aria-hidden="true" />
      </IconButton>
    </li>
  );
}

/** Notifications of the Mac, in the corner where macOS puts them. */
export function MacNotices({
  notices,
  still,
  onAct,
  onClose
}: {
  notices: readonly Notice[];
  still: boolean;
  onAct: (notice: Notice) => void;
  onClose: (id: string) => void;
}) {
  const { items, leaving } = useLeaving(notices, '--motion-base');
  return (
    <ul className="sf-notices sf-mac" aria-live="polite">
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
