/**
 * What a person is told of a team of spaces (100) outside the settings: an ask to join one and an ask for
 * their inserts, answered where they are read. Who was moved into a team without a word is told nothing.
 */

import { useId, useRef, useState } from 'react';
import { crewApi } from '../../api/team-inserts';
import { useToasts } from '../../components/toast';
import { Button } from '../../components/ui/index';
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
  const asks = crew?.role === 'joined' ? crew.gives === 'asked' && crew : crew?.wants;
  if (!asks) return null;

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
                <strong>{asks.head}</strong>
                <span>{readersText(language, asks.spaces, asks.clips)}</span>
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

/** Among the notices of a space, for its owner alone. */
export function CrewNotices({ teamId, onSoty }: { teamId: string; onSoty: boolean }) {
  return (
    <>
      <CrewAskList teamId={teamId} />
      {/* A space on Drive is in no team. */}
      {onSoty && <CrewGivesAsk key={teamId} teamId={teamId} />}
    </>
  );
}
