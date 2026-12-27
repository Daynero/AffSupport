import { useCallback, useEffect, useId, useRef, useState } from 'react';
import type { SpaceLinksCount } from '@video-compressor/shared';
import {
  Button,
  Checkbox,
  Collapse,
  ErrorState,
  LoadingState,
  Modal,
  Progress,
  Reveal
} from '../../components/ui/index';
import { useToasts } from '../../components/toast';
import { TeamApiError } from '../../api/team';
import { teamErrorMessageFor } from '../errors';
import { closeLinksKey, useCloseLinksWords } from './close-links-words';
import { closeLinks, countLinks, type CloseLinksClient } from './closeLinks';
import { beginMaterialLinkFlow } from './link-analytics';
import { refreshOpenLinks } from './openLinks';

/**
 * «Закрити 24 посилання?» — for one file, a folder with everything in it, or a selection. The
 * number comes first. Links used in catalogs or launches are a number and a question of their
 * own, and stay open unless ticked; what this member may not close is said, not hidden.
 *
 * The server closes in portions. A break in the middle leaves the dialog with how many are closed
 * and a way to go on, under the same press, so the total stays true.
 */
export function CloseLinksDialog({
  teamId,
  materials,
  onClose,
  client
}: {
  teamId: string;
  materials: ReadonlyArray<{ id: string }>;
  onClose: () => void;
  client?: CloseLinksClient;
}) {
  const { t, language } = useCloseLinksWords();
  const { push } = useToasts();
  // What was chosen when it opened: a list that changes behind it does not change the question.
  const [ids] = useState(() => materials.map(material => material.id));
  const [press] = useState(() => crypto.randomUUID());
  const [count, setCount] = useState<SpaceLinksCount | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [withAds, setWithAds] = useState(false);
  const [phase, setPhase] = useState<'ask' | 'closing' | 'stopped'>('ask');
  const [closed, setClosed] = useState(0);
  const live = useRef(true);
  const bodyId = useId();

  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);

  const read = useCallback(() => {
    setFailure(null);
    countLinks(teamId, ids, client).then(
      found => {
        if (live.current) setCount(found);
      },
      (cause: unknown) => {
        if (live.current) setFailure(teamErrorMessageFor(cause, t));
      }
    );
  }, [client, ids, t, teamId]);
  const opened = useRef(false);
  useEffect(() => {
    if (opened.current) return;
    opened.current = true;
    read();
  }, [read]);

  const total = count ? count.closable + (withAds ? count.inAds : 0) : 0;
  const busy = phase === 'closing';

  const run = async () => {
    setPhase('closing');
    setFailure(null);
    const flow = beginMaterialLinkFlow('close');
    let done = closed;
    try {
      const result = await closeLinks(
        {
          teamId,
          ids,
          request: press,
          includeAds: withAds,
          onProgress: value => {
            done = value;
            if (live.current) setClosed(value);
          }
        },
        client
      );
      if (result.remaining > 0) {
        flow.fail('INVALID_RESPONSE', 'links_partly_closed');
        if (live.current) setPhase('stopped');
        return;
      }
      flow.complete(result.closed > 0);
      const left = result.inAds + result.notYours;
      push({
        tone: result.closed > 0 ? 'success' : 'info',
        text: [
          result.closed > 0
            ? t(closeLinksKey(language, result.closed, 'done'), { count: result.closed })
            : left === 0
              ? t('closeLinksNothing')
              : null,
          left > 0 ? t(closeLinksKey(language, left, 'left'), { count: left }) : null
        ]
          .filter(Boolean)
          .join(' ')
      });
      if (live.current) onClose();
    } catch (cause) {
      flow.fail(
        cause instanceof TeamApiError ? cause.code : 'INVALID_RESPONSE',
        done > 0 ? 'links_partly_closed' : 'requested'
      );
      if (!live.current) return;
      setFailure(teamErrorMessageFor(cause, t));
      setPhase('stopped');
    } finally {
      refreshOpenLinks(teamId);
    }
  };

  const nothing = count !== null && count.closable + count.inAds === 0;
  return (
    <Modal
      nested
      busy={busy}
      size="sm"
      onClose={onClose}
      title={
        phase === 'stopped'
          ? t('closeLinksStopped')
          : total > 0
            ? t(closeLinksKey(language, total, 'title'), { count: total })
            : t('closeLinksTitle')
      }
      describedBy={bodyId}
      initialFocus=".ui-confirm-cancel"
      footer={
        <>
          <Button
            className="ui-confirm-cancel"
            color="neutral"
            variant="outline"
            disabled={busy}
            onClick={onClose}
          >
            {t(phase === 'stopped' ? 'closeLinksFinish' : nothing ? 'teamClose' : 'teamCancel')}
          </Button>
          {!nothing && (
            <Button
              color="primary"
              loading={busy}
              disabled={total === 0}
              onClick={() => void run()}
            >
              {t(phase === 'stopped' ? 'retry' : 'closeLinksConfirm')}
            </Button>
          )}
        </>
      }
    >
      <div id={bodyId} className="close-links-body">
        {count === null && failure ? (
          <ErrorState message={failure} onRetry={read} retryLabel={t('retry')} />
        ) : (
          <Reveal
            className="close-links-body"
            busy={count === null}
            placeholder={<LoadingState shape="text" count={1} label={t('closeLinksCounting')} />}
          >
            {phase !== 'stopped' && (
              <p className="prose">{t(nothing ? 'closeLinksNothing' : 'closeLinksBody')}</p>
            )}
            {count !== null && count.notYours > 0 && (
              <p className="prose">
                {t(closeLinksKey(language, count.notYours, 'others'), { count: count.notYours })}
              </p>
            )}
            {count !== null && count.inAds > 0 && (
              <Checkbox
                label={t(closeLinksKey(language, count.inAds, 'ads'), { count: count.inAds })}
                checked={withAds}
                disabled={phase !== 'ask'}
                onChange={setWithAds}
              />
            )}
          </Reveal>
        )}
        <Collapse open={phase !== 'ask'}>
          <div className="close-links-body">
            <Progress
              value={(Math.min(closed, total) / Math.max(total, 1)) * 100}
              flowing={busy}
              label={t('closeLinksTitle')}
              valueText={t('closeLinksProgress', { closed, total: Math.max(total, closed) })}
            />
            <span className="close-links-count" aria-live="polite">
              {t('closeLinksProgress', { closed, total: Math.max(total, closed) })}
            </span>
            {phase === 'stopped' && failure && <ErrorState message={failure} />}
          </div>
        </Collapse>
      </div>
    </Modal>
  );
}
