/**
 * What a person is told of a team of spaces (100) outside the settings: an ask to join one, answered
 * where it is read, and — once — that their space was put into one.
 */

import { useId, useRef, useState } from 'react';
import { Network, X } from 'lucide-react';
import { crewApi } from '../../api/team-inserts';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons';
import { useToasts } from '../../components/toast';
import { Alert, Button, Collapse, IconButton } from '../../components/ui/index';
import { useI18n } from '../../i18n';
import { crossfadePart } from '../../lib/auto-crossfade';
import { CrewAskAnswer } from '../crew/CrewAskAnswer';
import { teamErrorMessageFor } from '../errors';
import { crewAsks, crewStore, refreshGivenInserts } from './givenStore';
import { readersText } from './readers';

export function CrewAskList({
  teamId,
  className = 'tariff-page tariff-invitations',
  onAnswered
}: {
  /** The space being looked at. */
  teamId?: string;
  /** The card of the page it stands on. */
  className?: string;
  /** A space that joined may be open again: the screen reads its access anew. */
  onAnswered?(): void;
}) {
  const { t } = useI18n();
  const titleId = useId();
  const read = crewAsks.use('mine').value;
  const [answered, setAnswered] = useState<readonly string[]>([]);
  const list = useRef<HTMLDivElement>(null);
  const asks = (read ?? []).filter(ask => !answered.includes(ask.id));

  if (!asks.length) return null;

  return (
    <div ref={list} className={className}>
      <section className="team-invitation-inbox" aria-labelledby={titleId}>
        <h3 id={titleId}>{t('crewTitle')}</h3>
        <div className="team-invitation-rows">
          <ul>
            {asks.map(ask => (
              <li key={ask.id}>
                <CrewAskAnswer
                  ask={ask}
                  teamId={teamId}
                  onAnswered={() => {
                    crossfadePart(list.current?.closest<HTMLElement>('.page-container') ?? null, {
                      brief: true
                    });
                    setAnswered(ids => [...ids, ask.id]);
                    onAnswered?.();
                  }}
                />
              </li>
            ))}
          </ul>
        </div>
      </section>
    </div>
  );
}

/** The head asks for the inserts of this space: answered here, or in the settings. */
function CrewGivesAsk({ teamId }: { teamId: string }) {
  const { t, language } = useI18n();
  const { push } = useToasts();
  const titleId = useId();
  const crew = crewStore.use(teamId).value;
  const [busy, setBusy] = useState<boolean | null>(null);
  if (crew?.role !== 'joined' || crew.gives !== 'asked') return null;

  const answer = async (on: boolean, row: Element) => {
    setBusy(on);
    try {
      await crewApi.answerGives(teamId, on);
      crossfadePart(row.closest<HTMLElement>('.page-container'), { brief: true });
    } catch (cause) {
      push({ tone: 'error', text: teamErrorMessageFor(cause, t) });
    }
    await Promise.all([crewStore.refresh(teamId), refreshGivenInserts(teamId)]);
    setBusy(null);
  };

  return (
    <div className="tariff-page tariff-invitations">
      <section className="team-invitation-inbox" aria-labelledby={titleId}>
        <h3 id={titleId}>{t('crewWantsInserts')}</h3>
        <div className="team-invitation-rows">
          <ul>
            <li>
              <div className="team-invitation-identity">
                <strong>{crew.head}</strong>
                <span>{readersText(language, crew.spaces, crew.clips)}</span>
              </div>
              <div className="team-inline-actions">
                <Button
                  variant="primary"
                  loading={busy === true}
                  disabled={busy !== null}
                  onClick={event => void answer(true, event.currentTarget)}
                >
                  {t('crewGive')}
                </Button>
                <Button
                  variant="ghost"
                  loading={busy === false}
                  disabled={busy !== null}
                  onClick={event => void answer(false, event.currentTarget)}
                >
                  {t('crewDecline')}
                </Button>
              </div>
            </li>
          </ul>
        </div>
      </section>
    </div>
  );
}

/** «Your space is now in a team», to its owner, until it is closed — then never again. */
function CrewToldNotice({ teamId }: { teamId: string }) {
  const { t } = useI18n();
  const crew = crewStore.use(teamId).value;
  const [closed, setClosed] = useState(false);
  if (crew?.role !== 'joined' || !crew.tell) return null;
  return (
    <Collapse open={!closed}>
      <Alert
        color="neutral"
        variant="subtle"
        live="status"
        icon={<Network size={ICON_SIZE} strokeWidth={ICON_STROKE} />}
        action={
          <IconButton
            label={t('teamClose')}
            size="sm"
            onClick={() => {
              setClosed(true);
              // Unread by the server, it comes back on the next visit.
              void crewApi.toldSeen(teamId).catch(() => undefined);
            }}
          >
            <X size={ICON_SIZE} strokeWidth={ICON_STROKE} />
          </IconButton>
        }
      >
        {t('crewTold', { name: crew.head })}
      </Alert>
    </Collapse>
  );
}

/** Among the notices of a space, for its owner alone. */
export function CrewNotices({ teamId, onSoty }: { teamId: string; onSoty: boolean }) {
  return (
    <>
      {/* A space on Drive is in no team. */}
      {onSoty && <CrewToldNotice key={teamId} teamId={teamId} />}
      <CrewAskList teamId={teamId} />
      {onSoty && <CrewGivesAsk key={`gives:${teamId}`} teamId={teamId} />}
    </>
  );
}
