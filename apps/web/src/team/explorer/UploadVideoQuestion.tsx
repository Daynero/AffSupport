import { useEffect, useId, useRef, useState } from 'react';
import { Film } from 'lucide-react';
import { Alert, Button } from '../../components/ui/index';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons';
import { useI18n } from '../../i18n';
import { lastVideoChoice, useTrimReadiness, type UploadVideoChoice } from './uploadVideoChoice';
import type { UploadVideoQuestion as Question } from './useUploadVideoQuestion';

/**
 * «Оригінал чи обрізати зашивку?» — asked once for a drop with videos in it (070, owner
 * 2026-11-24), over the list the files are landing in rather than in a window over the page:
 * the drop is the context, and a dialog would take the folder away to ask about it.
 *
 * It is asked every time (owner, 2026-12-30). The space's last answer stands first, highlighted
 * and with the focus, so Enter takes it again. Without Soty to cut, that answer is off and says
 * what turns it on. Esc calls the whole drop off and keeps nothing.
 *
 * A montage of the Studio asks with the same piece about the videos let go over it.
 */
export function UploadVideoQuestion({ question }: { question: Question }) {
  const { t } = useI18n();
  const readiness = useTrimReadiness();
  const [first] = useState<UploadVideoChoice>(() => lastVideoChoice(question.teamId));
  // Where the focus stands: it does not jump when Soty is opened under the question.
  const [ready] = useState<UploadVideoChoice>(() => (readiness === 'ready' ? first : 'original'));
  const why = useId();
  const own = useRef<HTMLDivElement>(null);
  const [from] = useState(() => document.activeElement);
  useEffect(
    () => () => {
      // The buttons go with the answer; the keyboard goes back to where the person was.
      if (from instanceof HTMLElement && from.isConnected) from.focus({ preventScroll: true });
    },
    [from]
  );
  const settled = useRef(false);
  const settle = (choice: UploadVideoChoice | null) => {
    if (settled.current) return;
    settled.current = true;
    question.settle(choice, readiness !== 'ready');
  };
  const settleRef = useRef(settle);
  settleRef.current = settle;

  /* Esc wherever the focus went — a click on the list is not an answer, and the drop is
     still waiting. Heard before the folder's own Esc, which would otherwise also let go of
     the selection; a dialog or menu open over the folder keeps its Esc. */
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      const target = event.target instanceof Element ? event.target : null;
      const over = target?.closest('[role="dialog"], [role="menu"], [role="listbox"]');
      if (over && !over.contains(own.current)) return;
      event.preventDefault();
      settleRef.current(null);
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, []);

  const answer = (choice: UploadVideoChoice) => {
    const off = choice === 'trim' && readiness !== 'ready';
    return (
      <Button
        key={choice}
        size="sm"
        color={choice === ready ? 'primary' : 'neutral'}
        variant={choice === ready ? 'solid' : 'outline'}
        autoFocus={choice === ready}
        disabled={off}
        aria-describedby={off ? why : undefined}
        title={choice === 'trim' && !off ? t('teamUploadVideoTrimHint') : undefined}
        onClick={() => settle(choice)}
      >
        {t(choice === 'trim' ? 'teamUploadVideoTrim' : 'teamUploadVideoOriginal')}
      </Button>
    );
  };

  return (
    <Alert
      color="info"
      className="team-upload-video-question"
      icon={<Film size={ICON_SIZE} strokeWidth={ICON_STROKE} />}
      title={t('teamUploadVideoQuestion', { count: question.videos })}
      action={
        <div
          ref={own}
          className="team-explorer-alert-actions"
          role="group"
          aria-label={t('teamUploadVideoQuestion', { count: question.videos })}
        >
          {answer(first)}
          {answer(first === 'trim' ? 'original' : 'trim')}
          {readiness !== 'ready' && (
            <span id={why} className="team-upload-video-why">
              {t(readiness === 'old' ? 'spaceHealthUpdateSoty' : 'teamUploadVideoOpenSoty')}
            </span>
          )}
          <Button size="sm" variant="ghost" title="" onClick={() => settle(null)}>
            {t('teamUploadVideoCancel')}
          </Button>
        </div>
      }
    />
  );
}
